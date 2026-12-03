import { describe, expect, it } from "vitest";
import { BUILTIN_PROVIDERS, resolveProvider } from "#core/geocode/index.js";

describe("resolveProvider", () => {
  it("defaults to Nominatim when called with no arguments", () => {
    expect(resolveProvider().id).toBe("nominatim");
  });

  it("resolves built-in ids", () => {
    expect(resolveProvider("photon").id).toBe("photon");
    expect(resolveProvider("pelias").id).toBe("pelias");
  });

  it("throws on an unknown provider id", () => {
    expect(() => resolveProvider("bogus")).toThrow(/unknown geocode provider/);
  });

  it("applies provider_config overrides to a built-in", () => {
    const provider = resolveProvider("photon", {
      base_url: "https://photon.example.com",
      throttle_ms: 1234,
      headers: { "X-Custom": "yes" },
    });
    expect(provider.id).toBe("photon");
    expect(provider.throttleMs).toBe(1234);
    expect(provider.headers["X-User-Agent"]).toBeTruthy(); // built-in preserved
    expect(provider.headers["X-Custom"]).toBe("yes");
    expect(provider.search("Berlin", "en")).toContain("photon.example.com");
  });

  it("ignores an empty provider_config", () => {
    expect(resolveProvider("nominatim", {})).toBe(BUILTIN_PROVIDERS.nominatim);
  });

  it("keeps the built-in baseUrl when provider_config.base_url is empty", () => {
    const provider = resolveProvider("photon", { base_url: "" });
    expect(provider.search("Berlin", "en")).toContain("photon.komoot.io");
  });
});
