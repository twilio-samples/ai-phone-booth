# Configuration

Every setting has an `.env` default (see `.env.example`). A subset of them — the ones that change per event rather than per deployment — can also be overridden at runtime from `/admin` without redeploying. Overrides are written to a Twilio Sync Document and merged over the `.env` defaults in `config.ts`; saving `/admin` restarts the process so the new values take effect.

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
| `MIXOLOGIST_BASE_URL` / `MIXOLOGIST_AUTH` | Yes | Order-fulfillment backend base URL and `user:password` basic auth — see [Order fulfillment](#order-fulfillment) |
| `TWILIO_TAC_KNOWLEDGE_BASE_ID` | No | Knowledge base SID — see [Knowledge base](#knowledge-base) |
| `DRINK_TYPE` | No (admin-overridable) | See [Booth persona and menu](#booth-persona-and-menu) |
| `MENU_ITEMS` | No (admin-overridable) | See [Booth persona and menu](#booth-persona-and-menu) |
| `EVENT_NAME` | No (admin-overridable) | Lowercase-hyphenated identifier sent in order payloads |
| `EVENT_DISPLAY_NAME` | No (admin-overridable) | Human-readable event name mentioned in the agent's greeting and system prompt; omitted if unset |
| `LANGUAGES` | No (admin-overridable) | Languages guests can pick, default first — see [Languages](#languages) |
| `ATTRACT_MODE` / `ATTRACT_DEV` | No (admin-overridable) | See [Attract mode](#attract-mode) |
| `ALLOW_PHONE_NUMBER_OVERRIDE` | No (admin-overridable) | See [Phone number override](#phone-number-override) |

## Runtime config via /admin

Visit `/admin` (protected by `ADMIN_USER`/`ADMIN_PASS`) to change the following without editing `.env` or redeploying: attract mode, phone number override, which SIP address is active, drink type, event name, event display name, menu items, and the enabled languages. The page shows the current effective config and the number of active calls, validates input, writes it to the Sync document, and restarts the process to apply it.

The page saves through `POST /api/admin/config`. That route validates the whole config on every save, so a script that calls it directly must send every field, including `languages` (a non-empty list, default first, from `en`, `en-uk`, `en-au`, `de`, `es`, `fr`). A body without `languages` is rejected with "Pick at least one language."

## Booth persona and menu

`DRINK_TYPE` selects a persona preset (role label, venue label, icon, and hero image) and the default menu if `MENU_ITEMS` isn't set:

| `DRINK_TYPE` | Role | Venue | Icon |
|--------------|------|-------|------|
| `coffee` (default) | Barista | Twilio Cafe | ☕ |
| `smoothie` | Smoothie Bartender | Smoothie Bar | 🍹 |
| `drinks` | Mixologist | Cocktail Bar | 🍸 |

`MENU_ITEMS` is a comma-separated list; items with descriptions use `Name(ingredient, ingredient, ...)` syntax, e.g.:

```
Macarena(Strawberry, Pineapple, Apple, Passion Fruit, Goji, Vanilla),La Isla Bonita(Pineapple, Banana, Coconut Milk, Dates, Blue Spirulina)
```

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

Orders are placed via the `submit_order` tool. When called, the backend POSTs to `{MIXOLOGIST_BASE_URL}/api/order` with basic auth from `MIXOLOGIST_AUTH`:

```json
{
  "event": "<EVENT_NAME>",
  "order": {
    "status": "queued",
    "key": "<timestamp>",
    "manual": true,
    "address": "Manual Order",
    "name": "AI Phone Booth",
    "item": "<menu item name>",
    "originalText": "",
    "modifiers": ["<modifier>", "..."]
  }
}
```

The order number returned in the response is read back to the caller. Both `MIXOLOGIST_BASE_URL` and `MIXOLOGIST_AUTH` must be set — there is no fallback if they're missing.

## Knowledge base

Custom knowledge can be inserted via a Twilio Knowledge Base. Set `TWILIO_TAC_KNOWLEDGE_BASE_ID` to inject a `search_knowledge_base` tool the agent can call to look up domain-specific facts before answering. If unset, the tool is not added and the agent relies only on its system prompt.
