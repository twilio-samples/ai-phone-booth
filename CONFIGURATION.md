# Configuration

Most settings have an `.env` default (see `.env.example`). A subset of them — the ones that change per event rather than per deployment — can also be overridden at runtime from `/admin` without redeploying. Overrides are written to a Twilio Sync Document and merged over the `.env` defaults in `config.ts`; saving `/admin` restarts the process so the new values take effect. The event itself (its slug, mode, menu and modifiers) has no `.env` setting: it is picked in `/admin` from Mixologist.

## Environment variable reference

| Variable | Required | Purpose |
|----------|----------|---------|
| `TWILIO_ACCOUNT_SID` | Yes | Twilio account SID |
| `TWILIO_AUTH_TOKEN` | Yes | Used for webhook signature validation only |
| `TWILIO_API_KEY` / `TWILIO_API_SECRET` | Yes | Used for all Twilio SDK calls and to mint Sync tokens for the browser |
| `TWILIO_PHONE_NUMBER` | Yes | The Twilio number outbound calls are placed from |
| `TWILIO_SYNC_SERVICE_SID` | Yes | Sync service holding the call tracker map and the `/admin` config document |
| `TWILIO_CONVERSATION_CONFIGURATION_ID` | Yes | Conversation Orchestrator configuration SID |
| `TWILIO_TAC_CI_CONFIGURATION_ID` | Yes | Conversation Intelligence configuration SID |
| `SIP_PHONE_ADDRESS` | Yes | Comma-separated call destination candidates (E.164 numbers and/or SIP URIs) — see [Call destinations](#call-destinations) |
| `OPENAI_API_KEY` | Yes | OpenAI API key for the Responses API |
| `NGROK_BASE_URL` | Yes (local dev) | Public HTTPS URL Twilio delivers webhooks to |
| `ADMIN_USER` / `ADMIN_PASS` | Yes | Basic auth for both `/admin` and `/stats` |
| `MIXOLOGIST_BASE_URL` / `MIXOLOGIST_AUTH` | No | Mixologist base URL and its `user:password` login. Needed for the `/admin` event picker, refresh and real order submission; without them the booth runs in [sample mode](#sample-mode) — see [Booth persona and menu](#booth-persona-and-menu) |
| `TWILIO_TAC_KNOWLEDGE_BASE_ID` | No | Knowledge base SID — see [Knowledge base](#knowledge-base) |
| `LANGUAGES` | No (admin-overridable) | Languages guests can pick, default first — see [Languages](#languages) |
| `ATTRACT_MODE` / `ATTRACT_DEV` | No (admin-overridable) | See [Attract mode](#attract-mode) |
| `ALLOW_PHONE_NUMBER_OVERRIDE` | No (admin-overridable) | See [Phone number override](#phone-number-override) |

## Runtime config via /admin

Visit `/admin` (protected by `ADMIN_USER`/`ADMIN_PASS`) to change the following without editing `.env` or redeploying: attract mode, phone number override, which SIP address is active, the Mixologist event, the event display name, and the enabled languages. The page shows the saved config and the number of active calls, validates input, writes it to the Sync document, and restarts the process to apply it.

The page saves through `POST /api/admin/config`. That route validates the whole config on every save, so a script that calls it directly must send every field, including `languages` (a non-empty list, default first, from `en`, `en-uk`, `en-au`, `de`, `es`, `fr`). A body without `languages` is rejected with "Pick at least one language."

## Booth persona and menu

The event, its mode, menu and modifiers come from [Mixologist](https://github.com/twilio-labs/twilio-mixologist) (its authenticated read API, `GET /api/event` and `GET /api/event/{slug}`), so an order always matches what Mixologist expects. There is no env var for any of them.

- **Pick an event** in `/admin`. The dropdown lists Mixologist's open and paused events (a paused one is marked "(paused)"). You send only the event's slug: on Apply the server fetches the event itself and saves a snapshot (slug, title, mode, items, modifiers and when it was synced) in the Sync config document.
- **Refresh from Mixologist** re-reads the selected event after it was edited in Mixologist, rewrites the snapshot and restarts. If Mixologist is unreachable or the event is gone, you get the error and the saved snapshot stays as it was.
- **Mixologist is only contacted** when you pick an event, refresh, or open `/admin` (for the dropdown). Starting the server and taking calls never contact it, so a Mixologist outage does not affect a running booth (apart from order submission).
- **A live preview, never applied by itself.** Every time `/admin` loads (and when you pick another event in the dropdown) it shows two read-only blocks: *Running now* (the saved snapshot, or the sample menu) and *Live in Mixologist* (the selected event's items with descriptions, and its modifiers, from the same list the dropdown uses). If the selected event is the saved one, the live menu is compared with the snapshot (mode, items and modifiers): when it changed you get "The menu changed in Mixologist since the last sync. Click refresh to apply it." and the refresh button is highlighted; otherwise "Up to date with Mixologist." Only the refresh button (or Apply with another event) re-fetches the event on the server and changes what the booth runs. If the list cannot be loaded, the saved snapshot is shown as the running menu, with the error.
- **The mode is the persona.** Mixologist's mode is used as is:

  | Mode | Role | Venue | Icon |
  |------|------|-------|------|
  | `barista` | Barista | Twilio Cafe | ☕ |
  | `smoothie` | Smoothie Bartender | Smoothie Bar | 🍹 |
  | `cocktail` | Mixologist | Cocktail Bar | 🍸 |

  An event in any other mode is rejected with an error.
- **Modifiers are a closed list.** If the event has modifiers, Olivia mentions them in one sentence after the caller picks a drink, and accepts only a listed one or none. If it has none, she never mentions modifications. The `submit_order` tool schema and the order route both enforce this.
- **The event display name** is its own field in `/admin`, spoken in the welcome greeting. It is never filled in from Mixologist's event title.

Documents saved by an older version of this app may still contain `drinkType`, `eventName` and `menuItems`. They are ignored (and dropped on the next save); such a booth is in sample mode until an event is picked.

### Sample mode

**Use mock data** (a toggle in the Mixologist block of `/admin`, saved as `useMockData` in the Sync config document) puts the booth in sample mode even when an event is saved. The saved snapshot stays untouched in Sync, so switching the toggle off brings the event back without a refetch. While it is on, the event picker and the refresh button are disabled, Apply does not contact Mixologist, and `POST /api/admin/mixologist/refresh` answers 409. The toggle works when Mixologist is not configured or unreachable. Like the other settings, it applies after saving, with the usual restart.

When no event snapshot is stored — a fresh deploy, no event picked yet, Mixologist not configured, or only a legacy document — the booth runs in **sample mode** instead of failing:

- It is a `barista` booth with a built-in menu of five coffees (Espresso, Cappuccino, Flat White, Americano, Iced Latte) and three milk options as modifiers (Whole milk, Oat milk, Almond milk); see [`sampleMode.ts`](sampleMode.ts). The same validation applies as for a real event.
- Orders are **not sent anywhere**. Each is appended to an in-memory list and its number is its position in that list: the first order is `1`, the second `2`, and so on. The list is lost on restart and is not saved to Sync. Each sample order is also logged to the console.
- `/admin` shows a "Sample mode: orders are not sent anywhere" banner with the reason (no event selected, Mixologist not configured, no events available, or mock data switched on; `sampleModeReason` in `GET /api/admin/config` is `no_event_selected`, `mixologist_not_configured` or `mock_data_enabled`).
- It needs no `MIXOLOGIST_*` variables.

Sample mode applies only when no snapshot is stored, or when mock data is switched on on purpose. A booth with an event never falls back to it: a failed refresh keeps the old snapshot. (If Twilio Sync cannot be read at startup, the server retries and then fails to start, rather than coming up as a sample booth.)

## Languages

`LANGUAGES` is a comma-separated list of the languages guests can choose between, default first (e.g. `LANGUAGES=de,en`). Supported: `en` (American voice), `en-uk` (British voice), `en-au` (Australian voice), `de`, `es`, `fr`. It defaults to `en`, and `/admin` can change it at runtime (tick the languages, pick the default).

With more than one language enabled, the start page shows a language switch. The choice is passed along for the whole visit (`?lang=` on the start, call and summary pages) and does five things:

- **The pages** render in that language (the persona and venue names and the menu stay as they are).
- **The call's welcome message** is spoken in it. The call is placed with a TwiML URL of `/twiml-localized?lang=<code>`, a route that builds the ConversationRelay TwiML with that language's greeting. It mirrors TAC's own `/twiml` route, including the Twilio signature check, and retries reuse the same URL.
- **Olivia's voice** is the one set for that language in [`voices.ts`](voices.ts) (ElevenLabs, model v4): an American voice for `en`, the original (British) Olivia voice for `en-uk`, an Australian-accented one for `en-au`, and one each for German, Spanish and French. The three English variants use the same words. The call's TwiML URL carries the language, so `/twiml-localized` picks the voice per call. To change a voice, edit `voices.ts`; the compiler requires one for every language.
- **What she hears** is recognised by Deepgram Flux (`transcriptionProvider` and `speechModel` in `server.ts`), with `language: "multi"`, so a guest can speak any of the enabled languages whatever the page language is. Twilio requires Deepgram for `multi`, and Flux's multilingual model covers English, German, Spanish and French.
- **Olivia's replies** follow it. The language is stored on the call's Sync item, and on the first message Olivia's system prompt gets a line telling her to speak it (so a short reply like "Espresso" is not answered in English). She switches only if the guest clearly speaks another language. With a single language enabled the prompt is unchanged.

What it does *not* do: the summary text comes from Conversation Intelligence as it writes it, and the venue, persona and menu names are not translated. Each guest starts again in the default language; nothing is remembered between visits.

The strings live in [`i18n/`](i18n), one file per language, all typed against `i18n/en.ts`. To add a language, create `i18n/<code>.ts` (the compiler lists every missing string) and add it to `SUPPORTED_LANGUAGES`, `LANGUAGE_NAMES` and `STRINGS` in `i18n/index.ts`. The translations are first drafts: have a native speaker review them before an event.

## Attract mode

Attract mode is designed for unattended event booths. When no one is interacting with the screen, a popup appears after a random idle period inviting passers-by to pick up the phone. As soon as the physical phone is answered, the popup closes and the browser navigates to the live call view. Any interaction with the page (mouse move, keypress, touch) resets the idle timer.

| Variable | Effect |
|----------|--------|
| `ATTRACT_MODE=true` | Popup fires after a random 5–10 minute idle interval, then repeats |
| `ATTRACT_DEV=true` | Popup fires once after 20 seconds — useful for testing the flow without waiting |

## Call destinations

`SIP_PHONE_ADDRESS` is a comma-separated list of candidate destinations (E.164 numbers and/or SIP URIs) — one entry per physical phone/device the booth might call, e.g.:

```
sip:booth1@your-pbx.example.com,sip:booth2@your-pbx.example.com,+14155551234
```

The list itself is fixed at deploy time (env var only, not admin-editable). Which *one* of those candidates is currently active is a separate, admin-editable setting: `/admin` renders them as a `<select>`, and the choice is persisted to the Sync document, same as the other runtime settings. If nothing has been selected yet, the first candidate in the list is used. If a previously-selected address is redeployed away (no longer in the current `SIP_PHONE_ADDRESS` list), it's treated the same as unselected and falls back to the first candidate — a stale selection can never silently point at a destination that no longer exists.

## Phone number override

By default, every call goes to the selected `SIP_PHONE_ADDRESS` candidate. Setting `ALLOW_PHONE_NUMBER_OVERRIDE=true` lets visitors type their own destination number or SIP address on the start page instead — useful for testing or for setups without a single fixed booth phone. This is independent of (and takes priority over) the `/admin` selection above.

## Order fulfillment

Orders are placed via the `submit_order` tool, whose `item` and `modifiers` are limited to the event's menu and modifiers (and checked again by the order route). With an event selected, the backend POSTs to `{MIXOLOGIST_BASE_URL}/api/order` with basic auth from `MIXOLOGIST_AUTH`:

```json
{
  "event": "<event slug>",
  "order": {
    "status": "queued",
    "key": "<timestamp>",
    "manual": true,
    "address": "Manual Order",
    "name": "AI Phone Booth",
    "item": "<item title>",
    "originalText": "",
    "modifiers": ["<modifier>", "..."]
  }
}
```

The order number returned in the response is read back to the caller. In [sample mode](#sample-mode) nothing is sent and the order number comes from the in-memory list.

### Mixologist credentials

`MIXOLOGIST_AUTH` is the `user:password` of an `admin` or `mixologist` login in Mixologist (the `kiosk` role cannot use the read API). Every request to Mixologist, the order POST and the event reads alike, builds its `Authorization` header in one place (`mixologistAuthHeader` in `mixologist.ts`): HTTP Basic with `base64("user:password")` and no trailing colon, which Mixologist would count as part of the password. The reads are sent only by the booth's backend, never by the browser, and use at most `?state=OPEN|CLOSED` (Mixologist answers 400 to anything else).

## Knowledge base

Custom knowledge can be inserted via a Twilio Knowledge Base. Set `TWILIO_TAC_KNOWLEDGE_BASE_ID` to inject a `search_knowledge_base` tool the agent can call to look up domain-specific facts before answering. If unset, the tool is not added and the agent relies only on its system prompt.
