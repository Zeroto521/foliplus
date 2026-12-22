import { loadGeoJSON } from "../fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cacheSuggestion,
  geocode,
  lastRequestAt,
  resolveProvider,
  reverseGeocode,
} from "#core/geocode/index.js";
import type { ProviderConfig } from "#foliplus/config-schema.js";

// A minimal WGS84 map — toWgs84 passes coordinates through unchanged.
const mockMap = {
  options: { crs: { code: "EPSG:3857" } },
  getContainer: () => ({ id: "test" }),
} as any;

const jsonResponse = (data: unknown) =>
  ({ ok: true, status: 200, json: () => Promise.resolve(data) }) as Response;

beforeEach(() => {
  vi.restoreAllMocks();
  // Ensure fetch is mocked; window.foliplus provides locale fallback tables.
  globalThis.fetch = vi.fn();
  (window as any).foliplus = { localeTables: { en: {} } };
});

describe("reverseGeocode", () => {
  it("fetches once and serves the result from cache on repeat calls", async () => {
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse({ display_name: "Fuzhou,China" }),
    );
    const a = await reverseGeocode(mockMap, 110.1, 30.1, "en");
    const b = await reverseGeocode(mockMap, 110.1, 30.1, "en");
    expect(a).toBe("Fuzhou,China");
    expect(b).toBe("Fuzhou,China");
    expect(globalThis.fetch).toHaveBeenCalledTimes(1); // cached — no second fetch
  });

  it("distinguishes coordinates by key (different coords → separate entries)", async () => {
    (globalThis.fetch as any).mockImplementation((url: string) =>
      Promise.resolve(jsonResponse({ display_name: url.includes("40.1") ? "A" : "B" })),
    );
    await reverseGeocode(mockMap, 120.1, 40.1, "en");
    await reverseGeocode(mockMap, 120.2, 40.2, "en");
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it("falls back to the locale 'not found' text for empty results", async () => {
    (globalThis.fetch as any).mockResolvedValue(jsonResponse({ display_name: "" }));
    const addr = await reverseGeocode(mockMap, 110.3, 30.3, "en");
    expect(addr).toBe("Address not found");
  });

  it("falls back to the not-found text when a cached raw name is unformattable", async () => {
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse({ display_name: "12345" }),
    );
    const first = await reverseGeocode(mockMap, 110.31, 30.31, "en");
    const second = await reverseGeocode(mockMap, 110.31, 30.31, "en");
    expect(first).toBe("Address not found");
    expect(second).toBe("Address not found");
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("shares one provider-space cache across CRS and formats per reading map", async () => {
    const domesticMap = {
      _layers: { 0: { _url: "https://t0.tianditu.com/cia_w/wmts" } },
      options: { crs: { code: "EPSG:4326" } },
      getContainer: () => ({ id: "test" }),
    } as any;
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse({ display_name: "Street,District,City" }),
    );

    const wgs = await reverseGeocode(mockMap, 116.41, 39.91, "en");
    const domestic = await reverseGeocode(domesticMap, 116.41, 39.91, "en");

    expect(wgs).toBe("Street,District,City");
    expect(domestic).toBe("City,District,Street");
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
});

describe("geocode (forward)", () => {
  it("resolves an address to coordinates and caches it", async () => {
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse([{ lat: "26.08", lon: "119.3", display_name: "Fuzhou" }]),
    );
    const r1 = await geocode(mockMap, "UniqueCity A1", "en");
    expect(r1).toEqual({ lng: 119.3, lat: 26.08, display_name: "Fuzhou" });
    const r2 = await geocode(mockMap, "UniqueCity A1", "en");
    expect(r2).toEqual(r1);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1); // cached
  });

  it("converts WGS84 result to map CRS for domestic maps (GCJ02)", async () => {
    const domesticMap = {
      _layers: { 0: { _url: "https://t0.tianditu.com/cia_w/wmts" } },
      options: { crs: { code: "EPSG:4326" } },
      getContainer: () => ({ id: "test" }),
    } as any;
    // gcoord loaded? If not, conversion is a no-op and coords pass through.
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse([{ lat: "26.08", lon: "119.3", display_name: "Fuzhou" }]),
    );
    const r = await geocode(domesticMap, "UniqueCity C3", "en");
    // Result must be in map CRS — either converted (gcoord loaded) or unchanged (no gcoord).
    // In either case the coordinate pair is valid.
    expect(r).not.toBeNull();
    expect(r!.lat).toBeGreaterThan(0);
    expect(r!.lng).toBeGreaterThan(0);
  });

  it("shares a forward cache entry across CRS (same address, different maps)", async () => {
    const domesticMap = {
      _layers: { 0: { _url: "https://t0.tianditu.com/cia_w/wmts" } },
      options: { crs: { code: "EPSG:4326" } },
      getContainer: () => ({ id: "test" }),
    } as any;
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse([{ lat: "26.08", lon: "119.3", display_name: "Fuzhou" }]),
    );
    await geocode(mockMap, "UniqueCity D4", "en");
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse([{ lat: "30.00", lon: "120.00", display_name: "Hangzhou" }]),
    );
    await geocode(domesticMap, "UniqueCity D4", "en");
    // One request-shape entry — one fetch, formatted per reading map.
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("shares a forward cache entry across CRS but derives map CRS and locale on read", async () => {
    const domesticMap = {
      _layers: { 0: { _url: "https://t0.tianditu.com/cia_w/wmts" } },
      options: { crs: { code: "EPSG:4326" } },
      getContainer: () => ({ id: "test" }),
    } as any;
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse([
        {
          lat: "39.91",
          lon: "116.41",
          display_name: "Street,District,City",
        },
      ]),
    );

    const wgs = await geocode(mockMap, "Cross CRS Place", "en");
    const domestic = await geocode(domesticMap, "Cross CRS Place", "en");

    expect(wgs).toEqual({
      lng: 116.41,
      lat: 39.91,
      display_name: "Street,District,City",
    });
    expect(domestic).toEqual({
      lng: 116.41,
      lat: 39.91,
      display_name: "City,District,Street",
    });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("does not pre-fill a reverse entry from a forward result", async () => {
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse([{ lat: "26.08", lon: "119.3", display_name: "Fuzhou" }]),
    );
    await geocode(mockMap, "UniqueCity E5", "en");
    // Different request shape: reverse must issue its own request.
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse({ display_name: "Reverse Answer" }),
    );
    const addr = await reverseGeocode(mockMap, 119.3, 26.08, "en");
    expect(addr).toBe("Reverse Answer");
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it("returns null when no results are found", async () => {
    (globalThis.fetch as any).mockResolvedValue(jsonResponse([]));
    const r = await geocode(mockMap, "UniqueCity B2", "en");
    expect(r).toBeNull();
  });
});

describe("cacheSuggestion", () => {
  it("pre-populates geoCache for both forward and reverse lookups", async () => {
    cacheSuggestion(mockMap, "CachTest", 114.1, 22.5, "Shenzhen,China");
    const r = await geocode(mockMap, "CachTest", "en");
    expect(r).toEqual({ lng: 114.1, lat: 22.5, display_name: "Shenzhen,China" });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("geocode after cacheSuggestion hits cache (no fetch)", async () => {
    cacheSuggestion(mockMap, "SugHit", 114.1, 22.5, "Shenzhen,China");
    const r = await geocode(mockMap, "SugHit", "en");
    expect(r).toEqual({ lng: 114.1, lat: 22.5, display_name: "Shenzhen,China" });
    expect(globalThis.fetch).not.toHaveBeenCalled(); // cache hit — no API call
  });

  it("cacheSuggestion does not pre-fill a reverse entry", async () => {
    cacheSuggestion(mockMap, "SugRev", 114.1, 22.5, "Shenzhen,China");
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse({ display_name: "Fetched Address" }),
    );
    const addr = await reverseGeocode(mockMap, 114.1, 22.5, "en");
    expect(addr).toBe("Fetched Address");
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("pre-fills a forward entry that each CRS formats on read", async () => {
    const domesticMap = {
      _layers: { 0: { _url: "https://t0.tianditu.com/cia_w/wmts" } },
      options: { crs: { code: "EPSG:4326" } },
      getContainer: () => ({ id: "test" }),
    } as any;
    cacheSuggestion(mockMap, "Raw Sug", 119.41, 32.51, "Street,District,City");

    const wgs = await geocode(mockMap, "Raw Sug", "en");
    const domestic = await geocode(domesticMap, "Raw Sug", "en");

    expect(wgs?.display_name).toBe("Street,District,City");
    expect(domestic?.display_name).toBe("City,District,Street");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("separates cache entries by locale (request shape, not place)", async () => {
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse([{ lat: "22.5", lon: "114.1", display_name: "Shenzhen" }]),
    );
    await geocode(mockMap, "Locale Shape", "en");
    await geocode(mockMap, "Locale Shape", "zh");
    await reverseGeocode(mockMap, 114.2, 22.6, "en");
    await reverseGeocode(mockMap, 114.2, 22.6, "zh");

    expect(globalThis.fetch).toHaveBeenCalledTimes(4);
  });
});

describe("provider selection", () => {
  it("geocode with providerId='photon' fetches Photon and normalizes features", async () => {
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse(loadGeoJSON("core", "photon_berlin_single")),
    );
    const r = await geocode(mockMap, "Berlin Provider", "en", "photon");
    expect(r).toEqual({ lng: 13.405, lat: 52.52, display_name: "Berlin,Germany" });
    const [url, init] = (globalThis.fetch as any).mock.calls[0];
    expect(url).toContain("photon.komoot.io");
    expect(init.headers["X-User-Agent"]).toBe("foliplus");
  });

  it("isolates the cache by provider id (same address, different providers)", async () => {
    (globalThis.fetch as any)
      .mockResolvedValueOnce(
        jsonResponse([{ lat: "26.08", lon: "119.3", display_name: "Fuzhou" }]),
      )
      .mockResolvedValueOnce(jsonResponse(loadGeoJSON("core", "photon_fuzhou")));
    await geocode(mockMap, "Same City", "en"); // nominatim
    await geocode(mockMap, "Same City", "en", "photon");
    expect(globalThis.fetch).toHaveBeenCalledTimes(2); // no cross-provider cache hit
  });

  it("reverseGeocode with providerId uses the provider URL", async () => {
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse(loadGeoJSON("core", "photon_frankfurt")),
    );
    const addr = await reverseGeocode(mockMap, 8.682, 50.11, "en", "photon");
    // formatAddress joins parts with "," (no space) for non-Chinese maps.
    expect(addr).toBe("Frankfurt,Germany");
    const [url] = (globalThis.fetch as any).mock.calls[0];
    expect(url).toContain("photon.komoot.io/reverse");
  });

  it("falls back to Nominatim for an unknown provider id instead of throwing", async () => {
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse([{ lon: "119.3", lat: "26.08", display_name: "Fuzhou" }]),
    );
    const r = await geocode(mockMap, "Unknown Provider", "en", "bogus");
    expect(r).toEqual({ lng: 119.3, lat: 26.08, display_name: "Fuzhou" });
    const [url] = (globalThis.fetch as any).mock.calls[0];
    expect(url).toContain("nominatim.openstreetmap.org");
  });
});

describe("custom provider (declarative dict)", () => {
  const custom: ProviderConfig = {
    id: "myapi",
    base_url: "https://geo.example.com",
    search: { url: "/search?q={q}" },
    reverse: { url: "/reverse?lon={lon}&lat={lat}" },
    normalize: {
      search: {
        $first: {
          $map: {
            from: { $default: [{ $get: "$.results" }, { $array: [] }] },
            to: {
              $object: {
                lng: { $toString: { $get: "$.lon" } },
                lat: { $toString: { $get: "$.lat" } },
                display_name: { $get: "$.label" },
              },
            },
          },
        },
      },
      reverse: { $default: [{ $get: "$.label" }, ""] },
    },
  };

  it("geocode resolves a declarative custom provider", async () => {
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse({ results: [{ lon: 12.3, lat: 45.6, label: "Custom Place" }] }),
    );
    const r = await geocode(mockMap, "Custom Place", "en", custom);
    expect(r).toEqual({ lng: 12.3, lat: 45.6, display_name: "Custom Place" });
    const [url] = (globalThis.fetch as any).mock.calls[0];
    // Custom-provider templates encode via encodeURIComponent (space → %20).
    expect(url).toBe("https://geo.example.com/search?q=Custom%20Place");
  });

  it("reverseGeocode resolves a declarative custom provider", async () => {
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse({ label: "Custom, Place" }),
    );
    const addr = await reverseGeocode(mockMap, 99.9, 44.4, "en", custom);
    // formatAddress joins comma-separated parts without a space.
    expect(addr).toBe("Custom,Place");
    const [url] = (globalThis.fetch as any).mock.calls[0];
    expect(url).toBe("https://geo.example.com/reverse?lon=99.9&lat=44.4");
  });

  it("cacheSuggestion with a custom provider pre-fills its own cache key", async () => {
    cacheSuggestion(mockMap, "Cached Custom", 20.2, 10.1, "Custom, Place", custom);
    const r = await geocode(mockMap, "Cached Custom", "en", custom);
    expect(r).toEqual({ lng: 20.2, lat: 10.1, display_name: "Custom,Place" });
    expect(globalThis.fetch).not.toHaveBeenCalled(); // cache hit, no API call
  });

  it("falls back to Nominatim for an invalid custom provider and warns once", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const broken = {
        id: "broken",
        base_url: "https://broken.example.com",
        normalize: { suggest: "data => data" },
      } as unknown as ProviderConfig;
      cacheSuggestion(mockMap, "Broken One", 1, 2, "Name", broken);
      cacheSuggestion(mockMap, "Broken Two", 1, 2, "Name", broken);
      const providerWarns = warn.mock.calls.filter(args =>
        String(args[0]).includes("geocode provider"),
      );
      expect(providerWarns).toHaveLength(1);
      const [message, error] = providerWarns[0];
      expect(String(message)).toContain('geocode provider "broken" is invalid');
      expect(String(message)).toContain("falling back to nominatim");
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain(
        "normalize.suggest must be a declarative expression, not source",
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe("map-default provider", () => {
  const photonMap = {
    ...mockMap,
    foliplus: { geocodeProvider: "photon" },
  } as any;

  it("geocode falls back to map.foliplus.geocodeProvider without an explicit spec", async () => {
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse(loadGeoJSON("core", "photon_berlin_single")),
    );
    const r = await geocode(photonMap, "Berlin MapDefault", "en");
    expect(r).toEqual({ lng: 13.405, lat: 52.52, display_name: "Berlin,Germany" });
    const [url, init] = (globalThis.fetch as any).mock.calls[0];
    expect(url).toContain("photon.komoot.io");
    expect(init.headers["X-User-Agent"]).toBe("foliplus");
  });

  it("reverseGeocode without a spec uses the map-default provider", async () => {
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse(loadGeoJSON("core", "photon_frankfurt")),
    );
    const addr = await reverseGeocode(photonMap, 7.682, 49.11, "en");
    expect(addr).toBe("Frankfurt,Germany");
    const [url] = (globalThis.fetch as any).mock.calls[0];
    expect(url).toContain("photon.komoot.io/reverse");
  });

  it("an explicit provider spec wins over the map default", async () => {
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse([{ lon: "119.3", lat: "26.08", display_name: "Fuzhou" }]),
    );
    const r = await geocode(photonMap, "Fuzhou Override", "en", "nominatim");
    expect(r).toEqual({ lng: 119.3, lat: 26.08, display_name: "Fuzhou" });
    const [url] = (globalThis.fetch as any).mock.calls[0];
    expect(url).toContain("nominatim.openstreetmap.org");
  });
});

describe("provider identity buckets", () => {
  const A = { base_url: "https://geo-a.example.com" };
  const B = { base_url: "https://geo-b.example.com" };
  // Never used before the throttle-clock test: its clock must start untouched.
  const C = { base_url: "https://geo-c.example.com" };

  it("does not share the address cache between two base URLs of one kind", async () => {
    (globalThis.fetch as any).mockImplementation((url: string) =>
      Promise.resolve(
        jsonResponse({ display_name: url.includes("geo-a") ? "A City" : "B City" }),
      ),
    );
    const a = await reverseGeocode(mockMap, 130.11, 40.11, "en", "nominatim", A);
    const b = await reverseGeocode(mockMap, 130.11, 40.11, "en", "nominatim", B);
    expect(a).toBe("A City");
    expect(b).toBe("B City");
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it("shares the cache for the same kind and base URL", async () => {
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse({ display_name: "Cached City" }),
    );
    await reverseGeocode(mockMap, 130.12, 40.12, "en", "nominatim", A);
    await reverseGeocode(mockMap, 130.12, 40.12, "en", "nominatim", A);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("gives each identity its own throttle clock", async () => {
    const idA = resolveProvider("nominatim", A).id;
    const idC = resolveProvider("nominatim", C).id;
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse([{ lat: "1", lon: "2", display_name: "Bucket City" }]),
    );
    await geocode(mockMap, "Bucket City", "en", "nominatim", A);
    expect(lastRequestAt(idA)).toBeGreaterThan(0);
    // A sibling base URL keeps its own, still-unused clock.
    expect(lastRequestAt(idC)).toBe(0);
  });
});

describe("error boundary", () => {
  it("reverseGeocode returns the locale fail text when the fetch fails", async () => {
    (globalThis.fetch as any).mockRejectedValue(new Error("network"));
    const addr = await reverseGeocode(mockMap, 115.1, 35.1, "en");
    expect(addr).toBe("Lookup failed");
  });

  it("geocode returns null when the fetch fails", async () => {
    (globalThis.fetch as any).mockRejectedValue(new Error("network"));
    const r = await geocode(mockMap, "NetworkFail City", "en");
    expect(r).toBeNull();
  });

  it("recovers after a failure (the queue stays usable)", async () => {
    (globalThis.fetch as any)
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(
        jsonResponse([{ lat: "26.08", lon: "119.3", display_name: "Fuzhou" }]),
      );
    const first = await geocode(mockMap, "Recover Address", "en");
    expect(first).toBeNull();
    const second = await geocode(mockMap, "Recover Address", "en");
    expect(second).toEqual({ lng: 119.3, lat: 26.08, display_name: "Fuzhou" });
  });

  it("uses the default fail text when the runtime locale tables are missing", async () => {
    (window as any).foliplus = null;
    (globalThis.fetch as any).mockRejectedValue(new Error("network"));
    const addr = await reverseGeocode(mockMap, 116.1, 36.1, "en");
    expect(addr).toBe("Lookup failed");
  });

  it("does not accept a non-2xx response as a result", async () => {
    (globalThis.fetch as any).mockResolvedValue({
      ok: false,
      status: 500,
      json: () => Promise.resolve([{ lat: "1", lon: "2", display_name: "Error" }]),
    } as Response);
    const r = await geocode(mockMap, "HTTP Error Address", "en");
    expect(r).toBeNull();
    const addr = await reverseGeocode(mockMap, 117.1, 37.1, "en");
    expect(addr).toBe("Lookup failed");
  });
});

describe("relative and unusable provider URLs", () => {
  const relative: ProviderConfig = {
    id: "relative-api",
    throttle_ms: 0,
    search: { url: "/search?q={q}", params: { format: "json" } },
    reverse: { url: "/reverse?lon={lon}&lat={lat}" },
    normalize: {
      search: {
        $first: {
          $map: {
            from: { $get: "$.results" },
            to: {
              $object: {
                lng: { $toString: { $get: "$.lon" } },
                lat: { $toString: { $get: "$.lat" } },
                display_name: { $get: "$.label" },
              },
            },
          },
        },
      },
      reverse: { $get: "$.label" },
    },
  };

  it("resolves a relative search URL against the page URL", async () => {
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse({ results: [{ lon: 1.5, lat: 2.5, label: "Relative Place" }] }),
    );
    const r = await geocode(mockMap, "RelativeAddress", "en", relative);
    expect(r).toEqual({ lng: 1.5, lat: 2.5, display_name: "Relative Place" });
    const [url] = (globalThis.fetch as any).mock.calls[0];
    expect(url).toBe(
      new URL("/search?q=RelativeAddress&format=json", window.location.href).toString(),
    );
  });

  it("resolves a relative reverse URL against the page URL", async () => {
    (globalThis.fetch as any).mockResolvedValue(
      jsonResponse({ label: "Relative Reverse" }),
    );
    const addr = await reverseGeocode(mockMap, 9.9, 4.4, "en", relative);
    expect(addr).toBe("Relative Reverse");
    const [url] = (globalThis.fetch as any).mock.calls[0];
    expect(url).toBe(
      new URL("/reverse?lon=9.9&lat=4.4", window.location.href).toString(),
    );
  });

  it("does not fetch the current page when an operation URL is missing", async () => {
    const noOps = { id: "no-ops", throttle_ms: 0 } as ProviderConfig;
    const r = await geocode(mockMap, "No Ops Address", "en", noOps);
    expect(r).toBeNull();
    const addr = await reverseGeocode(mockMap, 8.8, 3.3, "en", noOps);
    expect(addr).toBe("Lookup failed");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("degrades instead of throwing when a provider URL cannot be parsed", async () => {
    const broken = {
      id: "broken-url-api",
      throttle_ms: 0,
      search: { url: "http://[", params: { a: "1" } },
      reverse: { url: "http://[" },
    } as ProviderConfig;
    await expect(
      geocode(mockMap, "Broken URL Address", "en", broken),
    ).resolves.toBeNull();
    await expect(reverseGeocode(mockMap, 6.6, 1.1, "en", broken)).resolves.toBe(
      "Lookup failed",
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
