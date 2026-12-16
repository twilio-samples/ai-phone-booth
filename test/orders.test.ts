import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mergeBoothConfig } from "../boothConfig.ts";
import { mixologistAuthHeader } from "../mixologist.ts";
import { placeOrder, validateOrder, type ActiveBooth } from "../orders.ts";
import { SAMPLE_BOOTH, SAMPLE_ITEMS, SAMPLE_MODIFIERS } from "../sampleMode.ts";
import { recordSampleOrder, resetSampleOrders, sampleOrders } from "../sampleOrders.ts";

const SAMPLE: ActiveBooth = { sampleMode: true, eventSlug: "", items: SAMPLE_BOOTH.items, modifiers: SAMPLE_BOOTH.modifiers };
const EVENT: ActiveBooth = {
  sampleMode: false,
  eventSlug: "signal-berlin",
  items: [{ title: "Irish Lovers" }, { title: "Blue Gin Lovers" }],
  modifiers: ["Extra shot", "No ice"],
};
const NO_MODIFIERS: ActiveBooth = { ...EVENT, modifiers: [] };

describe("mock data over a stored event", () => {
  it("makes orders go to the in-memory list with no network call", async () => {
    vi.stubGlobal("fetch", vi.fn());
    vi.spyOn(console, "log").mockImplementation(() => {});
    resetSampleOrders();
    const booth = mergeBoothConfig({
      eventSlug: "signal-berlin", eventTitle: "S", mode: "cocktail", mixologistSyncedAt: "x",
      items: [{ title: "Irish Lovers", shortTitle: "", description: "" }], modifiers: [], useMockData: true,
    });
    expect(await placeOrder(booth, { item: "Irish Lovers", modifiers: [] }, "CA1")).toMatchObject({ ok: false, status: 400 });
    expect(await placeOrder(booth, { item: "Espresso", modifiers: ["Oat milk"] }, "CA1")).toMatchObject({ ok: true, orderNumber: 1 });
    expect(fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});

describe("sample mode constant", () => {
  it("has exactly 5 coffee items and 3 milk options", () => {
    expect(SAMPLE_ITEMS).toHaveLength(5);
    expect(SAMPLE_MODIFIERS).toHaveLength(3);
    expect(SAMPLE_BOOTH.mode).toBe("barista");
    for (const item of SAMPLE_ITEMS) {
      expect(item.title).toBeTruthy();
      expect(item.shortTitle).toBeTruthy();
      expect(item.description).toBeTruthy();
    }
    expect(new Set(SAMPLE_ITEMS.map((i) => i.title)).size).toBe(5);
    expect(SAMPLE_MODIFIERS.every((m) => /milk/i.test(m))).toBe(true);
  });
});

describe("sample order store", () => {
  beforeEach(resetSampleOrders);

  it("numbers orders 1, 2, 3 by array index + 1 and keeps them", () => {
    expect(recordSampleOrder({ item: "Espresso", modifiers: [], callSid: "CA1" })).toBe(1);
    expect(recordSampleOrder({ item: "Americano", modifiers: ["Oat milk"], callSid: "CA2" })).toBe(2);
    expect(recordSampleOrder({ item: "Espresso", modifiers: [], callSid: "CA3" })).toBe(3);
    const orders = sampleOrders();
    expect(orders).toHaveLength(3);
    expect(orders[1]).toMatchObject({ item: "Americano", modifiers: ["Oat milk"], callSid: "CA2" });
    expect(Number.isNaN(Date.parse(orders[1].placedAt))).toBe(false);
  });
});

describe("validateOrder", () => {
  it("accepts a listed item with no modifiers, one or several listed ones", () => {
    expect(validateOrder({ item: "Irish Lovers", modifiers: [] }, EVENT)).toEqual({ ok: true, item: "Irish Lovers", modifiers: [] });
    expect(validateOrder({ item: "Irish Lovers" }, EVENT)).toMatchObject({ ok: true, modifiers: [] });
    expect(validateOrder({ item: "Irish Lovers", modifiers: ["Extra shot"] }, EVENT)).toMatchObject({ ok: true, modifiers: ["Extra shot"] });
  });

  it("rejects an unknown item and lists what is available", () => {
    const result = validateOrder({ item: "Latte", modifiers: [] }, EVENT);
    expect(result).toMatchObject({ ok: false });
    expect(!result.ok && result.error).toContain("Irish Lovers, Blue Gin Lovers");
  });

  it("is case sensitive: the title must match exactly", () => {
    expect(validateOrder({ item: "irish lovers" }, EVENT).ok).toBe(false);
  });

  it("rejects a missing item", () => {
    expect(validateOrder({}, EVENT)).toEqual({ ok: false, error: "item is required" });
  });

  it("rejects an unknown modifier and lists the options", () => {
    const result = validateOrder({ item: "Irish Lovers", modifiers: ["Extra shot", "Whipped cream"] }, EVENT);
    expect(!result.ok && result.error).toContain("Whipped cream");
    expect(!result.ok && result.error).toContain("Extra shot, No ice");
  });

  it("rejects a combined or renamed modifier", () => {
    expect(validateOrder({ item: "Irish Lovers", modifiers: ["Extra shot and no ice"] }, EVENT).ok).toBe(false);
    expect(validateOrder({ item: "Irish Lovers", modifiers: ["extra shot"] }, EVENT).ok).toBe(false);
  });

  it("rejects any modifier when the event has none", () => {
    const result = validateOrder({ item: "Irish Lovers", modifiers: ["Extra shot"] }, NO_MODIFIERS);
    expect(!result.ok && result.error).toContain("no modifiers");
  });

  it("rejects modifiers that are not a list of text", () => {
    expect(validateOrder({ item: "Irish Lovers", modifiers: "Extra shot" }, EVENT).ok).toBe(false);
    expect(validateOrder({ item: "Irish Lovers", modifiers: [1] }, EVENT).ok).toBe(false);
  });
});

describe("placeOrder", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const saved = { base: process.env.MIXOLOGIST_BASE_URL, auth: process.env.MIXOLOGIST_AUTH };

  beforeEach(() => {
    resetSampleOrders();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    process.env.MIXOLOGIST_BASE_URL = "https://mix.example.com";
    process.env.MIXOLOGIST_AUTH = "booth:s3cret";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const [key, value] of [["MIXOLOGIST_BASE_URL", saved.base], ["MIXOLOGIST_AUTH", saved.auth]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  describe("sample mode", () => {
    it("returns 1, then 2, and never calls the network", async () => {
      expect(await placeOrder(SAMPLE, { item: "Espresso", modifiers: [] }, "CA1")).toMatchObject({ ok: true, orderNumber: 1 });
      expect(await placeOrder(SAMPLE, { item: "Flat White", modifiers: ["Oat milk"] }, "CA2")).toMatchObject({ ok: true, orderNumber: 2 });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(sampleOrders().map((o) => o.item)).toEqual(["Espresso", "Flat White"]);
      expect(sampleOrders()[1]).toMatchObject({ modifiers: ["Oat milk"], callSid: "CA2" });
    });

    it("works without Mixologist configured", async () => {
      delete process.env.MIXOLOGIST_BASE_URL;
      delete process.env.MIXOLOGIST_AUTH;
      expect(await placeOrder(SAMPLE, { item: "Espresso", modifiers: [] }, "CA1")).toMatchObject({ ok: true, orderNumber: 1 });
    });

    it("rejects an unknown item or milk option, with no network call and no order", async () => {
      const unknownItem = await placeOrder(SAMPLE, { item: "Irish Lovers", modifiers: [] }, "CA1");
      expect(unknownItem).toMatchObject({ ok: false, status: 400 });
      const unknownMilk = await placeOrder(SAMPLE, { item: "Espresso", modifiers: ["Soy milk"] }, "CA1");
      expect(unknownMilk).toMatchObject({ ok: false, status: 400 });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(sampleOrders()).toHaveLength(0);
    });
  });

  describe("with an event", () => {
    it("rejects an unknown item or modifier before contacting Mixologist", async () => {
      expect(await placeOrder(EVENT, { item: "Latte", modifiers: [] }, "CA1")).toMatchObject({ ok: false, status: 400 });
      expect(await placeOrder(EVENT, { item: "Irish Lovers", modifiers: ["Sprinkles"] }, "CA1")).toMatchObject({ ok: false, status: 400 });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("posts the snapshot slug and the item title to Mixologist and returns its order number", async () => {
      fetchMock.mockResolvedValue(new Response(JSON.stringify({ key: 42 }), { status: 201 }));
      const result = await placeOrder(EVENT, { item: "Irish Lovers", modifiers: ["Extra shot"] }, "CA1");
      expect(result).toMatchObject({ ok: true, orderNumber: 42 });
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("https://mix.example.com/api/order");
      const sent = JSON.parse(init.body);
      expect(init.headers.Authorization).toBe(mixologistAuthHeader("booth:s3cret")); // the same helper as the read calls
      expect(sent.event).toBe("signal-berlin");
      expect(sent.order).toMatchObject({ item: "Irish Lovers", modifiers: ["Extra shot"] });
      expect(sampleOrders()).toHaveLength(0);
    });

    it("fails the order, so the agent can apologise, when Mixologist errors or is unreachable", async () => {
      fetchMock.mockResolvedValue(new Response("nope", { status: 500 }));
      expect(await placeOrder(EVENT, { item: "Irish Lovers", modifiers: [] }, "CA1")).toMatchObject({ ok: false, status: 502 });
      fetchMock.mockRejectedValue(new TypeError("fetch failed"));
      expect(await placeOrder(EVENT, { item: "Irish Lovers", modifiers: [] }, "CA1")).toMatchObject({ ok: false, status: 502 });
    });

    it("fails the order when Mixologist answers 2xx without an order number", async () => {
      fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
      expect(await placeOrder(EVENT, { item: "Irish Lovers", modifiers: [] }, "CA1")).toMatchObject({ ok: false, status: 502 });
      fetchMock.mockResolvedValue(new Response("<html>proxy</html>", { status: 200 }));
      expect(await placeOrder(EVENT, { item: "Irish Lovers", modifiers: [] }, "CA1")).toMatchObject({ ok: false, status: 502 });
    });

    it("gives the request a timeout and trims the credentials like the read calls", async () => {
      process.env.MIXOLOGIST_BASE_URL = " https://mix.example.com/\n";
      process.env.MIXOLOGIST_AUTH = "booth:s3cret\n";
      fetchMock.mockResolvedValue(new Response(JSON.stringify({ key: 7 }), { status: 201 }));
      expect(await placeOrder(EVENT, { item: "Irish Lovers", modifiers: [] }, "CA1")).toMatchObject({ ok: true, orderNumber: 7 });
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("https://mix.example.com/api/order");
      expect(init.headers.Authorization).toBe(mixologistAuthHeader("booth:s3cret"));
      expect(init.signal).toBeInstanceOf(AbortSignal);
    });

    it("does not fall back to sample mode when Mixologist is not configured", async () => {
      delete process.env.MIXOLOGIST_BASE_URL;
      const result = await placeOrder(EVENT, { item: "Irish Lovers", modifiers: [] }, "CA1");
      expect(result).toMatchObject({ ok: false, status: 503 });
      expect(sampleOrders()).toHaveLength(0);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
