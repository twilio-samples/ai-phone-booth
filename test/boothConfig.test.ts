import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compareWithSnapshot, mergeBoothConfig, readSnapshot, snapshotFromEvent, withSnapshot } from "../boothConfig.ts";
import { SAMPLE_ITEMS, SAMPLE_MODIFIERS } from "../sampleMode.ts";
import type { BoothConfig } from "../sync.ts";

const ENV_KEYS = [
  "ATTRACT_MODE",
  "ALLOW_PHONE_NUMBER_OVERRIDE",
  "SIP_PHONE_ADDRESS",
  "LANGUAGES",
] as const;

let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  savedEnv = {};
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

const SNAPSHOT = {
  eventSlug: "signal-berlin",
  eventTitle: "SIGNAL Berlin",
  mode: "cocktail",
  items: [
    { title: "Irish Lovers", shortTitle: "Irish", description: "Espresso, whiskey" },
    { title: "Blue Gin Lovers", shortTitle: "Blue Gin", description: "Espresso, gin" },
  ],
  modifiers: ["Extra shot"],
  mixologistSyncedAt: "2026-12-01T10:00:00.000Z",
} satisfies BoothConfig;

describe("mergeBoothConfig", () => {
  it("runs in sample mode when nothing is stored, with the sample menu and no env fallback", () => {
    expect(mergeBoothConfig({})).toEqual({
      attractMode: false,
      allowPhoneNumberOverride: false,
      eventDisplayName: "",
      sipPhoneAddress: "",
      languages: ["en"],
      sampleMode: true,
      useMockData: false,
      savedEvent: null,
      eventSlug: "",
      eventTitle: "",
      mode: "barista",
      items: [...SAMPLE_ITEMS],
      modifiers: [...SAMPLE_MODIFIERS],
      mixologistSyncedAt: "",
    });
  });

  it("falls back to env vars for the remaining settings when nothing is stored", () => {
    process.env.ATTRACT_MODE = "true";
    process.env.ALLOW_PHONE_NUMBER_OVERRIDE = "true";
    process.env.SIP_PHONE_ADDRESS = "sip:booth@example.com";
    process.env.LANGUAGES = "de, en";

    const result = mergeBoothConfig({});
    expect(result).toMatchObject({
      attractMode: true,
      allowPhoneNumberOverride: true,
      sipPhoneAddress: "sip:booth@example.com",
      languages: ["de", "en"],
    });
  });

  it("uses the stored event snapshot, and is not in sample mode", () => {
    expect(mergeBoothConfig({ ...SNAPSHOT, eventDisplayName: "Berlin" })).toMatchObject({
      sampleMode: false,
      ...SNAPSHOT,
      eventDisplayName: "Berlin",
    });
  });

  describe("useMockData", () => {
    it("runs the sample menu even though a snapshot is stored, and reports the saved event", () => {
      const result = mergeBoothConfig({ ...SNAPSHOT, useMockData: true });
      expect(result).toMatchObject({ sampleMode: true, useMockData: true, eventSlug: "", mode: "barista" });
      expect(result.items).toEqual([...SAMPLE_ITEMS]);
      expect(result.modifiers).toEqual([...SAMPLE_MODIFIERS]);
      expect(result.savedEvent).toEqual({
        slug: "signal-berlin", title: "SIGNAL Berlin", syncedAt: SNAPSHOT.mixologistSyncedAt,
        mode: "cocktail", items: SNAPSHOT.items, modifiers: SNAPSHOT.modifiers,
      });
    });

    it("returns to the stored event when switched off, with no refetch", () => {
      const result = mergeBoothConfig({ ...SNAPSHOT, useMockData: false });
      expect(result).toMatchObject({ sampleMode: false, useMockData: false, eventSlug: "signal-berlin", mode: "cocktail" });
    });

    it("defaults to off, and only a real true switches it on", () => {
      expect(mergeBoothConfig({ ...SNAPSHOT }).useMockData).toBe(false);
      expect(mergeBoothConfig({ ...SNAPSHOT, useMockData: "true" as never }).sampleMode).toBe(false);
    });

    it("withSnapshot keeps the flag and the snapshot", () => {
      expect(withSnapshot({ ...SNAPSHOT, useMockData: true }, SNAPSHOT)).toEqual({ useMockData: true, ...SNAPSHOT });
    });
  });

  it("ignores legacy fields from older Sync documents: they alone mean sample mode", () => {
    const legacy = { drinkType: "smoothie", eventName: "old-event", menuItems: "Mango Blast", eventDisplayName: "Old Event" } as BoothConfig;
    const result = mergeBoothConfig(legacy);
    expect(result.sampleMode).toBe(true);
    expect(result.mode).toBe("barista");
    expect(result.items).toEqual([...SAMPLE_ITEMS]);
    expect(result.eventDisplayName).toBe("Old Event"); // the display name is still its own, valid setting
    expect(result).not.toHaveProperty("drinkType");
    expect(result).not.toHaveProperty("eventName");
    expect(result).not.toHaveProperty("menuItems");
  });

  it("ignores legacy fields next to a snapshot", () => {
    const result = mergeBoothConfig({ ...SNAPSHOT, drinkType: "coffee", menuItems: "Espresso" } as BoothConfig);
    expect(result.mode).toBe("cocktail");
    expect(result.items.map((i) => i.title)).toEqual(["Irish Lovers", "Blue Gin Lovers"]);
  });

  it("treats a snapshot with an unsupported mode or no items as not stored", () => {
    expect(mergeBoothConfig({ ...SNAPSHOT, mode: "coffee" as never }).sampleMode).toBe(true);
    expect(mergeBoothConfig({ ...SNAPSHOT, items: [] }).sampleMode).toBe(true);
    expect(mergeBoothConfig({ ...SNAPSHOT, eventSlug: "" }).sampleMode).toBe(true);
  });

  it("lets a stored false override an env var true for boolean flags", () => {
    process.env.ATTRACT_MODE = "true";
    process.env.ALLOW_PHONE_NUMBER_OVERRIDE = "true";

    const result = mergeBoothConfig({ attractMode: false, allowPhoneNumberOverride: false });

    expect(result.attractMode).toBe(false);
    expect(result.allowPhoneNumberOverride).toBe(false);
  });

  it("trims eventDisplayName", () => {
    expect(mergeBoothConfig({ eventDisplayName: "  Signal Berlin  " }).eventDisplayName).toBe("Signal Berlin");
  });

  describe("sipPhoneAddress resolution", () => {
    it("picks the first candidate when nothing is stored", () => {
      process.env.SIP_PHONE_ADDRESS = "sip:booth1@example.com,sip:booth2@example.com";
      expect(mergeBoothConfig({}).sipPhoneAddress).toBe("sip:booth1@example.com");
    });

    it("keeps the stored selection when it's still one of the candidates", () => {
      process.env.SIP_PHONE_ADDRESS = "sip:booth1@example.com,sip:booth2@example.com";
      expect(mergeBoothConfig({ sipPhoneAddress: "sip:booth2@example.com" }).sipPhoneAddress).toBe("sip:booth2@example.com");
    });

    it("falls back to the first candidate when the stored selection is stale (no longer in the list)", () => {
      process.env.SIP_PHONE_ADDRESS = "sip:booth1@example.com,sip:booth2@example.com";
      expect(mergeBoothConfig({ sipPhoneAddress: "sip:retired@example.com" }).sipPhoneAddress).toBe("sip:booth1@example.com");
    });

    it("is backwards compatible with a single, non-list SIP_PHONE_ADDRESS", () => {
      process.env.SIP_PHONE_ADDRESS = "+14155551234";
      expect(mergeBoothConfig({}).sipPhoneAddress).toBe("+14155551234");
    });

    it("resolves to an empty string when SIP_PHONE_ADDRESS is unset", () => {
      expect(mergeBoothConfig({ sipPhoneAddress: "sip:booth1@example.com" }).sipPhoneAddress).toBe("");
    });

    it("trims whitespace around each candidate", () => {
      process.env.SIP_PHONE_ADDRESS = " sip:booth1@example.com , sip:booth2@example.com ";
      expect(mergeBoothConfig({}).sipPhoneAddress).toBe("sip:booth1@example.com");
      expect(mergeBoothConfig({ sipPhoneAddress: "sip:booth2@example.com" }).sipPhoneAddress).toBe("sip:booth2@example.com");
    });
  });

  describe("languages resolution", () => {
    it("defaults to English", () => {
      expect(mergeBoothConfig({}).languages).toEqual(["en"]);
    });

    it("uses LANGUAGES, in order, with the first as the default", () => {
      process.env.LANGUAGES = "fr,en,de";
      expect(mergeBoothConfig({}).languages).toEqual(["fr", "en", "de"]);
    });

    it("prefers the stored list over LANGUAGES", () => {
      process.env.LANGUAGES = "fr";
      expect(mergeBoothConfig({ languages: ["de", "en"] }).languages).toEqual(["de", "en"]);
    });

    it("falls back to LANGUAGES when the stored list is empty or holds nothing supported", () => {
      process.env.LANGUAGES = "es";
      expect(mergeBoothConfig({ languages: [] }).languages).toEqual(["es"]);
      expect(mergeBoothConfig({ languages: ["klingon"] }).languages).toEqual(["es"]);
    });

    it("drops unsupported and duplicate codes from a stored list", () => {
      expect(mergeBoothConfig({ languages: ["de", "klingon", "de", "en"] }).languages).toEqual(["de", "en"]);
    });
  });
});

describe("snapshot helpers", () => {
  const event = { slug: "a", title: "A", state: "CLOSED", mode: "smoothie", items: [{ title: "Calma", shortTitle: "", description: "" }], modifiers: [] } as const;

  it("snapshotFromEvent keeps what the booth needs and stamps the time", () => {
    expect(snapshotFromEvent({ ...event, items: [...event.items], modifiers: [] }, new Date("2026-12-01T10:00:00Z"))).toEqual({
      eventSlug: "a",
      eventTitle: "A",
      mode: "smoothie",
      items: [...event.items],
      modifiers: [],
      mixologistSyncedAt: "2026-12-01T10:00:00.000Z",
    });
  });

  it("readSnapshot returns null without a usable snapshot", () => {
    expect(readSnapshot({})).toBeNull();
    expect(readSnapshot({ drinkType: "coffee", menuItems: "Espresso" } as BoothConfig)).toBeNull();
    expect(readSnapshot(SNAPSHOT)).toEqual(SNAPSHOT);
  });

  it("withSnapshot keeps the known settings, drops legacy fields and swaps the snapshot", () => {
    const stored = { ...SNAPSHOT, attractMode: true, languages: ["en"], drinkType: "coffee", eventName: "old", menuItems: "x" } as BoothConfig;
    const next = { ...SNAPSHOT, eventSlug: "other" };
    expect(withSnapshot(stored, next)).toEqual({ attractMode: true, languages: ["en"], ...next });
    expect(withSnapshot(stored, null)).toEqual({ attractMode: true, languages: ["en"] });
  });
});

describe("compareWithSnapshot", () => {
  const snapshot = readSnapshot(SNAPSHOT)!;
  const live = (over: object = {}) => ({
    slug: "signal-berlin", title: "SIGNAL Berlin", state: "OPEN" as const, mode: "cocktail" as const,
    items: SNAPSHOT.items.map((i) => ({ ...i })), modifiers: [...SNAPSHOT.modifiers], ...over,
  });

  it("is up to date when mode, items and modifiers match (the title and state do not matter)", () => {
    expect(compareWithSnapshot(live(), snapshot)).toBe("up_to_date");
    expect(compareWithSnapshot(live({ title: "Renamed", state: "CLOSED" }), snapshot)).toBe("up_to_date");
  });

  it("sees a changed description, title, short title, added or removed item, or order", () => {
    const [a, b] = SNAPSHOT.items;
    expect(compareWithSnapshot(live({ items: [{ ...a, description: "new" }, b] }), snapshot)).toBe("changed");
    expect(compareWithSnapshot(live({ items: [{ ...a, title: "New" }, b] }), snapshot)).toBe("changed");
    expect(compareWithSnapshot(live({ items: [{ ...a, shortTitle: "New" }, b] }), snapshot)).toBe("changed");
    expect(compareWithSnapshot(live({ items: [a] }), snapshot)).toBe("changed");
    expect(compareWithSnapshot(live({ items: [b, a] }), snapshot)).toBe("changed");
  });

  it("sees changed modifiers and a changed mode", () => {
    expect(compareWithSnapshot(live({ modifiers: [] }), snapshot)).toBe("changed");
    expect(compareWithSnapshot(live({ modifiers: ["Extra shot", "No ice"] }), snapshot)).toBe("changed");
    expect(compareWithSnapshot(live({ mode: "barista" }), snapshot)).toBe("changed");
  });

  it("reports an event Mixologist no longer lists", () => {
    expect(compareWithSnapshot(undefined, snapshot)).toBe("not_listed");
  });
});
