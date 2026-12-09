// core/layer/model/filters — pure filter-intent storage on the order document.
import { describe, expect, it } from "vitest";
import {
  FILTER_SOURCE,
  filterNamespaceOf,
  isBuiltinFilterSource,
  parsePersistedFilter,
  readFilterIntent,
  resetFilterIntent,
  resolveFilterIntent,
  sanitizeFilterRecord,
  setFilterIntent,
} from "#core/layer/index.js";

const ATOM = { kind: "atom", field: "v", op: "between", range: [1, 2] } as const;
const OTHER = { kind: "atom", field: "w", op: "eq", value: 3 } as const;

describe("filter namespace", () => {
  it("uses FILTER_SOURCE names for built-in slots", () => {
    expect(filterNamespaceOf(FILTER_SOURCE.GENERIC)).toBe(FILTER_SOURCE.GENERIC);
    expect(filterNamespaceOf(FILTER_SOURCE.MEASURE)).toBe(FILTER_SOURCE.MEASURE);
  });
  it("namespaces dynamic heatmap sources", () => {
    expect(filterNamespaceOf("points")).toBe("heatmap:points");
  });
  it("round-trips every dynamic source through the one prefix", () => {
    // The reverse mapping strips exactly one prefix, so any name (even one
    // that already contains the prefix or a colon) comes back unchanged.
    for (const name of ["points", "a:b", "heatmap:x"]) {
      const ns = filterNamespaceOf(name);
      expect(ns.startsWith("heatmap:")).toBe(true);
      expect(ns.slice("heatmap:".length)).toBe(name);
    }
    // Built-in names are the reserved exception: they are not prefixed, which
    // is why a dynamic source may not reuse them.
    expect(isBuiltinFilterSource("measure")).toBe(true);
    expect(isBuiltinFilterSource("points")).toBe(false);
  });
});

describe("filter intent writes", () => {
  it("sets one slot without mutating the input", () => {
    const before = { a: { generic: { touched: true as const, value: ATOM } } };
    const after = setFilterIntent(before, "a", "generic", OTHER);
    expect(after.a.generic.value).toEqual(OTHER);
    expect(before.a.generic.value).toEqual(ATOM);
  });
  it("writes a tombstone, not an absence", () => {
    const next = setFilterIntent(undefined, "a", "generic", null);
    expect(readFilterIntent(next, "a", "generic")).toEqual({
      touched: true,
      value: null,
    });
  });
  it("reset deletes the slot and prunes an empty layer", () => {
    const one = setFilterIntent(undefined, "a", "generic", ATOM);
    expect(resetFilterIntent(one, "a", "generic")).toEqual({});
  });
  it("reset leaves sibling sources intact", () => {
    const both = setFilterIntent(
      setFilterIntent(undefined, "a", "generic", ATOM),
      "a",
      "heatmap:pts",
      OTHER,
    );
    expect(resetFilterIntent(both, "a", "generic").a["heatmap:pts"].value).toEqual(
      OTHER,
    );
  });
  it("reset is a no-op for an absent slot", () => {
    expect(resetFilterIntent(undefined, "a", "generic")).toEqual({});
  });
});

describe("filter intent reads", () => {
  it("falls back to the declaration when no user intent exists", () => {
    expect(resolveFilterIntent(undefined, "a", "generic", ATOM)).toEqual({
      value: ATOM,
      source: "declared",
    });
  });
  it("a tombstone wins over the declaration", () => {
    const next = setFilterIntent(undefined, "a", "generic", null);
    expect(resolveFilterIntent(next, "a", "generic", ATOM)).toEqual({
      value: null,
      source: "intent",
    });
  });
  it("a committed value wins over the declaration", () => {
    const next = setFilterIntent(undefined, "a", "generic", OTHER);
    expect(resolveFilterIntent(next, "a", "generic", ATOM)).toEqual({
      value: OTHER,
      source: "intent",
    });
  });
  it("returns no value when neither intent nor declaration exists", () => {
    expect(resolveFilterIntent(undefined, "a", "generic", undefined)).toEqual({
      value: undefined,
      source: "declared",
    });
  });
});

describe("record sanitize", () => {
  it("drops invalid entries instead of discarding the record", () => {
    const clean = sanitizeFilterRecord(
      {
        a: {
          generic: { touched: true, value: ATOM },
          bad: { touched: false, value: ATOM },
          other: { touched: true, value: { kind: "nope" } },
        },
      },
      parsePersistedFilter,
    );
    expect(Object.keys(clean?.a ?? {})).toEqual(["generic"]);
  });
  it("keeps tombstones and omits an empty record", () => {
    expect(
      sanitizeFilterRecord(
        { a: { generic: { touched: true, value: null } } },
        parsePersistedFilter,
      ),
    ).toEqual({
      a: { generic: { touched: true, value: null } },
    });
    expect(
      sanitizeFilterRecord(
        { a: { bad: { touched: true, value: { kind: "nope" } } } },
        parsePersistedFilter,
      ),
    ).toBeUndefined();
  });
});

describe("record sanitize edges", () => {
  it("returns undefined for a non-record", () => {
    expect(sanitizeFilterRecord(42, parsePersistedFilter)).toBeUndefined();
  });
  it("skips an empty layer id and a non-record namespace", () => {
    expect(
      sanitizeFilterRecord(
        {
          "": { generic: { touched: true, value: ATOM } },
          a: "not-a-record",
        },
        parsePersistedFilter,
      ),
    ).toBeUndefined();
  });
});
