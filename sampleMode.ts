// Sample mode: what a booth runs when no Mixologist event is stored (fresh
// deploy, nothing selected in /admin, Mixologist not configured or without
// events). It behaves as a barista booth with this fixed menu, and orders are
// kept in memory (see sampleOrders.ts) instead of being sent anywhere.
//
// Pure data, so tests and the offline demo can import it.

import type { MenuItem, Mode } from "./mixologist.ts";

export const SAMPLE_MODE: Mode = "barista";

export const SAMPLE_ITEMS: readonly MenuItem[] = [
  { title: "Espresso", shortTitle: "Espresso", description: "A short, strong shot of coffee" },
  { title: "Cappuccino", shortTitle: "Cappuccino", description: "Espresso with steamed milk and a thick layer of foam" },
  { title: "Flat White", shortTitle: "Flat White", description: "Espresso with silky, thinly textured milk" },
  { title: "Americano", shortTitle: "Americano", description: "Espresso topped up with hot water" },
  { title: "Iced Latte", shortTitle: "Iced Latte", description: "Espresso and cold milk over ice" },
];

// The milk options, offered as the event modifiers.
export const SAMPLE_MODIFIERS: readonly string[] = ["Whole milk", "Oat milk", "Almond milk"];

export const SAMPLE_BOOTH = {
  mode: SAMPLE_MODE,
  items: SAMPLE_ITEMS,
  modifiers: SAMPLE_MODIFIERS,
} as const;
