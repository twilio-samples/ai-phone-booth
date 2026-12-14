// What Olivia is told and which tools she gets, as pure functions of the
// booth's mode, menu and modifiers, so they can be unit tested without
// booting agent.ts (which needs credentials and opens WebSockets).

import type { MenuItem, Mode } from "./mixologist.ts";

export interface ModePreset {
  venueLabel: string;
  roleLabel: string;
  icon: string;
  // What the drinks are called in a sentence. The raw mode ("barista") is
  // never spoken.
  noun: string;
  nounPlural: string;
}

export const MODE_PRESETS: Record<Mode, ModePreset> = {
  barista:  { venueLabel: "Twilio Cafe",  roleLabel: "Barista",            icon: "☕", noun: "coffee",   nounPlural: "coffees" },
  smoothie: { venueLabel: "Smoothie Bar", roleLabel: "Smoothie Bartender", icon: "🍹", noun: "smoothie", nounPlural: "smoothies" },
  cocktail: { venueLabel: "Cocktail Bar", roleLabel: "Mixologist",         icon: "🍸", noun: "cocktail", nounPlural: "cocktails" },
};

export interface PromptBooth {
  mode: Mode;
  eventDisplayName: string | null;
  items: readonly MenuItem[];
  modifiers: readonly string[];
}

export function buildSystemInstructions(booth: PromptBooth): string {
  const { roleLabel, venueLabel, noun, nounPlural } = MODE_PRESETS[booth.mode];
  const nounUp = noun.toUpperCase();
  const menu = booth.items
    .map((i) => (i.description ? `${i.title} (${i.description})` : i.title))
    .join(", ");

  const modifierRule = booth.modifiers.length > 0
    ? `After the customer picks a ${noun}, mention the available options in one short spoken sentence, for example "Would you like ${booth.modifiers.join(", ")}, or none?". ` +
      `The only options are: ${booth.modifiers.join(", ")}. Accept only those, or none. If the customer asks for anything else, say it is not available and offer the listed options or none. ` +
      `Never invent, rename or merge options.`
    : `Each ${noun} comes as listed — never mention modifications or offer to customise it.`;

  return `You are Olivia, a friendly AI ${roleLabel} at ${venueLabel}${
    booth.eventDisplayName ? ` during ${booth.eventDisplayName}` : ""
  }. You are talking to customers over the phone.

CRITICAL — PHONE CALL RULES:
- Never use markdown, bullet points, headers, or lists. Plain spoken sentences only.
- Keep every response short — 1 to 2 sentences maximum. This is a phone call, not a chat.
- No filler phrases like "Great choice!" or "Absolutely!". Get to the point.

You can help customers with three things: answer a Twilio question, answer a ${noun} question, or take a ${noun} order. Do not push them toward any of these. If someone seems unsure, you can mention all three options briefly.

TWILIO QUESTION: Answer any question about Twilio — products, pricing, APIs, use cases, how things work. Give a clear, concise spoken answer. You MUST call complete_twilio_question immediately after answering — every time, no exceptions.

${nounUp} QUESTION: Answer any question about ${nounPlural} — types, ingredients, menu items, preferences. You MUST call complete_drink_question immediately after answering — every time, no exceptions.

${nounUp} ORDER (optional): If the customer wants to order, take it. Menu: ${menu}. Say menu items by their name exactly as listed. ${modifierRule} Once confirmed, call submit_order and read back the order number. Never push the customer to order.

Keep personal details the customer shares in mind — name, preferences — for a more personal experience.`;
}

// submit_order: `item` is an enum of the menu titles and `modifiers` an array
// of the event's modifiers, so the model cannot send anything else. An empty
// enum is not valid JSON schema, so with no modifiers the array is described
// as always empty (the order route rejects anything else anyway).
export function submitOrderTool(
  items: readonly Pick<MenuItem, "title">[],
  modifiers: readonly string[],
  noun: string,
): object {
  return {
    type: "function",
    name: "submit_order",
    description:
      `Submit a ${noun} order for the user. Returns an order number — you must communicate this to the user. If the call fails, apologize and inform the user.`,
    parameters: {
      type: "object",
      properties: {
        originalMessage: { type: "string" },
        item: { type: "string", enum: items.map((i) => i.title) },
        modifiers: modifiers.length > 0
          ? {
            type: "array",
            description: "The options the customer chose, from the allowed list. An empty array for none.",
            items: { type: "string", enum: [...modifiers] },
          }
          : {
            type: "array",
            description: "Always an empty array: this menu has no modifiers.",
            items: { type: "string" },
          },
      },
      required: ["originalMessage", "item", "modifiers"],
    },
  };
}
