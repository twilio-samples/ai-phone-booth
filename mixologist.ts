// Client for the Mixologist read API (twilio-labs/twilio-mixologist, "Read
// API"): the single source of truth for an event's slug, mode, menu and
// modifiers. Only called when an admin picks an event, clicks "Refresh from
// Mixologist" or opens the event list; startup and live calls never contact it.
//
// Everything that can be tested without a network (response validation, the
// auth header) is a pure function. Error messages never contain credentials.

export const MODES = ["barista", "smoothie", "cocktail"] as const;
export type Mode = (typeof MODES)[number];

export function isMode(value: unknown): value is Mode {
  return typeof value === "string" && (MODES as readonly string[]).includes(value);
}

export interface MenuItem {
  title: string;
  shortTitle: string;
  description: string;
}

export type EventState = "OPEN" | "CLOSED";

export interface MixologistEvent {
  slug: string;
  title: string;
  state: EventState;
  mode: Mode;
  items: MenuItem[];
  modifiers: string[];
}

export type MixologistErrorKind =
  | "not_configured"
  | "unreachable"
  | "unauthorized"
  | "not_found"
  | "bad_request"
  | "unexpected_mode"
  | "unexpected_state"
  | "malformed";

export class MixologistError extends Error {
  readonly kind: MixologistErrorKind;
  constructor(kind: MixologistErrorKind, message: string) {
    super(message);
    this.name = "MixologistError";
    this.kind = kind;
  }
}

export const REQUEST_TIMEOUT_MS = 5000;

// ─── pure helpers ─────────────────────────────────────────────────────────────

// The Authorization header for every call to Mixologist, reads and order POSTs
// alike (one construction, used by orders.ts too): HTTP Basic with
// base64(MIXOLOGIST_AUTH), where MIXOLOGIST_AUTH is the full "user:password".
// No trailing colon: Mixologist splits on the first ":" and compares user and
// password exactly, so "user:password:" has the password "password:" and gets
// a 401 (checked against Mixologist with the read API, twilio-mixologist#283).
export function mixologistAuthHeader(auth: string): string {
  // UTF-8, not btoa(): btoa throws on any character outside Latin-1.
  return `Basic ${Buffer.from(auth, "utf8").toString("base64")}`;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function malformed(what: string): MixologistError {
  return new MixologistError("malformed", `Mixologist sent an unexpected response (${what}).`);
}

// Validates one event from the read API. Throws MixologistError("malformed")
// for a wrong shape and MixologistError("unexpected_mode") for a mode this
// booth does not know. Modifiers are trimmed, de-duplicated and empties
// dropped (Mixologist does the same, this keeps the booth safe regardless).
export function parseEvent(raw: unknown): MixologistEvent {
  if (!isRecord(raw)) throw malformed("event is not an object");
  const { slug, title, state, mode, items, modifiers } = raw;
  if (typeof slug !== "string" || !slug.trim()) throw malformed("missing slug");
  if (typeof title !== "string") throw malformed("missing title");
  if (typeof state !== "string") throw malformed("missing state");
  if (state !== "OPEN" && state !== "CLOSED") {
    throw new MixologistError(
      "unexpected_state",
      `Event "${slug}" is "${state}" in Mixologist; the booth can only use open or paused events.`,
    );
  }
  if (typeof mode !== "string") throw malformed("missing mode");
  if (!isMode(mode)) {
    throw new MixologistError(
      "unexpected_mode",
      `Event "${slug}" uses the mode "${mode}", which this booth does not support (use ${MODES.join(", ")}).`,
    );
  }
  if (!Array.isArray(items)) throw malformed("items is not a list");
  if (!Array.isArray(modifiers)) throw malformed("modifiers is not a list");

  const seenTitles = new Set<string>();
  const parsedItems: MenuItem[] = [];
  for (const item of items) {
    if (!isRecord(item) || typeof item.title !== "string" || !item.title.trim()) throw malformed("an item has no title");
    if (item.shortTitle !== undefined && typeof item.shortTitle !== "string") throw malformed("an item shortTitle is not text");
    if (item.description !== undefined && typeof item.description !== "string") throw malformed("an item description is not text");
    const itemTitle = item.title.trim();
    if (seenTitles.has(itemTitle)) continue; // the order API matches on title, so a duplicate adds nothing
    seenTitles.add(itemTitle);
    parsedItems.push({
      title: itemTitle,
      shortTitle: (item.shortTitle ?? "").trim(),
      description: (item.description ?? "").trim(),
    });
  }

  const parsedModifiers: string[] = [];
  for (const modifier of modifiers) {
    if (typeof modifier !== "string") throw malformed("a modifier is not text");
    const trimmed = modifier.trim();
    if (trimmed && !parsedModifiers.includes(trimmed)) parsedModifiers.push(trimmed);
  }

  return { slug: slug.trim(), title: title.trim(), state, mode, items: parsedItems, modifiers: parsedModifiers };
}

// Validates the list response. An event in a mode this booth does not support,
// or in a state other than OPEN or CLOSED (draft, ended, ...), is left out (it
// simply is not selectable); any other malformed entry makes
// the whole response malformed.
export function parseEventList(raw: unknown): MixologistEvent[] {
  if (!isRecord(raw) || !Array.isArray(raw.events)) throw malformed("no events list");
  const events: MixologistEvent[] = [];
  for (const entry of raw.events) {
    try {
      events.push(parseEvent(entry));
    } catch (err) {
      if (err instanceof MixologistError && (err.kind === "unexpected_mode" || err.kind === "unexpected_state")) continue;
      throw err;
    }
  }
  return events;
}

/** One event as /admin's event list shows it: its summary, plus the menu for the read-only preview (display only; saving always re-fetches). */
export function toEventListEntry(event: MixologistEvent) {
  return {
    slug: event.slug,
    title: event.title,
    state: event.state,
    mode: event.mode,
    itemCount: event.items.length,
    modifierCount: event.modifiers.length,
    items: event.items,
    modifiers: event.modifiers,
  };
}

// ─── network ──────────────────────────────────────────────────────────────────

export function isMixologistConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.MIXOLOGIST_BASE_URL?.trim() && env.MIXOLOGIST_AUTH?.trim());
}

async function request(path: string): Promise<unknown> {
  const base = process.env.MIXOLOGIST_BASE_URL?.trim();
  const auth = process.env.MIXOLOGIST_AUTH?.trim();
  if (!base || !auth) {
    throw new MixologistError("not_configured", "Mixologist is not configured (set MIXOLOGIST_BASE_URL and MIXOLOGIST_AUTH).");
  }

  let res: Response;
  try {
    res = await fetch(`${base.replace(/\/$/, "")}${path}`, {
      headers: { Authorization: mixologistAuthHeader(auth), Accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw new MixologistError("unreachable", timedOut
      ? "Mixologist did not answer in time."
      : "Could not reach Mixologist.");
  }

  if (res.status === 401 || res.status === 403) {
    throw new MixologistError("unauthorized", "Mixologist rejected the booth's credentials (check MIXOLOGIST_AUTH; the login needs the admin or mixologist role).");
  }
  if (res.status === 404) throw new MixologistError("not_found", "Mixologist does not know that event, or it is not available any more.");
  if (res.status === 400) throw new MixologistError("bad_request", "Mixologist rejected the request.");
  if (!res.ok) throw new MixologistError("unreachable", `Mixologist is not available right now (HTTP ${res.status}).`);

  try {
    return await res.json();
  } catch {
    throw malformed("not JSON");
  }
}

/** GET /api/event: every OPEN or CLOSED (paused) event in a supported mode. */
export async function listEvents(): Promise<MixologistEvent[]> {
  return parseEventList(await request("/api/event"));
}

/** GET /api/event/{slug}. Throws "not_found" if unknown or not exposed. */
export async function getEvent(slug: string): Promise<MixologistEvent> {
  const event = parseEvent(await request(`/api/event/${encodeURIComponent(slug)}`));
  if (event.slug !== slug) throw malformed("slug does not match the request");
  return event;
}
