// test/js/core/geocode/kind — the built-in provider kind table and its runtime guard.
//
// PROVIDER_KIND crosses a runtime boundary (cache keys, throttle buckets, SearchControl
// comparisons), so the table and isProviderKind must agree exactly: every table value is
// accepted, nothing else is — including inherited Object keys.
import { describe, expect, it } from "vitest";
import {
  BUILTIN_PROVIDERS,
  PROVIDER_KIND,
  isProviderKind,
  resolveProvider,
} from "#core/geocode/index.js";

const KINDS = Object.values(PROVIDER_KIND);

describe("PROVIDER_KIND", () => {
  it("declares exactly the three built-in kinds", () => {
    expect(PROVIDER_KIND).toEqual({
      NOMINATIM: "nominatim",
      PHOTON: "photon",
      PELIAS: "pelias",
    });
    expect(KINDS).toHaveLength(3);
  });

  it("accepts every table value", () => {
    for (const kind of KINDS) {
      expect(isProviderKind(kind), kind).toBe(true);
    }
  });

  it("rejects unknown, empty, cased and inherited keys", () => {
    for (const value of [
      "",
      "arcgis",
      "Nominatim",
      "toString",
      "__proto__",
      "constructor",
    ]) {
      expect(isProviderKind(value), value).toBe(false);
    }
  });

  it("keys the built-in registry from the same table", () => {
    expect(Object.keys(BUILTIN_PROVIDERS).sort()).toEqual([...KINDS].sort());
    for (const kind of KINDS) {
      expect(resolveProvider(kind).kind).toBe(kind);
      expect(resolveProvider(kind).id).toMatch(new RegExp(`^${kind}@`));
    }
  });

  it("throws on a string that is not a declared kind", () => {
    expect(() => resolveProvider("arcgis")).toThrow(/unknown geocode provider/);
  });
});
