import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MixologistError,
  getEvent,
  isMixologistConfigured,
  listEvents,
  mixologistAuthHeader,
  parseEvent,
  parseEventList,
  toEventListEntry,
} from "../mixologist.ts";

const EVENT = {
  slug: "signal-london",
  title: "SIGNAL London",
  state: "OPEN",
  mode: "cocktail",
  items: [{ title: "Irish Lovers", shortTitle: "Irish", description: "Espresso, brown sugar, Jameson" }],
  modifiers: ["Oat milk", "Extra shot"],
};

const kindOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    return err instanceof MixologistError ? err.kind : `other: ${String(err)}`;
  }
  return "no error";
};

describe("mixologistAuthHeader", () => {
  it("is Basic base64 of user:password with no trailing colon (Mixologist compares the password exactly)", () => {
    expect(mixologistAuthHeader("booth:s3cret")).toBe(`Basic ${btoa("booth:s3cret")}`);
    expect(mixologistAuthHeader("booth:s3cret")).toBe("Basic Ym9vdGg6czNjcmV0");
  });
});

describe("parseEvent", () => {
  it("accepts a well-formed event", () => {
    expect(parseEvent(EVENT)).toEqual(EVENT);
  });

  it("accepts a paused (CLOSED) event", () => {
    expect(parseEvent({ ...EVENT, state: "CLOSED" }).state).toBe("CLOSED");
  });

  it.each(["barista", "smoothie", "cocktail"])("accepts the mode %s", (mode) => {
    expect(parseEvent({ ...EVENT, mode }).mode).toBe(mode);
  });

  it.each(["coffee", "drinks", "tea", "", "Barista"])("rejects the unsupported mode %j with a clear error", (mode) => {
    expect(kindOf(() => parseEvent({ ...EVENT, mode }))).toBe("unexpected_mode");
    expect(() => parseEvent({ ...EVENT, mode })).toThrow(/does not support/);
  });

  it("trims, de-duplicates and drops empty modifiers", () => {
    expect(parseEvent({ ...EVENT, modifiers: [" Oat ", "", "  ", "Oat", "Shot"] }).modifiers).toEqual(["Oat", "Shot"]);
  });

  it("accepts an event without modifiers", () => {
    expect(parseEvent({ ...EVENT, modifiers: [] }).modifiers).toEqual([]);
  });

  it("fills a missing shortTitle or description with an empty string", () => {
    expect(parseEvent({ ...EVENT, items: [{ title: "Calma" }] }).items).toEqual([{ title: "Calma", shortTitle: "", description: "" }]);
  });

  it("drops duplicate item titles", () => {
    const item = EVENT.items[0];
    expect(parseEvent({ ...EVENT, items: [item, { ...item, description: "again" }] }).items).toEqual([item]);
  });

  it.each([
    ["null", null],
    ["an array", []],
    ["a string", "event"],
    ["no slug", { ...EVENT, slug: undefined }],
    ["an empty slug", { ...EVENT, slug: " " }],
    ["no title", { ...EVENT, title: undefined }],
    ["no state", { ...EVENT, state: undefined }],
    ["no mode", { ...EVENT, mode: undefined }],
    ["no items array", { ...EVENT, items: undefined }],
    ["items that is not a list", { ...EVENT, items: "Espresso" }],
    ["no modifiers array", { ...EVENT, modifiers: undefined }],
    ["modifiers that is not a list", { ...EVENT, modifiers: "Oat milk" }],
    ["a non-text modifier", { ...EVENT, modifiers: ["Oat", 3] }],
    ["an item without a title", { ...EVENT, items: [{ shortTitle: "x" }] }],
    ["an item that is not an object", { ...EVENT, items: ["Espresso"] }],
    ["a non-text description", { ...EVENT, items: [{ title: "x", description: 4 }] }],
  ])("rejects a malformed event: %s", (_name, raw) => {
    expect(kindOf(() => parseEvent(raw))).toBe("malformed");
  });
});

describe("parseEventList", () => {
  it("accepts a list", () => {
    expect(parseEventList({ events: [EVENT, { ...EVENT, slug: "b", mode: "barista" }] })).toHaveLength(2);
  });

  it("leaves out events that are neither open nor paused, instead of failing the list", () => {
    const events = parseEventList({ events: [{ ...EVENT, slug: "a" }, { ...EVENT, slug: "b", state: "ENDED" }, { ...EVENT, slug: "c", state: "DRAFT" }] });
    expect(events.map((e) => e.slug)).toEqual(["a"]);
  });

  it("names the state when a single event is not open or paused", () => {
    expect(kindOf(() => parseEvent({ ...EVENT, state: "ENDED" }))).toBe("unexpected_state");
  });

  it("builds a header for credentials with non-Latin-1 characters", () => {
    expect(mixologistAuthHeader("booth:pässword")).toBe(`Basic ${Buffer.from("booth:pässword", "utf8").toString("base64")}`);
  });

  it("accepts an empty list", () => {
    expect(parseEventList({ events: [] })).toEqual([]);
  });

  it("leaves out events in a mode the booth does not support", () => {
    expect(parseEventList({ events: [{ ...EVENT, mode: "tea" }, EVENT] }).map((e) => e.slug)).toEqual(["signal-london"]);
  });

  it.each([
    ["no body", undefined],
    ["a bare array", [EVENT]],
    ["no events key", {}],
    ["events that is not a list", { events: EVENT }],
    ["a malformed event in the list", { events: [EVENT, { ...EVENT, items: undefined }] }],
  ])("rejects a malformed list: %s", (_name, raw) => {
    expect(kindOf(() => parseEventList(raw))).toBe("malformed");
  });
});

describe("fetching", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const saved = { base: process.env.MIXOLOGIST_BASE_URL, auth: process.env.MIXOLOGIST_AUTH };

  const respond = (status: number, body: unknown) =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

  beforeEach(() => {
    process.env.MIXOLOGIST_BASE_URL = "https://mix.example.com/";
    process.env.MIXOLOGIST_AUTH = "booth:s3cret";
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const [key, value] of [["MIXOLOGIST_BASE_URL", saved.base], ["MIXOLOGIST_AUTH", saved.auth]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const failure = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (err) {
      return err as MixologistError;
    }
    throw new Error("expected a failure");
  };

  it("lists events with basic auth and no query string", async () => {
    fetchMock.mockResolvedValue(respond(200, { events: [EVENT] }));
    expect(await listEvents()).toEqual([EVENT]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://mix.example.com/api/event");
    expect(init.headers.Authorization).toBe("Basic Ym9vdGg6czNjcmV0");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("fetches one event by slug, encoded", async () => {
    fetchMock.mockResolvedValue(respond(200, { ...EVENT, slug: "a b" }));
    expect((await getEvent("a b")).slug).toBe("a b");
    expect(fetchMock.mock.calls[0][0]).toBe("https://mix.example.com/api/event/a%20b");
  });

  it("rejects an answer for a different slug", async () => {
    fetchMock.mockResolvedValue(respond(200, EVENT));
    expect((await failure(getEvent("other"))).kind).toBe("malformed");
  });

  it("reports an unexpected mode from the single-event route", async () => {
    fetchMock.mockResolvedValue(respond(200, { ...EVENT, mode: "tea" }));
    expect((await failure(getEvent("signal-london"))).kind).toBe("unexpected_mode");
  });

  it.each([
    [401, "unauthorized"],
    [403, "unauthorized"],
    [404, "not_found"],
    [400, "bad_request"],
    [500, "unreachable"],
    [503, "unreachable"],
  ])("maps HTTP %i to %s", async (status, kind) => {
    fetchMock.mockResolvedValue(respond(status, "nope"));
    expect((await failure(getEvent("signal-london"))).kind).toBe(kind);
  });

  it("maps a network failure and a timeout to unreachable", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect((await failure(listEvents())).kind).toBe("unreachable");
    fetchMock.mockRejectedValueOnce(Object.assign(new Error("timed out"), { name: "TimeoutError" }));
    const err = await failure(listEvents());
    expect(err.kind).toBe("unreachable");
    expect(err.message).toMatch(/in time/);
  });

  it("maps a body that is not JSON to malformed", async () => {
    fetchMock.mockResolvedValue(respond(200, "<html>"));
    expect((await failure(listEvents())).kind).toBe("malformed");
  });

  it("never puts the credentials or the URL in an error message", async () => {
    for (const mock of [respond(401, "x"), new TypeError("connect ECONNREFUSED https://mix.example.com booth:s3cret")]) {
      if (mock instanceof Response) fetchMock.mockResolvedValueOnce(mock);
      else fetchMock.mockRejectedValueOnce(mock);
      const err = await failure(listEvents());
      expect(err.message).not.toContain("s3cret");
      expect(err.message).not.toContain("mix.example.com");
    }
  });

  it("does not call out without configuration", async () => {
    delete process.env.MIXOLOGIST_AUTH;
    expect(isMixologistConfigured()).toBe(false);
    expect((await failure(listEvents())).kind).toBe("not_configured");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("isMixologistConfigured", () => {
  it("needs both the base URL and the credentials", () => {
    expect(isMixologistConfigured({ MIXOLOGIST_BASE_URL: "https://x", MIXOLOGIST_AUTH: "u:p" })).toBe(true);
    expect(isMixologistConfigured({ MIXOLOGIST_BASE_URL: "https://x" })).toBe(false);
    expect(isMixologistConfigured({ MIXOLOGIST_AUTH: "u:p" })).toBe(false);
    expect(isMixologistConfigured({ MIXOLOGIST_BASE_URL: " ", MIXOLOGIST_AUTH: "u:p" })).toBe(false);
  });
});

describe("toEventListEntry", () => {
  it("keeps the summary fields and adds the menu for the preview", () => {
    expect(toEventListEntry(parseEvent(EVENT))).toEqual({
      slug: "signal-london",
      title: "SIGNAL London",
      state: "OPEN",
      mode: "cocktail",
      itemCount: 1,
      modifierCount: 2,
      items: [{ title: "Irish Lovers", shortTitle: "Irish", description: "Espresso, brown sugar, Jameson" }],
      modifiers: ["Oat milk", "Extra shot"],
    });
  });

  it("has empty lists, not missing ones, for an event without a menu or modifiers", () => {
    const entry = toEventListEntry(parseEvent({ ...EVENT, items: [], modifiers: [] }));
    expect(entry).toMatchObject({ itemCount: 0, modifierCount: 0, items: [], modifiers: [] });
  });
});
