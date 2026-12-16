import { describe, expect, it } from "vitest";
import { MODE_PRESETS, buildSystemInstructions, submitOrderTool } from "../agentPrompt.ts";
import { MODES } from "../mixologist.ts";
import { SAMPLE_ITEMS, SAMPLE_MODIFIERS } from "../sampleMode.ts";

const ITEMS = [
  { title: "Irish Lovers", shortTitle: "Irish", description: "Espresso, whiskey" },
  { title: "Blue Gin Lovers", shortTitle: "Blue Gin", description: "" },
];

type Tool = { name: string; parameters: { properties: Record<string, any>; required: string[] } };
const tool = (items = ITEMS, modifiers: string[] = [], noun = "cocktail") => submitOrderTool(items, modifiers, noun) as Tool;

describe("MODE_PRESETS", () => {
  it("has a preset per mode, with a spoken noun that is never the raw mode", () => {
    expect(Object.keys(MODE_PRESETS).sort()).toEqual([...MODES].sort());
    expect(MODE_PRESETS.barista).toMatchObject({ venueLabel: "Twilio Cafe", roleLabel: "Barista", icon: "☕", noun: "coffee" });
    expect(MODE_PRESETS.smoothie).toMatchObject({ venueLabel: "Smoothie Bar", roleLabel: "Smoothie Bartender", icon: "🍹", noun: "smoothie" });
    expect(MODE_PRESETS.cocktail).toMatchObject({ venueLabel: "Cocktail Bar", roleLabel: "Mixologist", icon: "🍸", noun: "cocktail" });
  });
});

describe("submit_order tool schema", () => {
  it("restricts item to the menu titles", () => {
    expect(tool().parameters.properties.item).toEqual({ type: "string", enum: ["Irish Lovers", "Blue Gin Lovers"] });
  });

  it("restricts modifiers to the event's list", () => {
    expect(tool(ITEMS, ["Extra shot", "No ice"]).parameters.properties.modifiers).toMatchObject({
      type: "array",
      items: { type: "string", enum: ["Extra shot", "No ice"] },
    });
  });

  it("describes modifiers as always empty, without an (invalid) empty enum, when the event has none", () => {
    const modifiers = tool().parameters.properties.modifiers;
    expect(modifiers.type).toBe("array");
    expect(modifiers.items.enum).toBeUndefined();
    expect(modifiers.description).toMatch(/empty/i);
  });

  it("still requires all three properties, and builds from the sample menu", () => {
    const sample = tool(SAMPLE_ITEMS as never, [...SAMPLE_MODIFIERS], "coffee");
    expect(sample.parameters.required).toEqual(["originalMessage", "item", "modifiers"]);
    expect(sample.parameters.properties.item.enum).toEqual(SAMPLE_ITEMS.map((i) => i.title));
    expect(sample.parameters.properties.modifiers.items.enum).toEqual([...SAMPLE_MODIFIERS]);
  });
});

describe("system prompt", () => {
  const prompt = (over: Partial<Parameters<typeof buildSystemInstructions>[0]> = {}) =>
    buildSystemInstructions({ mode: "cocktail", eventDisplayName: null, items: ITEMS, modifiers: [], ...over });

  it("lists the menu by title, with descriptions", () => {
    expect(prompt()).toContain("Menu: Irish Lovers (Espresso, whiskey), Blue Gin Lovers.");
  });

  it("never speaks the raw mode, only the noun", () => {
    for (const mode of MODES) {
      const text = buildSystemInstructions({ mode, eventDisplayName: null, items: ITEMS, modifiers: [] });
      expect(text).not.toContain("BARISTA");
      expect(text).toContain(`${MODE_PRESETS[mode].noun.toUpperCase()} ORDER`);
    }
    expect(buildSystemInstructions({ mode: "barista", eventDisplayName: null, items: ITEMS, modifiers: [] })).toContain("COFFEE ORDER");
  });

  it("mentions the event display name when there is one", () => {
    expect(prompt({ eventDisplayName: "SIGNAL Berlin" })).toContain("during SIGNAL Berlin");
    expect(prompt()).not.toContain("during");
  });

  it("with modifiers: offers exactly those in one sentence, nothing else, never invents", () => {
    const text = prompt({ modifiers: ["Extra shot", "No ice"] });
    expect(text).toContain("Extra shot, No ice");
    expect(text).toMatch(/one short spoken sentence/);
    expect(text).toMatch(/Accept only those, or none/);
    expect(text).toMatch(/Never invent, rename or merge/);
    expect(text).not.toMatch(/never mention modifications/);
  });

  it("without modifiers: never mentions modifications", () => {
    const text = prompt({ modifiers: [] });
    expect(text).toMatch(/never mention modifications/);
    expect(text).not.toMatch(/available options/);
  });

  it("keeps replies short and plain, and never mentions a demo or sample", () => {
    const text = buildSystemInstructions({ mode: "barista", eventDisplayName: null, items: [...SAMPLE_ITEMS], modifiers: [...SAMPLE_MODIFIERS] });
    expect(text).toContain("1 to 2 sentences maximum");
    expect(text).toContain("Never use markdown");
    expect(text).not.toMatch(/demo|sample/i);
    for (const milk of SAMPLE_MODIFIERS) expect(text).toContain(milk);
  });
});
