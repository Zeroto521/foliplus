import { asDouble } from "#test/fixture.js";
import { describe, expect, it, vi } from "vitest";
import {
  type CustomProvider,
  type NormalizerSpec,
  resolveProvider,
} from "#core/geocode/index.js";
import { providerFromConfig } from "#core/geocode/providerConfig.js";

describe("providerFromConfig", () => {
  const custom: CustomProvider = {
    id: "myapi",
    base_url: "https://geo.example.com",
    throttle_ms: 300,
    headers: { Authorization: "Bearer t" },
    suggest: { url: "/suggest?q={q}&limit={limit}&lon={lon}&lat={lat}" },
    search: { url: "/search?q={q}" },
    reverse: { url: "/reverse?lon={lon}&lat={lat}", params: { lang: "en" } },
    normalize: {
      suggest: {
        $map: {
          from: { $default: [{ $get: "$.results" }, { $array: [] }] },
          to: {
            $object: {
              lng: { $toString: { $get: "$.lon" } },
              lat: { $toString: { $get: "$.lat" } },
              displayName: { $default: [{ $get: "$.label" }, ""] },
            },
          },
        },
      },
      search: {
        $first: {
          $map: {
            from: { $default: [{ $get: "$.results" }, { $array: [] }] },
            to: {
              $object: {
                lng: { $toString: { $get: "$.lon" } },
                lat: { $toString: { $get: "$.lat" } },
                displayName: { $get: "$.label" },
              },
            },
          },
        },
      },
      reverse: { $default: [{ $get: "$.label" }, ""] },
    },
  };

  it("derives identity from the config id and the base URL", () => {
    const provider = providerFromConfig(custom);
    expect(provider.kind).toBe("myapi");
    expect(provider.baseUrl).toBe("https://geo.example.com");
    expect(provider.id).toBe("myapi@https://geo.example.com");
  });

  it("returns the same provider for the same config object", () => {
    // The provider owns warn-once state for bad responses, so resolving the
    // same CONFIG again must not silently reset the deduplication.
    expect(providerFromConfig(custom)).toBe(providerFromConfig(custom));
  });

  it("keeps distinct config objects on distinct providers", () => {
    // Identity is the config object, not its values: two equal configs are
    // separate owners with separate warn-once state.
    expect(providerFromConfig({ ...custom })).not.toBe(
      providerFromConfig({ ...custom }),
    );
  });

  it("normalizes a trailing slash in the identity but not in the URLs", () => {
    const withSlash = providerFromConfig({
      ...custom,
      base_url: "https://geo.example.com/",
    });
    const withoutSlash = providerFromConfig(custom);
    expect(withSlash.id).toBe(withoutSlash.id);
    expect(withSlash.search("Berlin", "en")).toBe(
      "https://geo.example.com/search?q=Berlin",
    );
  });

  it("gives two base URLs distinct identities under one config id", () => {
    const a = providerFromConfig({ ...custom, base_url: "https://a.example.com" });
    const b = providerFromConfig({ ...custom, base_url: "https://b.example.com" });
    expect(a.kind).toBe(b.kind);
    expect(a.id).not.toBe(b.id);
  });

  it("builds URLs from templates and static params", () => {
    const provider = providerFromConfig(custom);
    expect(provider.suggest("Berlin", 5, [13.4, 52.5], "en")).toBe(
      "https://geo.example.com/suggest?q=Berlin&limit=5&lon=13.4&lat=52.5",
    );
    expect(provider.search("Berlin", "en")).toBe(
      "https://geo.example.com/search?q=Berlin",
    );
    expect(provider.reverse(13.4, 52.5, "en")).toBe(
      "https://geo.example.com/reverse?lon=13.4&lat=52.5&lang=en",
    );
  });

  it("applies custom headers and throttle", () => {
    const provider = providerFromConfig(custom);
    expect(provider.headers.Authorization).toBe("Bearer t");
    expect(provider.throttleMs).toBe(300);
  });

  it("evaluates normalizers", () => {
    const provider = providerFromConfig(custom);
    const raw = { results: [{ lon: 1, lat: 2, label: "A" }] };
    expect(provider.normalizeSuggest(raw)).toEqual([
      { lng: "1", lat: "2", name: undefined, displayName: "A" },
    ]);
    expect(provider.normalizeSearch(raw)).toEqual({
      lng: "1",
      lat: "2",
      name: undefined,
      displayName: "A",
    });
    expect(provider.normalizeReverse({ label: "B" })).toBe("B");
  });

  it("interpolates the {code} / {lang} placeholders from the locale", () => {
    const provider = providerFromConfig({
      id: "locale",
      base_url: "https://x.example.com",
      search: { url: "/search?q={q}&lang={lang}&code={code}&size={limit}" },
    });
    expect(provider.search("Paris", "zh")).toBe(
      "https://x.example.com/search?q=Paris&lang=zh&code=zh&size=1",
    );
  });

  it("coerces a single-object suggest normalizer result to an array", () => {
    const provider = providerFromConfig({
      id: "single",
      base_url: "https://x.example.com",
      suggest: { url: "/suggest?q={q}" },
      normalize: {
        suggest: { $object: { lng: "1", lat: "2", displayName: "A" } },
      },
    });
    expect(provider.normalizeSuggest({})).toEqual([
      { lng: "1", lat: "2", name: undefined, displayName: "A" },
    ]);
  });

  it("returns empty results when no normalizer is provided", () => {
    const provider = providerFromConfig({
      id: "bare",
      base_url: "https://x.example.com",
      search: { url: "/search?q={q}" },
    });
    expect(provider.normalizeSuggest({})).toEqual([]);
    expect(provider.normalizeSearch({})).toBeNull();
    expect(provider.normalizeReverse({})).toBe("");
  });

  it("throws on a missing id", () => {
    expect(() =>
      providerFromConfig(
        asDouble<CustomProvider>({ base_url: "https://x.example.com" }),
      ),
    ).toThrow(/requires an id/);
  });

  it("throws on an invalid normalizer spec", () => {
    expect(() =>
      providerFromConfig({
        id: "bad",
        base_url: "https://x.example.com",
        search: { url: "/search?q={q}" },
        normalize: {
          search: { $unknownOp: 1 },
        } as unknown as NormalizerSpec,
      }),
    ).toThrow(/invalid normalizer/);
  });

  it("rejects legacy arrow-function source at config time, naming the provider", () => {
    const legacy = {
      id: "legacy",
      base_url: "https://x.example.com",
      normalize: { suggest: "data => data" },
    } as unknown as CustomProvider;
    expect(() => providerFromConfig(legacy)).toThrow(
      '[foliplus] invalid normalizer spec for provider "legacy": normalize.suggest must be a declarative expression, not source',
    );
  });

  it("returns one provider per config object so compiled normalizers and warn-once state are reused", () => {
    const first = providerFromConfig(custom);
    const second = providerFromConfig(custom);
    expect(second).toBe(first);
    expect(resolveProvider(custom)).toBe(first);
    expect(resolveProvider(custom)).toBe(first);
  });

  it("warns once per provider and slot when a response walk fails", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const config: CustomProvider = {
        id: "hostile",
        base_url: "https://x.example.com",
        normalize: {
          suggest: { $get: "$.boom" },
          search: { $get: "$.boom" },
          reverse: { $get: "$.boom" },
        },
      };
      const hostile = Object.defineProperty({}, "boom", {
        get() {
          throw new Error("getter");
        },
      });
      const provider = resolveProvider(config);
      expect(provider.normalizeSuggest(hostile)).toEqual([]);
      expect(provider.normalizeSuggest(hostile)).toEqual([]);
      expect(provider.normalizeSearch(hostile)).toBeNull();
      expect(provider.normalizeSearch(hostile)).toBeNull();
      expect(provider.normalizeReverse(hostile)).toBe("");
      expect(provider.normalizeReverse(hostile)).toBe("");
      expect(warn).toHaveBeenCalledTimes(3);
      for (const slot of ["suggest", "search", "reverse"]) {
        expect(warn).toHaveBeenCalledWith(
          `[geocode] normalizer ${slot} failed for provider "hostile":`,
          { path: [slot], message: "getter" },
        );
      }
    } finally {
      warn.mockRestore();
    }
  });

  it("yields an empty URL for an operation that is not configured", () => {
    const provider = providerFromConfig({
      id: "no-search",
      base_url: "https://x.example.com",
      suggest: { url: "/suggest?q={q}" },
    });
    expect(provider.search("q", "en")).toBe("");
    expect(provider.reverse(1, 2, "en")).toBe("");
  });

  it("omits bias placeholders when suggest is called without a center", () => {
    const provider = providerFromConfig(custom);
    expect(provider.suggest("Berlin", 5, null, "en")).toBe(
      "https://geo.example.com/suggest?q=Berlin&limit=5&lon={lon}&lat={lat}",
    );
  });

  it("coerces an array search-normalizer result to its first item", () => {
    const provider = providerFromConfig({
      id: "arr-search",
      base_url: "https://x.example.com",
      search: { url: "/search?q={q}" },
      normalize: {
        search: {
          $map: {
            from: { $get: "$.hits" },
            to: {
              $object: {
                lng: { $toString: { $get: "$.lon" } },
                lat: { $toString: { $get: "$.lat" } },
                displayName: { $get: "$.label" },
              },
            },
          },
        },
      },
    });
    expect(
      provider.normalizeSearch({ hits: [{ lon: 1, lat: 2, label: "A" }] }),
    ).toEqual({ lng: "1", lat: "2", name: undefined, displayName: "A" });
    expect(provider.normalizeSearch({ hits: [] })).toBeNull();
  });

  it("returns an empty string when the reverse normalizer yields a non-string", () => {
    const provider = providerFromConfig({
      id: "num-rev",
      base_url: "https://x.example.com",
      reverse: { url: "/reverse?lon={lon}" },
      normalize: { reverse: { $get: "$.code" } },
    });
    expect(provider.normalizeReverse({ code: 42 })).toBe("");
  });
});

describe("custom provider base URL normalization", () => {
  it("publishes the same normalized base URL the identity key uses", () => {
    const provider = providerFromConfig({
      id: "self-hosted",
      base_url: "  https://geo.example.com///  ",
    });

    expect(provider.baseUrl).toBe("https://geo.example.com");
    expect(provider.id).toBe("self-hosted@https://geo.example.com");
  });
});

describe("custom provider without a base URL", () => {
  it("keeps an empty base URL and a total identity key", () => {
    const provider = providerFromConfig({ id: "x" });

    expect(provider.baseUrl).toBe("");
    expect(provider.id).toBe("x@");
  });
});

describe("custom provider URL resolution", () => {
  it("resolves a relative endpoint against the page URL when base_url is absent", () => {
    const provider = providerFromConfig({
      id: "relative",
      search: { url: "/search?q={q}", params: { format: "json" } },
    });

    expect(provider.search("Berlin", "en")).toBe(
      new URL("/search?q=Berlin&format=json", window.location.href).toString(),
    );
  });

  it("keeps an explicit base_url ahead of the page URL", () => {
    const provider = providerFromConfig({
      id: "based",
      base_url: "https://geo.example.com",
      search: { url: "/search?q={q}" },
    });

    expect(provider.search("Berlin", "en")).toBe(
      "https://geo.example.com/search?q=Berlin",
    );
  });

  it("keeps a base_url path prefix when the endpoint is relative", () => {
    const provider = providerFromConfig({
      id: "based-path",
      base_url: "https://geo.example.com/v1",
      search: { url: "/search?q={q}" },
    });

    expect(provider.search("Berlin", "en")).toBe(
      "https://geo.example.com/v1/search?q=Berlin",
    );
  });

  it("returns an empty URL for an unparsable endpoint instead of throwing", () => {
    const provider = providerFromConfig({
      id: "broken-url",
      search: { url: "http://[", params: { a: "1" } },
    });

    expect(provider.search("q", "en")).toBe("");
  });
});
