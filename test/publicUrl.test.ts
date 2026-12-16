import { describe, expect, it } from "vitest";
import { firstValue, publicOrigin } from "../publicUrl.ts";

describe("firstValue", () => {
  it("takes the first entry of a comma-separated header", () => {
    expect(firstValue("https, http")).toBe("https");
    expect(firstValue(" booth.example.com , proxy.internal")).toBe("booth.example.com");
  });

  it("takes the first entry of a repeated header", () => {
    expect(firstValue(["a.example.com", "b.example.com"])).toBe("a.example.com");
  });

  it("is empty when the header is missing", () => {
    expect(firstValue(undefined)).toBe("");
    expect(firstValue([])).toBe("");
  });
});

describe("publicOrigin", () => {
  it("uses Host and https when no proxy headers are set", () => {
    expect(publicOrigin({ host: "booth.example.com" })).toEqual({ proto: "https", host: "booth.example.com" });
  });

  it("prefers X-Forwarded-Host over Host, as the signature check needs", () => {
    expect(publicOrigin({ host: "10.0.0.5:8000", "x-forwarded-host": "booth.example.com" }))
      .toEqual({ proto: "https", host: "booth.example.com" });
  });

  it("uses the first value of a comma-joined X-Forwarded-Proto", () => {
    expect(publicOrigin({ host: "booth.example.com", "x-forwarded-proto": "https, http" }).proto).toBe("https");
    expect(publicOrigin({ host: "localhost:8000", "x-forwarded-proto": "http" }).proto).toBe("http");
  });
});
