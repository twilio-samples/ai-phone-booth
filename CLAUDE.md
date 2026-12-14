# tac-voice — Claude guidance

## Project overview

AI voice agent booth experience. Core source files:

- **server.ts** — Fastify server, TAC (Twilio Agent Connect) init, static files
- **agent.ts** — OpenAI Responses API WebSocket, session state, tool execution; builds the prompt and tools from the booth config (`agentPrompt.ts` holds the pure parts: mode presets, system prompt, `submit_order` schema)
- **frontend.ts** — API routes, Sync token generation, Cintel callback, order fulfillment (`orders.ts`), stats dashboard, admin config and Mixologist event-picker API
- **config.ts** — loads the booth config from Sync once at startup (`boothConfig.ts` merges it with `.env` defaults and the sample menu)
- **sync.ts** — Twilio Sync helpers (call tracker map, booth config document with the selected Mixologist event snapshot)
- **mixologist.ts** — Mixologist read API client and response validation; **sampleMode.ts** / **sampleOrders.ts** — the built-in sample menu and its in-memory order list

TypeScript, ES modules (`"type": "module"` in package.json). Run with `tsx`.

## Running locally

ngrok must be running before starting the server — Twilio needs a public URL to deliver webhooks:

```bash
pnpm install
cp .env.example .env   # fill in secrets
ngrok http 8000        # copy the https URL into NGROK_BASE_URL in .env
pnpm dev               # tsx server.ts
```

The UI is at `http://localhost:8000`. `SIP_PHONE_ADDRESS` is a comma-separated list of E.164 numbers and/or SIP URIs; `/admin` picks which one is active (see `boothConfig.ts` and `sipAddresses.ts`).

To run without any accounts or a SIP phone, use `scripts/demo/run.sh`: it runs the real app in a throwaway worktree with stand-ins from `scripts/demo/stubs/` (fake `twilio` package, in-memory Sync, scripted calls chosen by `DEMO_SCENARIO`, a fake Mixologist from `scripts/demo/stubs/events.json` with the event chosen by `DEMO_EVENT`). Keep demo-only code in `scripts/demo/`, not in the app's source files. If the app starts using a new Twilio SDK call, add it to `scripts/demo/stubs/twilio.js` and `twilio.d.ts`. `pnpm typecheck` fails until you do. The Playwright `demo` project runs against it; see `docs/testing.md`.

## Key design decisions

- **OpenAI Responses API** (not Chat Completions): streaming WebSocket for low-latency voice. The WebSocket is pre-warmed before a call starts.
- **Twilio Sync** is the shared state layer between backend and browser frontend. Every call is a Sync map item with a 7-day TTL.
- **Mixologist is the source of truth for the event** (slug, mode, menu, modifiers). An admin picks the event in `/admin`; the server fetches it and stores a snapshot in the Sync booth-config document. Mixologist is contacted only when picking, refreshing, or listing events in `/admin`, never at startup or during calls. There are no env vars for event, drink type or menu. The mode is used as is (`barista`, `smoothie`, `cocktail`; no mapping).
- **Sample mode**: with no snapshot stored (or no `MIXOLOGIST_*`), the booth runs a built-in 5-coffee menu with 3 milk modifiers, and orders go to an in-memory list (order number = index + 1) instead of Mixologist. A booth that has a snapshot never falls back to it: a failed refresh keeps the old snapshot.
- **Function calling** drives side effects: `submit_order`, `complete_drink_question`, `complete_twilio_question`, `end_call` (plus `search_knowledge_base` if a knowledge base is configured). These are OpenAI tools that call back into `frontend.ts` routes.
- Responses are kept short (1–2 sentences) because this runs over a phone call — no markdown, no lists.

## Agent behavior

The agent is "Olivia." Her role and venue label depend on the event's mode (`barista` → Barista at Twilio Cafe, `smoothie` → Smoothie Bartender, `cocktail` → Mixologist at a Cocktail Bar) — see `MODE_PRESETS` in `agentPrompt.ts`. The raw mode is never spoken; each preset has its own noun ("coffee", "smoothie", "cocktail"). The system prompt is built in `agentPrompt.ts`. It handles:
- Twilio product questions (answered directly, plus an optional knowledge-base lookup)
- Drink questions (brewing, ingredients, preferences) for whichever drink type is configured
- Order taking from the selected event's menu — forwarded to the "Mixologist" fulfillment backend (or kept in memory in sample mode). Modifiers are a closed list from the event: Olivia offers only those, or none, and never invents, renames or merges them; with no modifiers she never mentions modifications

The event (mode, menu, modifiers) is picked in `/admin` from Mixologist; the event display name is a separate free-text `/admin` field, never taken from Mixologist — see `config.ts`, `boothConfig.ts` and CONFIGURATION.md. Do not change the persona or menu without understanding the full event context.

## AI model

The OpenAI model is set in `agent.ts`. The variable is named `model` — do not rename it to something like `gpt-4o` unless you are intentionally changing the model. The current value is intentional.

## Environment variables

All required variables are in `.env.example`. Key ones:

- `NGROK_BASE_URL` — must be set for Twilio webhooks to reach the server
- `TWILIO_SYNC_SERVICE_SID` — shared between backend and browser Sync client, and holds the `/admin` config document
- `TWILIO_API_KEY` / `TWILIO_API_SECRET` — used to mint Sync tokens for the browser
- `MIXOLOGIST_BASE_URL` / `MIXOLOGIST_AUTH` — optional. Needed for the `/admin` event picker, refresh and real order submission; without them the booth stays in sample mode. `MIXOLOGIST_AUTH` is the `user:password` of an admin or mixologist login; every Mixologist call (reads and the order POST) builds its header with `mixologistAuthHeader` in `mixologist.ts`, so the format stays in one place.
- `ADMIN_USER` / `ADMIN_PASS` — basic auth for both `/admin` and `/stats`
- `LANGUAGES` — guest languages, overridable at runtime via `/admin` (persisted to Sync, applied by restarting the process — see `config.ts`). The event, drink type and menu have no env vars (they come from Mixologist); do not add any
- `SIP_PHONE_ADDRESS` — comma-separated call destination candidates, fixed at deploy time; which one is *active* is admin-overridable the same way (see `boothConfig.ts`'s stale-selection fallback logic)

## Common tasks

**Add a new agent tool:**
1. Define the tool schema in the `tools` array in `agent.ts`
2. Add a handler in the `tool_call` dispatch block in `agent.ts`
3. If it needs a backend side effect, add a route in `frontend.ts` and call it from the handler

**Change the system prompt:**
Edit `buildSystemInstructions` in `agentPrompt.ts` (it is unit tested in `test/agentPrompt.test.ts`). Keep responses short — this is a phone call.

**Add a new API route:**
Add it in `frontend.ts`. Routes are registered on the Fastify instance passed from `server.ts`.

**Change guest-facing text, or add a language:**
Page text lives in `i18n/` (one file per language, typed against `i18n/en.ts`), not in `public/*.html`. The pages use `%%t:key%%` (HTML) and `%%j:key%%` (inline JS) placeholders, filled in by `serveTemplated` in `frontend.ts`. The welcome greeting is `welcomeGreeting` in `i18n/index.ts`. Booth calls use the `/twiml-localized` route (`twiml.ts`), which mirrors TAC's `/twiml` with a per-call greeting. Do not put the language in server state: it travels in the URL (`?lang=`), and each guest starts in the default.

**Update the stats dashboard:**
Stats are aggregated from Twilio Sync map items in `frontend.ts`. The dashboard HTML is `public/stats.html`.

## What to avoid

- Do not add session persistence outside Twilio Sync — it is the single source of truth for call state.
- Do not add Twilio webhook endpoints without registering them in `NGROK_BASE_URL`-relative URLs.
- Do not make the AI responses longer or add markdown formatting — responses go to a phone caller.
- Do not remove the WebSocket pre-warming logic in `agent.ts` — it is intentional for latency.
