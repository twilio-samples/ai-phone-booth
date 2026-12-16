# Testing

## Automated checks

```bash
pnpm typecheck   # tsc over the app, then over the app against the demo's fake twilio package
pnpm test        # Vitest unit tests
pnpm test:e2e    # Playwright: page and API tests, plus full flows against the offline demo
```

All three run in CI on every pull request, and none of them need credentials.

- **`pnpm typecheck`** also keeps the offline demo honest; see [Keeping the demo in step with the app](#keeping-the-demo-in-step-with-the-app).
- **`pnpm test:e2e`** has two Playwright projects. `app` runs the real server with dummy credentials, mocking the network calls the pages make. `demo` runs [the offline demo](#offline-demo-no-credentials) on port 8932 and plays whole calls through it: every [scenario](#scenarios), attract mode, sample mode, the `/admin` event picker and its restarts, and the DEMO badge. It uses `DEMO_UNCOMMITTED=1`, so a local run tests your working tree, not just the last commit. Playwright never reuses a demo that's already running; if port 8932 is taken it says so, instead of silently testing old code.
- **Events in the e2e tests.** Neither project takes the event from env vars (there are none). The `app` server has no Sync access at all (`SKIP_SYNC_CONFIG_FETCH`), so it runs in [sample mode](../CONFIGURATION.md#sample-mode) and its `/admin` page tests mock the admin API. The `demo` project starts in sample mode too (`DEMO_EVENT` is empty) and then picks events from the fake Mixologist through `/admin`, against the in-memory Sync stand-in: apply, refresh, a failing Mixologist, an event that is gone, the live menu preview and its "menu changed" notice, and the "Use mock data" toggle.
- A local `.env` can't leak into either project. `loadEnv.ts` reads `.env` from the working directory and lets it override everything, so the `app` server starts from `e2e/` (which has none), and the demo runs in a worktree (which has none either).

## Offline demo (no credentials)

`scripts/demo/run.sh` runs the real app with stand-ins for everything external:

- **Twilio** is a fake `twilio` package. Sync is held in memory (and saved to a file in the worktree, so `/admin` saves survive their restart). Placed calls are printed to the terminal.
- **The call** is scripted, see [Scenarios](#scenarios). Status changes and tool calls go through the app's own `/api/callStatus` and `/api/beans/*` routes, so the real handlers run, including the retry chain. Only the transcript is written straight to Sync, as `agent.ts` does.
- **Conversation Intelligence** posts a canned sentiment and summary to `/intelligence-results` 10 seconds after the summary page loads.
- **Mixologist** is a fake ([`events.json`](../scripts/demo/stubs/events.json) served by `scripts/demo/stubs/demo.ts`): the authenticated read API for `/admin`'s event picker and refresh (four events: Morning Brew, a barista one with three modifiers; Paused Cafe, barista and `CLOSED`; SIGNAL Bar, cocktail; Smoothie Lab, smoothie, the last two with no modifiers), and the order endpoint, which prints orders to the terminal and numbers them from 101. It checks the read API's rules like the real one: Basic auth with the exact `MIXOLOGIST_AUTH` (`demo:demo`), `?state=OPEN|CLOSED` as the only query. Without a selected event the booth is in [sample mode](../CONFIGURATION.md#sample-mode), and its orders are numbered 1, 2, 3 ... in memory.
- **The browser** loads a small Sync SDK stand-in (`scripts/demo/stubs/twilio-sync.js`) instead of the CDN script. It reads items from the demo server and gets updates over Server-Sent Events.
- **A "DEMO" badge** in the corner of every page names the scenario, so a demo is never mistaken for the real booth.

The script builds a throwaway git worktree, swaps the stand-ins in from [`scripts/demo/stubs/`](../scripts/demo/stubs), and deletes the worktree when you stop it. Your checkout and `.env` are never touched. It links the packages you already installed (run `pnpm install` once), so it starts in a few seconds and works offline. By default it runs your last commit; set `DEMO_UNCOMMITTED=1` to include uncommitted and untracked changes.

```bash
scripts/demo/run.sh
DEMO_SCENARIO=busy scripts/demo/run.sh
DEMO_EVENT=signal-bar DEMO_EVENT_DISPLAY_NAME="SIGNAL Berlin" scripts/demo/run.sh
```

Then open <http://localhost:8000>. `/admin` and `/stats` log in as **`demo` / `demo`**.

| Option | Effect |
| --- | --- |
| `DEMO_SCENARIO=happy` | What the scripted call does; see [Scenarios](#scenarios) |
| `DEMO_LANGUAGES=en,en-uk,en-au,de,es,fr` | Enabled guest languages, default first. With more than one, the start page shows the language switch |
| `DEMO_UNCOMMITTED=1` | Include uncommitted and untracked changes (default: `HEAD` only) |
| `DEMO_PORT=8000` | Port to listen on. The script exits with a message if it's taken |
| `DEMO_EVENT=morning-brew` | Start with this event of the fake Mixologist already selected, as if picked in `/admin`: `morning-brew`, `paused-cafe`, `signal-bar` or `smoothie-lab`. Default: none, so the booth starts in sample mode |
| `DEMO_EVENT_DISPLAY_NAME=...` | Event name used in the greeting (default: none) |
| `DEMO_ATTRACT=1` | The attract-mode popup fires once, 20 seconds after `/start` loads, and starts a call |
| `DEMO_STEP_MS=2000` | Pause between steps of the scripted call |
| `DEMO_SUMMARY_DELAY_MS=10000` | How long the summary page waits for its result |
| `DEMO_RETRY_DELAY_MS=5000` | Base wait before a busy or unanswered call is retried (jitter is 60% of it, as in production) |

If a run is killed hard (SIGKILL), its worktree is left in your temp directory. The next run removes it.

### Scenarios

| `DEMO_SCENARIO` | What happens |
| --- | --- |
| `happy` (default) | The caller asks a drink question and a Twilio question, orders, and hangs up. The summary arrives after the delay. |
| `busy` | The line is always busy (SIP 486). The app retries twice, then the start page shows "the call couldn't connect". |
| `flaky` | The first attempt isn't answered. The automatic retry connects and plays the `happy` call. |
| `hangup` | The caller asks one question and hangs up without ordering. The summary says so. |
| `no-summary` | Like `happy`, but the summary result never arrives. The page keeps showing "Generating summary…" until its idle timer returns to the start page. |

While the server runs you can switch scenario without a restart, which is how the e2e tests do it:

```bash
curl -X POST localhost:8000/demo/scenario -H 'content-type: application/json' -d '{"scenario":"busy"}'
curl -X POST localhost:8000/demo/reset    # forget all calls and go back to $DEMO_SCENARIO
curl localhost:8000/demo/calls             # the calls the app placed, with their TwiML URL
# make the fake Mixologist fail, hide an event, or change an event's modifiers or items (edits survive the restart
# of an /admin save, and are undone by /demo/reset)
curl -X POST localhost:8000/demo/mixologist/control -H 'content-type: application/json' -d '{"down":true}'
curl -X POST localhost:8000/demo/mixologist/control -H 'content-type: application/json' -d '{"edit":{"slug":"morning-brew","modifiers":["Oat milk"]}}'
```

### What to try

1. **Happy path.** Tap **Tap to Start**. The call page shows the transcript, ticks off all three tasks, and fills in the memory panel. After the hang-up you land on the summary page, which says "Generating summary…" for 10 seconds before showing the result.
2. **Failed call.** Run with `DEMO_SCENARIO=busy`. The app retries twice, about 5-8 seconds apart, and then the start page shows the error.
3. **Stats.** `/stats` counts the demo calls, since they're in the in-memory Sync.
4. **Admin.** Without `DEMO_EVENT` the page shows the sample-mode banner. Pick an event, for example Smoothie Lab, and apply: the server restarts with that event's persona and menu, as it does in production, and the banner goes. Change an event with the `control` call above and reload `/admin`: the live preview shows the new menu and a "menu changed" notice, and the refresh icon is highlighted; click it to pull the change in. Make the fake fail first to see the error and that the saved event stays.
5. **Languages.** Pick another language in the switch on the start page. The pages, and the first message in the call transcript (the welcome greeting), follow. `/demo/calls` shows the TwiML URL the call was placed with, `.../twiml-localized?lang=es`. The scripted caller's lines and the canned summary stay English: the real booth's Olivia would also reply in the chosen language. In `/admin`, untick languages to see the switch disappear, or move one to the top to make it the default.

Demo calls never reach OpenAI, so the agent's prompt and tools aren't exercised here. To test those, use a real call (see [Local development](../README.md#4-local-development)).

### Keeping the demo in step with the app

The fake `twilio` package only implements the SDK calls the app makes today. Two type checks, both part of `pnpm typecheck`, stop it drifting:

- `tsconfig.demo.json` type-checks the app with `twilio` mapped to [`twilio.d.ts`](../scripts/demo/stubs/twilio.d.ts), the surface the fake implements. If you start using another SDK call, this fails until you add it to `twilio.js` and `twilio.d.ts`.
- [`twilio.check.ts`](../scripts/demo/stubs/twilio.check.ts) assigns the real SDK to those declarations. If an SDK upgrade changes a shape, this fails until the declarations (and the fake) match.

At runtime, reading anything the fake doesn't implement throws an error that names it. The script also patches a few lines of the app in the worktree (the Sync SDK script tags, the `registerFrontendRoutes` line in `server.ts`, and the retry delays in `callRetry.ts`). If one of them changes, the script stops and says which, rather than running a half-patched demo.
