import { describe, expect, it } from "vitest";
import { eventSlugToFetch, validateAdminConfig, type EventResolution } from "../adminConfigValidation.ts";
import type { MixologistEvent } from "../mixologist.ts";

const NOW = new Date("2026-12-01T10:00:00Z");
const EVENT: MixologistEvent = {
  slug: "signal-berlin",
  title: "SIGNAL Berlin",
  state: "OPEN",
  mode: "cocktail",
  items: [{ title: "Irish Lovers", shortTitle: "Irish", description: "Espresso, whiskey" }],
  modifiers: ["Extra shot"],
};
const SIP = ["sip:booth@example.com", "sip:booth2@example.com"];
const optionsFor = (event: EventResolution) => ({ sipPhoneAddresses: SIP, event, now: NOW });
const DEFAULT_OPTIONS = optionsFor({ status: "unchanged" });
const FETCHED = optionsFor({ status: "fetched", event: EVENT });

const VALID_BODY = {
  attractMode: true,
  allowPhoneNumberOverride: false,
  eventSlug: "signal-berlin",
  eventDisplayName: "WeAreDevelopers World Congress",
  sipPhoneAddress: "sip:booth@example.com",
  languages: ["en", "de"],
};

describe("validateAdminConfig", () => {
  it("accepts a fully valid body and returns no errors", () => {
    const result = validateAdminConfig(VALID_BODY, DEFAULT_OPTIONS);
    expect(result.errors).toEqual({});
    expect(result.config).toEqual({
      attractMode: true,
      allowPhoneNumberOverride: false,
      eventDisplayName: "WeAreDevelopers World Congress",
      useMockData: false,
      sipPhoneAddress: "sip:booth@example.com",
      languages: ["en", "de"],
    });
  });

  describe("event", () => {
    it("stores a snapshot of the freshly fetched event, not anything the browser sent", () => {
      const result = validateAdminConfig(
        { ...VALID_BODY, mode: "smoothie", items: [{ title: "Hacked" }], modifiers: ["Free drinks"], eventTitle: "Fake" },
        FETCHED,
      );
      expect(result.errors).toEqual({});
      expect(result.config).toMatchObject({
        eventSlug: "signal-berlin",
        eventTitle: "SIGNAL Berlin",
        mode: "cocktail",
        items: EVENT.items,
        modifiers: ["Extra shot"],
        mixologistSyncedAt: "2026-12-01T10:00:00.000Z",
      });
      expect(result.config).not.toHaveProperty("drinkType");
    });

    it("accepts a paused (CLOSED) event", () => {
      const result = validateAdminConfig(VALID_BODY, optionsFor({ status: "fetched", event: { ...EVENT, state: "CLOSED" } }));
      expect(result.errors).toEqual({});
    });

    it("never takes the display name from the event title", () => {
      const result = validateAdminConfig({ ...VALID_BODY, eventDisplayName: "" }, FETCHED);
      expect(result.config?.eventDisplayName).toBe("");
      expect(result.config?.eventTitle).toBe("SIGNAL Berlin");
    });

    it("reports a lookup failure on eventSlug and saves nothing", () => {
      const result = validateAdminConfig(VALID_BODY, optionsFor({ status: "failed", message: "Mixologist does not know that event." }));
      expect(result.errors.eventSlug).toBe("Mixologist does not know that event.");
      expect(result.config).toBeNull();
    });

    it("rejects an event without menu items", () => {
      const result = validateAdminConfig(VALID_BODY, optionsFor({ status: "fetched", event: { ...EVENT, items: [] } }));
      expect(result.errors.eventSlug).toBe("The event has no menu items in Mixologist.");
    });

    it("rejects an unsupported mode or state that slipped through", () => {
      const badMode = validateAdminConfig(VALID_BODY, optionsFor({ status: "fetched", event: { ...EVENT, mode: "coffee" as never } }));
      expect(badMode.errors.eventSlug).toContain("barista, smoothie, cocktail");
      const badState = validateAdminConfig(VALID_BODY, optionsFor({ status: "fetched", event: { ...EVENT, state: "ENDED" as never } }));
      expect(badState.errors.eventSlug).toBe("The event must be open or paused in Mixologist.");
    });

    it("rejects an event that is not the one that was asked for", () => {
      const result = validateAdminConfig({ ...VALID_BODY, eventSlug: "other" }, FETCHED);
      expect(result.errors.eventSlug).toBe("Mixologist returned a different event than the one selected.");
    });

    it("rejects a non-string eventSlug", () => {
      const result = validateAdminConfig({ ...VALID_BODY, eventSlug: 42 }, DEFAULT_OPTIONS);
      expect(result.errors.eventSlug).toBe("Must be an event slug.");
    });

    it("needs no eventSlug at all (sample mode, or the stored event stays)", () => {
      const { eventSlug: _omitted, ...body } = VALID_BODY;
      expect(validateAdminConfig(body, DEFAULT_OPTIONS).errors).toEqual({});
    });
  });

  describe("useMockData", () => {
    it("is optional, defaults to false and is kept when true", () => {
      expect(validateAdminConfig(VALID_BODY, DEFAULT_OPTIONS).config?.useMockData).toBe(false);
      expect(validateAdminConfig({ ...VALID_BODY, useMockData: true }, DEFAULT_OPTIONS).config?.useMockData).toBe(true);
    });

    it("must be a boolean", () => {
      const result = validateAdminConfig({ ...VALID_BODY, useMockData: "yes" }, DEFAULT_OPTIONS);
      expect(result.errors.useMockData).toBe("Must be true or false.");
      expect(result.config).toBeNull();
    });

    it("saves with no event resolution (nothing fetched, the stored snapshot stays)", () => {
      const result = validateAdminConfig({ ...VALID_BODY, useMockData: true }, DEFAULT_OPTIONS);
      expect(result.config).not.toHaveProperty("eventSlug");
    });
  });

  describe("eventSlugToFetch", () => {
    it("fetches only a slug that differs from the stored one", () => {
      expect(eventSlugToFetch({ eventSlug: " new-event " }, "old-event")).toBe("new-event");
      expect(eventSlugToFetch({ eventSlug: "new-event" }, undefined)).toBe("new-event");
    });

    it("does not fetch for no slug, an empty one, or the stored one", () => {
      expect(eventSlugToFetch({}, "old-event")).toBeNull();
      expect(eventSlugToFetch({ eventSlug: "" }, "old-event")).toBeNull();
      expect(eventSlugToFetch({ eventSlug: "old-event" }, "old-event")).toBeNull();
      expect(eventSlugToFetch({ eventSlug: 7 }, undefined)).toBeNull();
    });
  });

  it("rejects a non-boolean attractMode", () => {
    const result = validateAdminConfig({ ...VALID_BODY, attractMode: "true" }, DEFAULT_OPTIONS);
    expect(result.errors.attractMode).toBe("Must be true or false.");
    expect(result.config).toBeNull();
  });

  it("rejects a non-boolean allowPhoneNumberOverride", () => {
    const result = validateAdminConfig({ ...VALID_BODY, allowPhoneNumberOverride: 1 }, DEFAULT_OPTIONS);
    expect(result.errors.allowPhoneNumberOverride).toBe("Must be true or false.");
  });

  it("rejects an eventDisplayName longer than 80 characters", () => {
    const result = validateAdminConfig({ ...VALID_BODY, eventDisplayName: "x".repeat(81) }, DEFAULT_OPTIONS);
    expect(result.errors.eventDisplayName).toBe("Must be 80 characters or fewer.");
  });

  it("rejects an eventDisplayName containing angle brackets", () => {
    const result = validateAdminConfig({ ...VALID_BODY, eventDisplayName: "<script>" }, DEFAULT_OPTIONS);
    expect(result.errors.eventDisplayName).toBe("Cannot contain < or > characters.");
  });

  it("allows an empty eventDisplayName", () => {
    const result = validateAdminConfig({ ...VALID_BODY, eventDisplayName: "" }, DEFAULT_OPTIONS);
    expect(result.errors.eventDisplayName).toBeUndefined();
  });

  it("accepts each configured sipPhoneAddress candidate", () => {
    for (const sipPhoneAddress of DEFAULT_OPTIONS.sipPhoneAddresses) {
      const result = validateAdminConfig({ ...VALID_BODY, sipPhoneAddress }, DEFAULT_OPTIONS);
      expect(result.errors.sipPhoneAddress).toBeUndefined();
    }
  });

  it("rejects a sipPhoneAddress not in the configured candidates", () => {
    const result = validateAdminConfig({ ...VALID_BODY, sipPhoneAddress: "sip:unknown@example.com" }, DEFAULT_OPTIONS);
    expect(result.errors.sipPhoneAddress).toBe(
      "Must be one of the configured SIP addresses: sip:booth@example.com, sip:booth2@example.com.",
    );
    expect(result.config).toBeNull();
  });

  it("rejects an empty sipPhoneAddress", () => {
    const result = validateAdminConfig({ ...VALID_BODY, sipPhoneAddress: "" }, DEFAULT_OPTIONS);
    expect(result.errors.sipPhoneAddress).toBeDefined();
  });

  it("reports a clear error when no SIP addresses are configured at all", () => {
    const result = validateAdminConfig({ ...VALID_BODY, sipPhoneAddress: "" }, { ...DEFAULT_OPTIONS, sipPhoneAddresses: [] });
    expect(result.errors.sipPhoneAddress).toBe("No SIP addresses are configured (set SIP_PHONE_ADDRESS).");
  });

  it("accumulates multiple errors at once", () => {
    const result = validateAdminConfig(
      {
        attractMode: "yes",
        allowPhoneNumberOverride: "no",
        eventSlug: 42,
        eventDisplayName: "<b>",
        sipPhoneAddress: "sip:unknown@example.com",
      },
      DEFAULT_OPTIONS,
    );
    expect(Object.keys(result.errors).sort()).toEqual([
      "allowPhoneNumberOverride",
      "attractMode",
      "eventDisplayName",
      "eventSlug",
      "languages",
      "sipPhoneAddress",
    ]);
    expect(result.config).toBeNull();
  });

  it("treats a missing field the same as an empty/invalid value rather than throwing", () => {
    expect(() => validateAdminConfig({}, DEFAULT_OPTIONS)).not.toThrow();
    const result = validateAdminConfig({}, DEFAULT_OPTIONS);
    expect(result.config).toBeNull();
    expect(Object.keys(result.errors).length).toBeGreaterThan(0);
  });

  describe("languages", () => {
    it("keeps the order, since the first language is the default", () => {
      const result = validateAdminConfig({ ...VALID_BODY, languages: ["fr", "en"] }, DEFAULT_OPTIONS);
      expect(result.errors).toEqual({});
      expect(result.config?.languages).toEqual(["fr", "en"]);
    });

    it("requires at least one language", () => {
      for (const languages of [[], undefined, "en", null]) {
        const result = validateAdminConfig({ ...VALID_BODY, languages }, DEFAULT_OPTIONS);
        expect(result.errors.languages).toBe("Pick at least one language.");
        expect(result.config).toBeNull();
      }
    });

    it("rejects unsupported languages", () => {
      const result = validateAdminConfig({ ...VALID_BODY, languages: ["en", "klingon"] }, DEFAULT_OPTIONS);
      expect(result.errors.languages).toBe("Languages must be from: en, en-uk, en-au, de, es, fr.");
    });

    it("rejects duplicates", () => {
      const result = validateAdminConfig({ ...VALID_BODY, languages: ["en", "en"] }, DEFAULT_OPTIONS);
      expect(result.errors.languages).toBe("Each language can only be listed once.");
    });
  });
});
