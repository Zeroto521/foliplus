// core/layer/model/filters — pure filter-intent storage on the order document.
import { describe, expect, it } from "vitest";
import {
  FILTER_SOURCE,
  filterNamespaceOf,
  migrateFilterStoreV1,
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
    expect(resolveFilterIntent(undefined, "a", "generic", ATOM)).toEqual(ATOM);
  });
  it("a tombstone wins over the declaration", () => {
    const next = setFilterIntent(undefined, "a", "generic", null);
    expect(resolveFilterIntent(next, "a", "generic", ATOM)).toBeNull();
  });
  it("a committed value wins over the declaration", () => {
    const next = setFilterIntent(undefined, "a", "generic", OTHER);
    expect(resolveFilterIntent(next, "a", "generic", ATOM)).toEqual(OTHER);
  });
  it("returns undefined when neither intent nor declaration exists", () => {
    expect(resolveFilterIntent(undefined, "a", "generic", undefined)).toBeUndefined();
  });
});

describe("record sanitize", () => {
  it("drops invalid entries instead of discarding the record", () => {
    const clean = sanitizeFilterRecord({
      a: {
        generic: { touched: true, value: ATOM },
        bad: { touched: false, value: ATOM },
        other: { touched: true, value: { kind: "nope" } },
      },
    });
    expect(Object.keys(clean?.a ?? {})).toEqual(["generic"]);
  });
  it("keeps tombstones and omits an empty record", () => {
    expect(
      sanitizeFilterRecord({ a: { generic: { touched: true, value: null } } }),
    ).toEqual({
      a: { generic: { touched: true, value: null } },
    });
    expect(
      sanitizeFilterRecord({ a: { bad: { touched: true, value: { kind: "nope" } } } }),
    ).toBeUndefined();
  });
});

describe("v1 migration", () => {
  const legacy = {
    version: 1,
    layers: {
      a: {
        sources: {
          generic: { touched: true, value: ATOM },
          points: { touched: true, value: OTHER },
          untouched: { touched: false, value: ATOM },
          cleared: { touched: true, value: null },
        },
      },
    },
  };
  it("maps v1 sources into FILTER_SOURCE/heatmap namespaces", () => {
    const { filters, migrated } = migrateFilterStoreV1(undefined, legacy);
    expect(migrated).toBe(true);
    expect(Object.keys(filters?.a ?? {}).sort()).toEqual([
      "generic",
      "heatmap:cleared",
      "heatmap:points",
    ]);
    expect(filters?.a["heatmap:pts"]).toBeUndefined();
    expect(filters?.a["heatmap:points"].value).toEqual(OTHER);
  });
  it("migrates an owned cleared slot to a tombstone", () => {
    const { filters } = migrateFilterStoreV1(undefined, legacy);
    expect(filters?.a["heatmap:cleared"]).toEqual({ touched: true, value: null });
  });
  it("accepts the pre-envelope flat v1 shape", () => {
    const { migrated } = migrateFilterStoreV1(undefined, { layers: legacy.layers });
    expect(migrated).toBe(true);
  });
  it("doc.filters wins and caller deletes the legacy key", () => {
    const docFilters = setFilterIntent(undefined, "a", "generic", OTHER);
    const result = migrateFilterStoreV1(docFilters, legacy);
    expect(result.filters).toBe(docFilters);
    expect(result.migrated).toBe(false);
  });
  it("is idempotent on an already migrated record", () => {
    const first = migrateFilterStoreV1(undefined, legacy).filters;
    const second = migrateFilterStoreV1(first, legacy);
    expect(second.filters).toBe(first);
    expect(second.migrated).toBe(false);
  });

  it("drops a non-record raw envelope", () => {
    expect(migrateFilterStoreV1(undefined, 42)).toEqual({
      filters: undefined,
      migrated: false,
    });
  });
  it("drops a version-2 envelope without layers", () => {
    expect(
      migrateFilterStoreV1(undefined, { version: 2, data: { layers: legacy.layers } }),
    ).toEqual({ filters: undefined, migrated: false });
  });
  it("accepts a version-1 data envelope", () => {
    const { filters, migrated } = migrateFilterStoreV1(undefined, {
      version: 1,
      data: { layers: legacy.layers },
    });
    expect(migrated).toBe(true);
    expect(filters?.a.generic.value).toEqual(ATOM);
  });
  it("skips a corrupted v1 entry value", () => {
    const broken = {
      version: 1,
      layers: {
        a: {
          sources: { generic: { touched: true, value: { kind: "nope" } } },
        },
      },
    };
    expect(migrateFilterStoreV1(undefined, broken)).toEqual({
      filters: undefined,
      migrated: false,
    });
  });
  it("skips an empty layer id", () => {
    const broken = {
      layers: { "": { sources: { generic: { touched: true, value: ATOM } } } },
    };
    expect(migrateFilterStoreV1(undefined, broken)).toEqual({
      filters: undefined,
      migrated: false,
    });
  });
});

describe("record sanitize edges", () => {
  it("returns undefined for a non-record", () => {
    expect(sanitizeFilterRecord(42)).toBeUndefined();
  });
  it("skips an empty layer id and a non-record namespace", () => {
    expect(
      sanitizeFilterRecord({
        "": { generic: { touched: true, value: ATOM } },
        a: "not-a-record",
      }),
    ).toBeUndefined();
  });
});
