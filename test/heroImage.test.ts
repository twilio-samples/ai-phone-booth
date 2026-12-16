import { describe, expect, it } from "vitest";
import { heroImageForMode } from "../heroImage.ts";

describe("heroImageForMode", () => {
  it("returns the barista photo for barista", () => {
    expect(heroImageForMode("barista")).toBe("barista.png");
  });

  it("returns the smoothie photo for smoothie", () => {
    expect(heroImageForMode("smoothie")).toBe("smoothie.png");
  });

  it("returns the barkeeper photo for cocktail", () => {
    expect(heroImageForMode("cocktail")).toBe("barkeeper.png");
  });

  it("falls back to the barista photo for an unrecognized mode", () => {
    expect(heroImageForMode("tea")).toBe("barista.png");
  });
});
