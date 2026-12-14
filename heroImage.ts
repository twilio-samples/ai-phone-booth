import type { Mode } from "./mixologist.ts";

export function heroImageForMode(mode: Mode | string): string {
  if (mode === "smoothie") return "smoothie.png";
  if (mode === "cocktail") return "barkeeper.png";
  return "barista.png";
}
