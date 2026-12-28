import { asInvalidInput } from "../../fixture.js";
import { describe, expect, it } from "vitest";
import {
  featuresToItems,
  interpolate,
  joinUrl,
  normalizeBaseUrl,
  providerIdentity,
  toItems,
  withParams,
} from "#core/geocode/index.js";

describe("interpolate", () => {
  it("substitutes known placeholders and URL-encodes values", () => {
    expect(interpolate("/search?q={q}&limit={limit}", { q: "a b", limit: 5 })).toBe(
      "/search?q=a%20b&limit=5",
    );
  });

  it("leaves unknown placeholders and empty values untouched", () => {
    expect(interpolate("/x?q={q}&lon={lon}", { q: "", lon: "" })).toBe(
      "/x?q={q}&lon={lon}",
    );
  });

  it("does not treat an inherited member as a template variable", () => {
    expect(interpolate("/x?q={constructor}", {})).toBe("/x?q={constructor}");
  });
});

describe("joinUrl", () => {
  it("joins baseUrl and a relative path", () => {
    expect(joinUrl("https://api.example.com/", "/v1/search")).toBe(
      "https://api.example.com/v1/search",
    );
  });

  it("keeps absolute URLs untouched", () => {
    expect(joinUrl("https://a.example.com", "https://b.example.com/x")).toBe(
      "https://b.example.com/x",
    );
  });

  it("keeps a base URL's path prefix when joining a relative endpoint", () => {
    // Regression: resolving the endpoint against the page URL first would drop
    // the base path (`/v1` treated as a file name by the URL parser).
    expect(joinUrl("https://api.example.com/v1", "/search")).toBe(
      "https://api.example.com/v1/search",
    );
    expect(joinUrl("https://api.example.com/v1", "search")).toBe(
      "https://api.example.com/v1/search",
    );
  });

  it("resolves a relative URL against the page URL when no base is given", () => {
    expect(joinUrl(undefined, "/v1/search")).toBe(
      new URL("/v1/search", window.location.href).toString(),
    );
  });

  it("keeps an absolute URL when no base is given", () => {
    expect(joinUrl(undefined, "https://b.example.com/x")).toBe(
      "https://b.example.com/x",
    );
  });

  it("returns an empty URL for an empty path", () => {
    expect(joinUrl("https://api.example.com", "")).toBe("");
  });

  it("returns an empty URL for an unusable base instead of resolving to the page", () => {
    expect(joinUrl("not a url", "/v1/search")).toBe("");
  });

  it("returns an empty URL for an unparsable URL instead of throwing", () => {
    expect(joinUrl(undefined, "http://[")).toBe("");
  });
});

describe("withParams", () => {
  it("appends params and skips nullish values", () => {
    const url = withParams("https://api.example.com/search?q=x", {
      size: "5",
      // negative: null is outside the declared param value type; the
      // nullish-skip branch must drop it instead of serializing "null".
      skip: asInvalidInput<string | number>(null),
    });
    expect(url).toContain("q=x");
    expect(url).toContain("size=5");
    expect(url).not.toContain("skip");
  });

  it("returns an empty URL unchanged", () => {
    expect(withParams("", { a: "1" })).toBe("");
  });

  it("resolves a relative URL against the page URL before appending params", () => {
    expect(withParams("/s?q=x", { format: "json" })).toBe(
      new URL("/s?q=x&format=json", window.location.href).toString(),
    );
  });

  it("resolves a relative URL even when there are no params", () => {
    expect(withParams("/s?q=x")).toBe(
      new URL("/s?q=x", window.location.href).toString(),
    );
  });

  it("returns an empty URL instead of throwing for an unparsable URL", () => {
    expect(withParams("http://[", { a: "1" })).toBe("");
  });
});

describe("toItems", () => {
  it("keeps only SuggestItem-shaped elements", () => {
    expect(
      toItems([
        { lng: "1", lat: "2", displayName: "ok" },
        { lng: "3" }, // missing lat/displayName → dropped
        null,
      ]),
    ).toEqual([{ lng: "1", lat: "2", displayName: "ok" }]);
  });

  it("returns [] for non-arrays", () => {
    expect(toItems({ lng: "1", lat: "2", displayName: "x" })).toEqual([]);
  });

  it("drops entries with non-numeric coordinate strings", () => {
    expect(
      toItems([
        { lng: "abc", lat: "2", displayName: "bad" },
        { lng: "1", lat: "2", displayName: "ok" },
      ]),
    ).toEqual([{ lng: "1", lat: "2", displayName: "ok" }]);
  });
});

describe("featuresToItems", () => {
  it("maps a FeatureCollection and skips malformed features", () => {
    const items = featuresToItems(
      {
        features: [
          { geometry: { coordinates: [1, 2] }, properties: { name: "A" } },
          { properties: { name: "no-geometry" } },
        ],
      },
      p => String(p.name ?? ""),
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toEqual({ lng: "1", lat: "2", name: "A", displayName: "A" });
  });

  it("handles features without properties", () => {
    const items = featuresToItems(
      { features: [{ geometry: { coordinates: [1, 2] } }] },
      p => String(p.name ?? ""),
    );
    expect(items).toEqual([{ lng: "1", lat: "2", name: undefined, displayName: "" }]);
  });
});

describe("normalizeBaseUrl", () => {
  it("trims surrounding whitespace and trailing slashes", () => {
    expect(normalizeBaseUrl("  https://geo.example.com///  ")).toBe(
      "https://geo.example.com",
    );
  });

  it("keeps the path case, because a self-hosted base URL path is case-sensitive", () => {
    expect(normalizeBaseUrl("https://Geo.Example/API/")).toBe(
      "https://Geo.Example/API",
    );
  });

  it("maps a whitespace-only / slash-only base URL to the empty string", () => {
    expect(normalizeBaseUrl("   ///  ")).toBe("");
  });
});

describe("providerIdentity", () => {
  it("folds two spellings of one endpoint into the same key", () => {
    expect(providerIdentity("nominatim", "https://geo.example.com/")).toBe(
      providerIdentity("nominatim", "  https://geo.example.com  "),
    );
  });

  it("is total for an empty or slash-only base URL", () => {
    expect(providerIdentity("custom", "")).toBe("custom@");
    expect(providerIdentity("custom", " /// ")).toBe("custom@");
  });

  it("keeps kinds apart on one base URL and one kind apart across base URLs", () => {
    expect(providerIdentity("photon", "https://x.example.com")).not.toBe(
      providerIdentity("pelias", "https://x.example.com"),
    );
    expect(providerIdentity("nominatim", "https://x.example.com")).not.toBe(
      providerIdentity("nominatim", "https://y.example.com"),
    );
  });
});
