import { asInvalidInput } from "#test/fixture.js";
import { describe, expect, it } from "vitest";
import { createNominatim, formatAddress } from "#core/geocode/index.js";

const provider = createNominatim();

describe("nominatim provider URLs", () => {
  it("builds a search URL with default params", () => {
    const url = provider.search("Paris", "en");
    expect(url).toContain("nominatim.openstreetmap.org/search");
    expect(url).toContain("format=jsonv2");
    expect(url).toContain("q=Paris");
    expect(url).toContain("accept-language=en");
  });

  it("carries the reverse coordinates and drops absent params", () => {
    const url = provider.reverse(120, 30, "en");
    expect(url).toContain("lat=30");
    expect(url).toContain("lon=120");
    expect(url).toContain("zoom=");
    expect(url).not.toContain("undefined");
    expect(url).not.toContain("null");
  });

  it("uses accept-language from code param", () => {
    expect(provider.search("test", "zh")).toContain("accept-language=zh");
  });

  it("takes the caller's language over the default", () => {
    expect(provider.search("test", "fr")).toContain("accept-language=fr");
  });

  it("defaults to the Nominatim host", () => {
    // The empty-endpoint path is internal (the URL builder's default base);
    // the public face is the default provider, which must still name the host.
    const url = createNominatim().search("Paris", "en");
    expect(url).toContain("nominatim.openstreetmap.org");
    expect(url).toContain("q=Paris");
    expect(url).toContain("format=jsonv2");
  });
});

describe("formatAddress", () => {
  it("returns empty string for empty input", () => {
    expect(formatAddress("")).toBe("");
    // negative: null/undefined are outside the declared input type; the
    // empty-input guard must still answer "" rather than throw.
    expect(
      formatAddress(asInvalidInput<Parameters<typeof formatAddress>[0]>(null)),
    ).toBe("");
    expect(
      formatAddress(asInvalidInput<Parameters<typeof formatAddress>[0]>(undefined)),
    ).toBe("");
  });

  it("filters postal codes and numeric tokens", () => {
    const input = "Rue de Rivoli, 75001, Paris, France";
    const result = formatAddress(input, undefined, "en");
    expect(result).not.toContain("75001");
    expect(result).toContain("Rue de Rivoli");
    expect(result).toContain("Paris");
    expect(result).toContain("France");
  });

  it("reverses order for Chinese locale", () => {
    const input = "Rue de Rivoli, 75001, Paris, France";
    const result = formatAddress(input, undefined, "zh");
    expect(result).toBe("France,Paris,Rue de Rivoli");
  });

  it("reverses order for domestic map", () => {
    const map = {
      options: { crs: { code: "EPSG:3857" } },
      _layers: { 1: { _url: "https://autonavi.com/tile" } },
    };
    const input = "Some Street, District, Beijing, China";
    const result = formatAddress(input, map, "en");
    expect(result).toBe("China,Beijing,District,Some Street");
  });

  it("keeps original order for foreign maps", () => {
    const map = {
      options: { crs: { code: "EPSG:3857" } },
      _layers: { 1: { _url: "https://tile.openstreetmap.org" } },
    };
    const input = "Broadway, New York, NY, United States";
    const result = formatAddress(input, map, "en");
    expect(result).toBe("Broadway,New York,NY,United States");
  });

  it("returns empty when all parts are filtered", () => {
    expect(formatAddress("12345", undefined, "en")).toBe("");
  });

  it("filters ZIP+4 patterns", () => {
    const input = "Main St, 12345-6789, US";
    const result = formatAddress(input, undefined, "en");
    expect(result).not.toContain("12345-6789");
    expect(result).toContain("Main St");
    expect(result).toContain("US");
  });

  it("filters mixed alphanumeric postal codes like EC1A 1BB", () => {
    const input = "Baker Street, EC1A 1BB, London, UK";
    const result = formatAddress(input, undefined, "en");
    expect(result).not.toContain("EC1A 1BB");
    expect(result).toContain("Baker Street");
    expect(result).toContain("London");
    expect(result).toContain("UK");
  });

  it("filters empty tokens between commas", () => {
    const result = formatAddress("Paris,, France", undefined, "en");
    expect(result).toBe("Paris,France");
  });
});

describe("Nominatim provider — URL building", () => {
  it("builds a suggest URL with query, limit, bias and accept-language", () => {
    const url = provider.suggest("test query", 5, [119.3, 26.08], "zh");
    expect(url).toContain("nominatim.openstreetmap.org/search");
    expect(url).toContain("format=jsonv2");
    expect(url).toContain("q=test+query");
    expect(url).toContain("limit=5");
    expect(url).toContain("lon=119.3");
    expect(url).toContain("lat=26.08");
    expect(url).toContain("accept-language=zh");
  });

  it("omits the bias params when center is null", () => {
    const url = provider.suggest("Paris", 5, null, "en");
    expect(url).not.toContain("lon=");
    expect(url).not.toContain("lat=");
  });

  it("builds a search URL with limit 1", () => {
    const url = provider.search("Paris", "en");
    expect(url).toContain("q=Paris");
    expect(url).toContain("limit=1");
  });

  it("builds a reverse URL with zoom", () => {
    const url = provider.reverse(119.3, 26.08, "en");
    expect(url).toContain("nominatim.openstreetmap.org/reverse");
    expect(url).toContain("lon=119.3");
    expect(url).toContain("lat=26.08");
    expect(url).toContain("zoom=18");
  });

  it("respects a custom baseUrl", () => {
    const custom = createNominatim("https://nominatim.example.com");
    expect(custom.search("Paris", "en")).toContain("nominatim.example.com/search");
  });

  it("accept-language falls back to en when code is empty", () => {
    expect(provider.search("Paris", "")).toContain("accept-language=en");
    expect(provider.reverse(119.3, 26.08, "")).toContain("accept-language=en");
    expect(provider.suggest("Paris", 5, [1, 2], "")).toContain("accept-language=en");
  });
});

describe("Nominatim provider — normalizers", () => {
  it("maps raw lon → lng and drops invalid entries", () => {
    const raw = [
      { lon: "120.0", lat: "30.0", name: "A", display_name: "A, Place" },
      { lng: "121.0", lat: "31.0", display_name: "B" },
      { lat: "32.0" }, // missing lon/lng → dropped
    ];
    const items = provider.normalizeSuggest(raw);
    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({
      lng: "120.0",
      lat: "30.0",
      name: "A",
      displayName: "A, Place",
    });
    expect(items[1].lng).toBe("121.0");
  });

  it("normalizeSearch returns the first valid item or null", () => {
    expect(
      provider.normalizeSearch([{ lon: "1", lat: "2", display_name: "X" }]),
    ).toEqual({ lng: "1", lat: "2", name: undefined, displayName: "X" });
    expect(provider.normalizeSearch([])).toBeNull();
    expect(provider.normalizeSearch("not-an-array")).toBeNull();
  });

  it("normalizeReverse extracts display_name (empty when absent)", () => {
    expect(provider.normalizeReverse({ display_name: "Fuzhou,China" })).toBe(
      "Fuzhou,China",
    );
    expect(provider.normalizeReverse({})).toBe("");
  });

  it("normalizeSuggest returns [] for non-array input", () => {
    expect(provider.normalizeSuggest({})).toEqual([]);
    expect(provider.normalizeSuggest(null)).toEqual([]);
  });

  it("normalizes non-string name/displayName to undefined/''", () => {
    const items = provider.normalizeSuggest([
      { lon: "1", lat: "2", name: 123, display_name: 456 },
    ]);
    expect(items[0].name).toBeUndefined();
    expect(items[0].displayName).toBe("");
  });
});

describe("provider base URL normalization", () => {
  it("publishes the same normalized base URL the identity key uses", () => {
    const selfHosted = createNominatim("  https://geo.example.com/  ");

    expect(selfHosted.baseUrl).toBe("https://geo.example.com");
    expect(selfHosted.id).toBe("nominatim@https://geo.example.com");
  });
});
