#!/usr/bin/env bash
# Runs the booth with no Twilio, OpenAI or Mixologist account and no SIP
# phone: Sync is in memory, every call plays a short scripted conversation,
# orders are printed to this terminal, and the summary page gets a canned
# Conversation Intelligence result. See docs/testing.md.
#
# Builds a throwaway git worktree, swaps in the stand-ins from
# scripts/demo/stubs, and deletes the worktree again on exit, so your checkout
# is never modified. Run `pnpm install` once first; the worktree reuses it.
#
#   scripts/demo/run.sh
#
# Options (env vars):
#   DEMO_SCENARIO=happy            happy | busy | flaky | hangup | no-summary (see docs/testing.md)
#   DEMO_UNCOMMITTED=1             include uncommitted and untracked changes (default: HEAD only)
#   DEMO_PORT=8000                 port to listen on
#   DEMO_LANGUAGES=en,de,es,fr     enabled guest languages, default first (default: all four)
#   DEMO_EVENT=morning-brew        start with this event of the fake Mixologist selected, as if picked in
#                                  /admin: morning-brew | paused-cafe | signal-bar | smoothie-lab
#                                  (default: none, so the booth starts in sample mode)
#   DEMO_EVENT_DISPLAY_NAME=...    event name in the greeting (default: none)
#   DEMO_ATTRACT=1                 attract-mode popup fires once, 20 s after /start loads
#   DEMO_STEP_MS=2000              pause between steps of the scripted call
#   DEMO_SUMMARY_DELAY_MS=10000    how long the summary page waits for its result
#   DEMO_RETRY_DELAY_MS=5000       base wait before retrying a busy/unanswered call
set -euo pipefail

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
port="${DEMO_PORT:-8000}"
scenarios="happy busy flaky hangup no-summary"
tmp="${TMPDIR:-/tmp}"
tmp="${tmp%/}"   # macOS TMPDIR ends in "/"

if [[ ! " $scenarios " == *" ${DEMO_SCENARIO:-happy} "* ]]; then
  echo "demo: unknown DEMO_SCENARIO \"${DEMO_SCENARIO}\". Use one of: $scenarios" >&2
  exit 2
fi

# Fail fast, with a useful message, if something already listens on the port.
# Probe IPv4 and IPv6 loopback: a server may listen on only one of them.
port_in_use=0
for host in 127.0.0.1 ::1; do
  if (exec 3<>"/dev/tcp/$host/$port") 2>/dev/null; then port_in_use=1; fi
done
if [[ $port_in_use == 1 ]]; then
  echo "demo: port $port is already in use. Stop whatever is running there, or pick another port with DEMO_PORT." >&2
  exit 1
fi

remove_worktree() {
  git -C "$repo" worktree remove --force "$1" 2>/dev/null || rm -rf "$1"
}

# A run that was hard-killed (SIGKILL, power loss) never got to clean up. Each
# run records its pid in "<worktree>.pid", written right after the directory is
# created, so any worktree whose run is gone is stale. A pid only counts as
# live if it is still a run.sh process (pids get reused). Directories without a
# marker are left alone: they may belong to a run that is just starting.
is_demo_run() {
  [[ $1 =~ ^[0-9]+$ ]] && [[ $(ps -p "$1" -o command= 2>/dev/null) == *run.sh* ]]
}
for old in "$tmp"/booth-demo.*; do
  [[ -d $old && -f $old.pid ]] || continue
  is_demo_run "$(cat "$old.pid")" && continue
  remove_worktree "$old"
  rm -f "$old.pid"
done
git -C "$repo" worktree prune

dir=""
pidfile=""
index=""
server_pid=""
cleanup() {
  [[ -z $index ]] || rm -f "$index"
  [[ -z $dir ]] || remove_worktree "$dir"
  [[ -z $pidfile ]] || rm -f "$pidfile"
  git -C "$repo" worktree prune
}
trap cleanup EXIT

rev=HEAD
if [[ "${DEMO_UNCOMMITTED:-0}" == 1 ]]; then
  # Snapshot the working tree (tracked + untracked, minus .gitignore'd files
  # like .env) as a dangling commit, via a temporary index so the real one is
  # left alone.
  index=$(mktemp "$tmp/booth-demo-index.XXXXXX")
  cp "$(git -C "$repo" rev-parse --path-format=absolute --git-path index)" "$index"
  GIT_INDEX_FILE="$index" git -C "$repo" add -A
  # An identity is required to make a commit, and CI machines have none set.
  rev=$(GIT_AUTHOR_NAME=demo GIT_AUTHOR_EMAIL=demo@localhost GIT_COMMITTER_NAME=demo GIT_COMMITTER_EMAIL=demo@localhost \
    git -C "$repo" commit-tree "$(GIT_INDEX_FILE="$index" git -C "$repo" write-tree)" -p HEAD -m "booth demo snapshot")
  rm -f "$index"; index=""
fi

dir=$(mktemp -d "$tmp/booth-demo.XXXXXX")
pidfile="$dir.pid"
echo $$ > "$pidfile"
git -C "$repo" worktree add --quiet --detach "$dir" "$rev"
stubs="$repo/scripts/demo/stubs"

# patch FILE PATTERN REPLACEMENT: sed -E replace, but fail loudly if the app
# changed and nothing matches any more (the demo then needs updating).
patch() {
  grep -Eq -- "$2" "$1" || {
    echo "demo: can't patch ${1#"$dir"/}: nothing matches /$2/. Update scripts/demo/run.sh." >&2
    exit 1
  }
  sed -E "s#$2#$3#g" "$1" > "$1.tmp" && mv "$1.tmp" "$1"
}

cp "$stubs/demo.ts" "$dir/scripts/demo/stubs/demo.ts"
cp "$stubs/events.json" "$dir/scripts/demo/stubs/events.json"
mkdir -p "$dir/public/demo"
cp "$stubs/twilio-sync.js" "$dir/public/demo/twilio-sync.js"

# The pages load the browser Sync stand-in instead of the CDN SDK.
for page in start call summary; do
  patch "$dir/public/$page.html" \
    'https://media\.twiliocdn\.com/sdk/js/sync/releases/[^"]*/twilio-sync\.min\.js' '/demo/twilio-sync.js'
done

# Register the demo routes before the app's own, so demo.ts's hooks apply to them.
anchor='await registerFrontendRoutes(app);'
grep -qxF "$anchor" "$dir/server.ts" || { echo "demo: '$anchor' not found in server.ts. Update scripts/demo/run.sh." >&2; exit 1; }
awk -v anchor="$anchor" '$0 == anchor { print "await (await import(\"./scripts/demo/stubs/demo.ts\")).registerDemo(app);" } { print }' \
  "$dir/server.ts" > "$dir/server.ts.tmp" && mv "$dir/server.ts.tmp" "$dir/server.ts"

# Retries wait 5-8 s in production; let DEMO_RETRY_DELAY_MS shorten that (the
# jitter stays 60% of the base, as in production).
patch "$dir/callRetry.ts" 'RETRY_BASE_DELAY_MS = 5000;' 'RETRY_BASE_DELAY_MS = Number(process.env.DEMO_RETRY_DELAY_MS ?? 5000);'
patch "$dir/callRetry.ts" 'RETRY_JITTER_MS = 3000;' 'RETRY_JITTER_MS = Math.floor(RETRY_BASE_DELAY_MS * 0.6);'

cd "$dir"
if [[ -d $repo/node_modules ]]; then
  # Reuse the checkout's installed packages: link each one into a node_modules
  # of its own, so the twilio stand-in below can go in without touching them.
  mkdir node_modules
  for entry in "$repo"/node_modules/* "$repo"/node_modules/.bin "$repo"/node_modules/.pnpm; do
    [[ -e $entry && $(basename "$entry") != twilio ]] && ln -s "$entry" "node_modules/$(basename "$entry")"
  done
else
  echo "Installing dependencies in $dir ..."
  pnpm install --frozen-lockfile --prefer-offline --silent
  rm -rf node_modules/twilio   # removes pnpm's symlink only
fi
# The twilio stand-in, in this worktree only.
mkdir node_modules/twilio
cp "$stubs/twilio.js" node_modules/twilio/index.js
cp "$stubs/twilio.d.ts" node_modules/twilio/index.d.ts
echo '{ "name": "twilio", "version": "0.0.0-demo", "type": "module", "main": "index.js", "types": "index.d.ts" }' > node_modules/twilio/package.json

# Every variable the app reads is set here, so nothing leaks in from a shell
# profile (the worktree has no .env, so loadEnv() has nothing to override them
# with). The credentials are placeholders: nothing reads them once the
# stand-ins are in. Leaving the Conversation Configuration and Knowledge Base
# IDs empty keeps TAC from calling Twilio.
export TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx TWILIO_AUTH_TOKEN=demo
export TWILIO_API_KEY=SKxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx TWILIO_API_SECRET=demo
export TWILIO_PHONE_NUMBER=+15005550006 TWILIO_SYNC_SERVICE_SID=ISxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
export TWILIO_CONVERSATION_CONFIGURATION_ID= TWILIO_TAC_CI_CONFIGURATION_ID= TWILIO_TAC_KNOWLEDGE_BASE_ID=
export OPENAI_API_KEY=sk-demo
export SIP_PHONE_ADDRESS="+15005550006,sip:booth@demo.invalid"
export NGROK_BASE_URL="http://localhost:$port" PORT="$port"
export MIXOLOGIST_BASE_URL="http://localhost:$port/demo/mixologist" MIXOLOGIST_AUTH=demo:demo
export ADMIN_USER=demo ADMIN_PASS=demo
export LANGUAGES="${DEMO_LANGUAGES:-en,de,es,fr}"
# Read by the Sync stand-in, which seeds the stored event (see twilio.js).
export DEMO_EVENT="${DEMO_EVENT:-}" DEMO_EVENT_DISPLAY_NAME="${DEMO_EVENT_DISPLAY_NAME:-}"
export DEMO_EVENTS_FILE="$dir/scripts/demo/stubs/events.json"
export ALLOW_PHONE_NUMBER_OVERRIDE=true ATTRACT_MODE=false
export ATTRACT_DEV=$([[ "${DEMO_ATTRACT:-0}" == 1 ]] && echo true || echo false)
export SKIP_SYNC_CONFIG_FETCH=
export DEMO_STATE_FILE="$dir/.demo-state.json"

cat <<EOF

  Booth demo on http://localhost:$port  (source: $(git -C "$repo" rev-parse --short HEAD)$([[ "$rev" != HEAD ]] && echo " + uncommitted changes"))
  Scenario: ${DEMO_SCENARIO:-happy}    Admin (/admin, /stats): demo / demo
  Event: ${DEMO_EVENT:-none (sample mode: orders are kept in memory and numbered 1, 2, 3 ...)}
  Every call plays a scripted conversation; no real call is placed.
  State is in memory and resets when you stop the server (Ctrl-C).

EOF

# Saving /admin settings exits the server (status 0) so a supervisor restarts
# it with the new config. Do the same here; stop on Ctrl-C/SIGTERM or a crash.
# The server runs in the background so a signal sent only to this script still
# reaches it (bash would otherwise hold the signal until the server exits).
stopping=0
on_signal() {
  stopping=1
  [[ -z $server_pid ]] || kill -TERM "$server_pid" 2>/dev/null || true
}
trap on_signal INT TERM
while true; do
  node --import tsx server.ts &
  server_pid=$!
  status=0
  wait "$server_pid" || status=$?
  # `wait` returns early when a trapped signal arrives; wait for the real exit.
  while kill -0 "$server_pid" 2>/dev/null; do wait "$server_pid" 2>/dev/null || status=$?; done
  server_pid=""
  [[ $stopping == 0 ]] || exit 0
  [[ $status == 0 ]] || exit "$status"
  echo "[demo] Restarting to apply /admin settings ..."
done
