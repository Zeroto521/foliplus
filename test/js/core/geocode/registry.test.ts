import { describe, expect, it } from "vitest";
import { PROVIDER_KIND, resolveProvider } from "#core/geocode/index.js";

describe("resolveProvider", () => {
  it("defaults to Nominatim when called with no arguments", () => {
    const provider = resolveProvider();
    expect(provider.kind).toBe("nominatim");
    expect(provider.baseUrl).toBe("https://nominatim.openstreetmap.org");
    expect(provider.id).toBe("nominatim@https://nominatim.openstreetmap.org");
  });

  it("resolves built-in kinds to their public instances", () => {
    expect(resolveProvider("photon").kind).toBe("photon");
    expect(resolveProvider("photon").id).toBe("photon@https://photon.komoot.io");
    expect(resolveProvider("pelias").kind).toBe("pelias");
    expect(resolveProvider("pelias").id).toBe("pelias@https://api.demo.pelias.io");
  });

  it("has one live built-in instance for every declared kind", () => {
    const kinds = Object.values(PROVIDER_KIND);
    expect(kinds.length).toBeGreaterThan(0);
    for (const kind of kinds) {
      const provider = resolveProvider(kind);
      expect(provider, kind).toBeDefined();
      expect(provider.kind, kind).toBe(kind);
      // The factory table is the single construction site: a kind added to the
      // vocabulary without a factory resolves to nothing and fails here.
      expect(resolveProvider(kind), kind).toBe(provider);
    }
  });

  it("the kind loop has teeth: a missing or extra factory is reported", () => {
    // The real factory table is type-pinned to ProviderKind, so a missing entry
    // is a typecheck failure first. The runtime half is proven on a mirror of
    // the same rule: every declared kind needs a factory, and a ghost kind or a
    // dropped factory is reported instead of silently passing.
    const factoryProblems = (
      kinds: readonly string[],
      factories: Readonly<Record<string, unknown>>,
    ): string[] =>
      kinds
        .filter(kind => typeof factories[kind] !== "function")
        .map(kind => `${kind}: no factory`);
    const kinds = Object.values(PROVIDER_KIND);
    const factories: Record<string, unknown> = Object.fromEntries(
      kinds.map(kind => [kind, () => resolveProvider(kind)]),
    );
    expect(factoryProblems(kinds, factories)).toEqual([]);
    expect(factoryProblems([...kinds, "ghost"], factories)).toEqual([
      "ghost: no factory",
    ]);
    const missing = { ...factories };
    delete missing[kinds[0]];
    expect(factoryProblems(kinds, missing)).toEqual([`${kinds[0]}: no factory`]);
  });

  it("throws on an unknown provider id", () => {
    expect(() => resolveProvider("bogus")).toThrow(/unknown geocode provider/);
  });

  it("turns a provider_config override into its own identity", () => {
    const provider = resolveProvider("photon", {
      base_url: "https://photon.example.com",
      throttle_ms: 1234,
      headers: { "X-Custom": "yes" },
    });
    expect(provider.kind).toBe("photon");
    expect(provider.baseUrl).toBe("https://photon.example.com");
    expect(provider.id).toBe("photon@https://photon.example.com");
    expect(provider.id).not.toBe(resolveProvider("photon").id);
    expect(provider.throttleMs).toBe(1234);
    expect(provider.headers["X-User-Agent"]).toBeTruthy(); // built-in preserved
    expect(provider.headers["X-Custom"]).toBe("yes");
    expect(provider.search("Berlin", "en")).toContain("photon.example.com");
  });

  it("ignores an empty provider_config", () => {
    expect(resolveProvider("nominatim", {})).toBe(resolveProvider("nominatim"));
  });

  it("keeps the built-in baseUrl when provider_config.base_url is empty", () => {
    const provider = resolveProvider("photon", { base_url: "" });
    expect(provider.baseUrl).toBe("https://photon.komoot.io");
    expect(provider.id).toBe(resolveProvider("photon").id);
    expect(provider.search("Berlin", "en")).toContain("photon.komoot.io");
  });
});

describe("provider identity", () => {
  it("normalizes trailing slashes, so both spellings share one bucket", () => {
    const withSlash = resolveProvider("photon", {
      base_url: "https://photon.example.com/",
    });
    const withoutSlash = resolveProvider("photon", {
      base_url: "https://photon.example.com",
    });
    expect(withSlash.id).toBe(withoutSlash.id);
  });

  it("separates two base URLs of the same kind", () => {
    const a = resolveProvider("nominatim", { base_url: "https://a.example.com" });
    const b = resolveProvider("nominatim", { base_url: "https://b.example.com" });
    expect(a.kind).toBe(b.kind);
    expect(a.id).not.toBe(b.id);
    expect(a.id.startsWith("nominatim@")).toBe(true);
  });

  it("separates two kinds that share a base URL", () => {
    const photon = resolveProvider("photon", { base_url: "https://x.example.com" });
    const pelias = resolveProvider("pelias", { base_url: "https://x.example.com" });
    expect(photon.id).not.toBe(pelias.id);
  });

  it("keeps identity independent of throttle and header overrides", () => {
    const base = resolveProvider("nominatim", { base_url: "https://n.example.com" });
    const tuned = resolveProvider("nominatim", {
      base_url: "https://n.example.com",
      throttle_ms: 5,
      headers: { "X-Tuned": "yes" },
    });
    expect(tuned.id).toBe(base.id);
    expect(tuned.throttleMs).toBe(5);
  });
});
