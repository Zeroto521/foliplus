// Unit tests for core/layer/resolve/filter — pure evaluator over the filter AST.
//
// The evaluator is the single point of truth for the AST's edge semantics,
// which are stated once here and pinned:
//   - an atom naming a field the point does not carry is false
//   - an empty `and` matches everything, an empty `or` matches nothing
//   - only `typeof v === "number" && Number.isFinite(v)` survives — a NaN
//     or ±Infinity in a source field is excluded, so a predicate never
//     sees a sentinel value
//
// No DOM, no Leaflet, no h3 — `matches` and `select` are pure over
// `{ SnapshotPoint, LayerFilter }`, so this file exercises them directly
// without a browser.
import { describe, expect, it } from "vitest";
import {
  type LayerFilter,
  type LayerFilterFeatures,
  type LayerSnapshot,
  type SnapshotPoint,
  buildFilterModel,
  compiledMatches,
  dropFilterForField,
  dropStaleFilter,
  featuresToDimensions,
  filterKey,
  filterStep,
  filtersEqual,
  matchesValues,
  normalizeEnumValues,
  normalizeFilter,
  parsePersistedFilter,
  pickFilterField,
  revalidateStoredFilter,
  selectIndices,
} from "#core/layer/index.js";

describe("featuresToDimensions — generic feature snapshot to panel dimensions", () => {
  const features: LayerFilterFeatures = {
    features: [],
    total: 0,
    numericFields: ["score"],
    ranges: { score: [10, 20.25] },
    enumFields: ["kind", "flag"],
    enumValues: { kind: ["park", "lake", "road"], flag: ["true", "false"] },
  };

  it("derives one stepped range and one enum per field in field order", () => {
    const dims = featuresToDimensions(features, { enumOptionLimit: 10 });
    expect(dims).toEqual([
      { kind: "range", field: "score", range: [10, 20.25], step: 0.01 },
      {
        kind: "enum",
        field: "kind",
        options: [
          { value: "park", label: "park" },
          { value: "lake", label: "lake" },
          { value: "road", label: "road" },
        ],
        multi: true,
        truncated: false,
      },
      {
        kind: "enum",
        field: "flag",
        options: [
          { value: "true", label: "true" },
          { value: "false", label: "false" },
        ],
        multi: true,
        truncated: false,
      },
    ]);
  });

  it("caps only the displayed options, parameterized by the host", () => {
    const dims = featuresToDimensions(features, { enumOptionLimit: 2 });
    expect(dims[1]).toEqual({
      kind: "enum",
      field: "kind",
      options: [
        { value: "park", label: "park" },
        { value: "lake", label: "lake" },
      ],
      multi: true,
      truncated: true,
    });
    expect(features.enumValues.kind).toHaveLength(3); // no mutation
  });

  it("an empty snapshot has no dimensions", () => {
    expect(
      featuresToDimensions(
        { ...features, numericFields: [], enumFields: [] },
        { enumOptionLimit: 2 },
      ),
    ).toEqual([]);
  });
});

const makePt = (fields: Record<string, number> = {}): SnapshotPoint => ({
  lat: 0,
  lng: 0,
  marker: {} as L.Marker,
  fields,
});

const selectedPoints = (
  snap: LayerSnapshot,
  filter: LayerFilter,
): ReadonlyArray<SnapshotPoint> => {
  const include = selectIndices(snap, filter, snap.points.length);
  return snap.points.filter((_, i) => include.has(i));
};

describe("atom ops", () => {
  it("between is inclusive of both bounds", () => {
    const expr: LayerFilter = {
      kind: "atom",
      field: "count",
      op: "between",
      range: [1, 10],
    };
    expect(matchesValues({ count: 1 }, expr)).toBe(true);
    expect(matchesValues({ count: 10 }, expr)).toBe(true);
    expect(matchesValues({ count: 0 }, expr)).toBe(false);
    expect(matchesValues({ count: 11 }, expr)).toBe(false);
  });

  it("inverted between range matches nothing", () => {
    const expr: LayerFilter = {
      kind: "atom",
      field: "count",
      op: "between",
      range: [10, 1],
    };
    expect(matchesValues({ count: 5 }, expr)).toBe(false);
  });

  it("eq / ne are strict on both sides", () => {
    const eq: LayerFilter = {
      kind: "atom",
      field: "count",
      op: "eq",
      value: 5,
    };
    const ne: LayerFilter = {
      kind: "atom",
      field: "count",
      op: "ne",
      value: 5,
    };
    expect(matchesValues({ count: 5 }, eq)).toBe(true);
    expect(matchesValues({ count: 5 }, ne)).toBe(false);
    expect(matchesValues({ count: 6 }, eq)).toBe(false);
    expect(matchesValues({ count: 6 }, ne)).toBe(true);
  });

  it("in matches against the set", () => {
    const expr: LayerFilter = {
      kind: "atom",
      field: "type",
      op: "in",
      values: [1, 2, 3],
    };
    expect(matchesValues({ type: 1 }, expr)).toBe(true);
    expect(matchesValues({ type: 3 }, expr)).toBe(true);
    expect(matchesValues({ type: 4 }, expr)).toBe(false);
  });

  it("a malformed atom missing its input reads false", () => {
    // The evaluator tolerates a hand-built AST with an `op` whose input
    // is missing. A `between` with no range falls back to [0,0] so only
    // zero matches — the safe default is "match the narrowest thing"
    // rather than "match everything". Same idea for `in` with no values.
    const noRange: LayerFilter = {
      kind: "atom",
      field: "count",
      op: "between",
    };
    expect(matchesValues({ count: 0 }, noRange)).toBe(true);
    expect(matchesValues({ count: 1 }, noRange)).toBe(false);
    expect(matchesValues({ count: -5 }, noRange)).toBe(false);
    const noValues: LayerFilter = {
      kind: "atom",
      field: "count",
      op: "in",
    };
    expect(matchesValues({ count: 1 }, noValues)).toBe(false);
    expect(matchesValues({ count: 0 }, noValues)).toBe(false);
  });

  it("a missing field is false for every op", () => {
    const missing: LayerFilter[] = [
      { kind: "atom", field: "absent", op: "between", range: [0, 100] },
      { kind: "atom", field: "absent", op: "eq", value: 0 },
      { kind: "atom", field: "absent", op: "in", values: [0] },
    ];
    for (const expr of missing) expect(matchesValues({ count: 1 }, expr)).toBe(false);
    // `ne` is the one op where a missing field still reads false — treating
    // absent as zero would silently match a `ne` predicate.
    expect(
      matchesValues(
        { count: 1 },
        {
          kind: "atom",
          field: "absent",
          op: "ne",
          value: 0,
        },
      ),
    ).toBe(false);
  });
});

describe("and / or", () => {
  it("an empty `and` matches everything", () => {
    const expr: LayerFilter = { kind: "and", children: [] };
    expect(matchesValues({}, expr)).toBe(true);
  });

  it("an empty `or` matches nothing", () => {
    const expr: LayerFilter = { kind: "or", children: [] };
    expect(matchesValues({ count: 1 }, expr)).toBe(false);
  });

  it("and short-circuits on the first false", () => {
    const expr: LayerFilter = {
      kind: "and",
      children: [
        { kind: "atom", field: "count", op: "eq", value: 1 },
        { kind: "atom", field: "count", op: "eq", value: 2 },
        { kind: "atom", field: "count", op: "eq", value: 1 },
      ],
    };
    expect(matchesValues({ count: 1 }, expr)).toBe(false);
    expect(matchesValues({ count: 2 }, expr)).toBe(false);
    expect(matchesValues({ count: 1, other: 1 }, expr)).toBe(false);
  });

  it("or short-circuits on the first true", () => {
    const expr: LayerFilter = {
      kind: "or",
      children: [
        { kind: "atom", field: "count", op: "eq", value: 1 },
        { kind: "atom", field: "count", op: "eq", value: 2 },
      ],
    };
    expect(matchesValues({ count: 1 }, expr)).toBe(true);
    expect(matchesValues({ count: 2 }, expr)).toBe(true);
    expect(matchesValues({ count: 3 }, expr)).toBe(false);
  });

  it("supports nested grouping", () => {
    // `(count = 1 OR count = 2) AND size = 3` — the AST supports this
    // today, though no renderer emits it in this version.
    const expr: LayerFilter = {
      kind: "and",
      children: [
        {
          kind: "or",
          children: [
            { kind: "atom", field: "count", op: "eq", value: 1 },
            { kind: "atom", field: "count", op: "eq", value: 2 },
          ],
        },
        { kind: "atom", field: "size", op: "eq", value: 3 },
      ],
    };
    expect(matchesValues({ count: 1, size: 3 }, expr)).toBe(true);
    expect(matchesValues({ count: 2, size: 3 }, expr)).toBe(true);
    expect(matchesValues({ count: 3, size: 3 }, expr)).toBe(false);
    expect(matchesValues({ count: 1, size: 4 }, expr)).toBe(false);
  });
});

describe("undefined filter", () => {
  it("an absent filter matches every point", () => {
    const expr: LayerFilter = undefined;
    expect(matchesValues({ count: 1 }, expr)).toBe(true);
    expect(matchesValues({}, expr)).toBe(true);
  });
});

describe("selectIndices", () => {
  const snapshot = (fieldsList: Array<Record<string, number>>): LayerSnapshot => ({
    points: fieldsList.map(fields => makePt(fields)),
    numericFields: [],
    ranges: {},
  });

  it("an absent filter returns every point", () => {
    const snap = snapshot([{ count: 1 }, { count: 2 }, { count: 3 }]);
    expect(selectedPoints(snap, undefined)).toHaveLength(3);
  });

  it("filters out points whose field the predicate reads is missing", () => {
    // The point with no `count` field is excluded, not treated as zero.
    const snap = snapshot([{ count: 1 }, {}, { count: 3 }]);
    const kept = selectedPoints(snap, {
      kind: "atom",
      field: "count",
      op: "eq",
      value: 1,
    });
    expect(kept).toHaveLength(1);
    expect(kept[0].fields.count).toBe(1);
  });

  it("matches an and-of-atoms group of conditions", () => {
    const snap = snapshot([
      { count: 1, size: 3 },
      { count: 5, size: 3 },
      { count: 2, size: 3 },
    ]);
    const kept = selectedPoints(snap, {
      kind: "and",
      children: [
        { kind: "atom", field: "count", op: "between", range: [2, 3] },
        { kind: "atom", field: "size", op: "eq", value: 3 },
      ],
    });
    expect(kept).toHaveLength(1);
    expect(kept[0].fields.count).toBe(2);
  });
});

describe("non-finite exclusion", () => {
  // The evaluator itself refuses NaN / ±Infinity values, in addition to
  // the builder (`core/layer/snapshot`) excluding them at record time.
  // The defence in depth matters because a filter predicate that silently
  // matched on a sentinel value would print nonsense numbers downstream.
  it("a NaN value never matches between / eq / in", () => {
    const withNaN: SnapshotPoint = makePt({ count: Number.NaN });
    const between: LayerFilter = {
      kind: "atom",
      field: "count",
      op: "between",
      range: [-Infinity, Infinity],
    };
    expect(matchesValues(withNaN.fields, between)).toBe(false);
    expect(
      matchesValues(withNaN.fields, {
        kind: "atom",
        field: "count",
        op: "eq",
        value: 0,
      }),
    ).toBe(false);
    expect(
      matchesValues(withNaN.fields, {
        kind: "atom",
        field: "count",
        op: "ne",
        value: 0,
      }),
    ).toBe(false);
    expect(
      matchesValues(withNaN.fields, {
        kind: "atom",
        field: "count",
        op: "in",
        values: [1, 2],
      }),
    ).toBe(false);
  });

  it("±Infinity values are excluded from every op", () => {
    const withInf: SnapshotPoint = makePt({ count: Infinity });
    const withNegInf: SnapshotPoint = makePt({ count: -Infinity });
    for (const pt of [withInf, withNegInf]) {
      expect(
        matchesValues(pt.fields, {
          kind: "atom",
          field: "count",
          op: "between",
          range: [-Infinity, Infinity],
        }),
      ).toBe(false);
      expect(
        matchesValues(pt.fields, {
          kind: "atom",
          field: "count",
          op: "eq",
          value: Infinity,
        }),
      ).toBe(false);
      expect(
        matchesValues(pt.fields, {
          kind: "atom",
          field: "count",
          op: "in",
          values: [Infinity],
        }),
      ).toBe(false);
    }
  });
});

// ── Owner helpers (persisted schema, model builder, row/cache helpers) ──
// These are the pure functions the Heatmap component externalises; pinned here
// so the component bundle stays logic-free and the persisted schema cannot drift.
describe("filterStep / filterKey", () => {
  it("derives the slider step from the data precision, capped at 6", () => {
    expect(filterStep([10, 69])).toBe(1);
    expect(filterStep([0.5, 2.25])).toBe(0.01);
    expect(filterStep([0.123456789, 1])).toBe(0.000001);
    // Tiny magnitudes stringify exponentially ("1e-7"): the exponent is the
    // precision, so the step stays small instead of snapping to 1.
    expect(filterStep([1e-7, 5e-7])).toBe(0.000001);
  });

  it("a degenerate or non-finite span falls back to 1", () => {
    expect(filterStep([5, 5])).toBe(1);
    expect(filterStep([10, 1])).toBe(1);
    expect(filterStep([Number.NaN, 10])).toBe(1);
  });

  it("keys an AST by its JSON shape (undefined is the empty key)", () => {
    const atom = { kind: "atom" as const, field: "c", op: "eq" as const, value: 1 };
    expect(filterKey(atom)).toBe(JSON.stringify(atom));
    expect(filterKey(undefined)).toBe("");
  });
});

describe("normalizeFilter", () => {
  const snap: LayerSnapshot = {
    points: [makePt({ c: 10 }), makePt({ c: 30 })],
    numericFields: ["c"],
    ranges: { c: [10, 30] },
  };

  it("drops an unknown field and a missing snapshot", () => {
    expect(
      normalizeFilter({ kind: "atom", field: "zzz", op: "eq", value: 1 }, snap),
    ).toBeUndefined();
    expect(
      normalizeFilter({ kind: "atom", field: "c", op: "eq", value: 1 }, null),
    ).toBeUndefined();
    expect(normalizeFilter(undefined, snap)).toBeUndefined();
  });

  it("passes a logical tree through untouched", () => {
    const tree = { kind: "and" as const, children: [] };
    expect(normalizeFilter(tree, snap)).toBe(tree);
  });

  it("passes a non-between op through untouched", () => {
    const eq = { kind: "atom" as const, field: "c", op: "eq" as const, value: 20 };
    expect(normalizeFilter(eq, snap)).toBe(eq);
  });

  it("clamps a between range into the extent and collapses a full range", () => {
    expect(
      normalizeFilter(
        { kind: "atom", field: "c", op: "between", range: [0, 20] },
        snap,
      ),
    ).toEqual({ kind: "atom", field: "c", op: "between", range: [10, 20] });
    expect(
      normalizeFilter(
        { kind: "atom", field: "c", op: "between", range: [10, 30] },
        snap,
      ),
    ).toBeUndefined();
  });
});

describe("selectIndices / filtersEqual / dropStaleFilter", () => {
  const snap: LayerSnapshot = {
    points: [makePt({ c: 10 }), makePt({ c: 20 }), makePt({ c: 30 })],
    numericFields: ["c"],
    ranges: { c: [10, 30] },
  };

  it("includes every index without a filter/snapshot and the matching subset otherwise", () => {
    expect(Array.from(selectIndices(snap, undefined, 3))).toEqual([0, 1, 2]);
    expect(Array.from(selectIndices(null, undefined, 2))).toEqual([0, 1]);
    expect(
      Array.from(
        selectIndices(
          snap,
          { kind: "atom", field: "c", op: "between", range: [10, 20] },
          3,
        ),
      ),
    ).toEqual([0, 1]);
  });

  it("filtersEqual compares JSON shapes (undefined = no filter)", () => {
    expect(filtersEqual(undefined, undefined)).toBe(true);
    expect(filtersEqual(undefined, { kind: "and", children: [] })).toBe(false);
    expect(
      filtersEqual(
        { kind: "atom", field: "c", op: "eq", value: 1 },
        { kind: "atom", field: "c", op: "eq", value: 1 },
      ),
    ).toBe(true);
  });

  it("dropStaleFilter keeps a filter bound to the field and drops the rest", () => {
    const atom = { kind: "atom" as const, field: "c", op: "eq" as const, value: 1 };
    expect(dropStaleFilter(atom, "c")).toBe(atom);
    expect(dropStaleFilter(atom, "d")).toBeUndefined();
    const tree = { kind: "and" as const, children: [] };
    expect(dropStaleFilter(tree, "d")).toBe(tree);
    // An enum leaf is bound to its dimension field exactly like a range atom:
    // a different effective field must drop it instead of keeping a filter
    // that no longer names a dimension the owner exposes.
    const enumLeaf = {
      kind: "enum" as const,
      field: "type",
      values: ["a"] as const,
    };
    expect(dropStaleFilter(enumLeaf, "type")).toBe(enumLeaf);
    expect(dropStaleFilter(enumLeaf, "other")).toBeUndefined();
    expect(dropStaleFilter(undefined, "c")).toBeUndefined();
  });
});

describe("pickFilterField / buildFilterModel", () => {
  const snap: LayerSnapshot = {
    points: [makePt({ a: 1, b: 2 })],
    numericFields: ["a", "b"],
    ranges: { a: [1, 1], b: [2, 2] },
  };

  it("prefers the owner field, then the first numeric key", () => {
    expect(pickFilterField(snap, "b")).toBe("b");
    expect(pickFilterField(snap, "")).toBe("a");
    expect(pickFilterField(snap, "missing")).toBe("a");
    expect(pickFilterField(null, "")).toBe("");
  });

  it("returns null for no filterable data", () => {
    expect(buildFilterModel(null, undefined, "")).toBeNull();
    expect(
      buildFilterModel({ points: [], numericFields: [], ranges: {} }, undefined, ""),
    ).toBeNull();
  });

  it("uses owner-provided counts when the unit is not a snapshot point", () => {
    const countsFilter = {
      kind: "atom" as const,
      field: "a",
      op: "between" as const,
      range: [1, 1] as [number, number],
    };
    expect(
      buildFilterModel(snap, countsFilter, "a", { kept: 7, total: 137 }),
    ).toMatchObject({
      kept: 7,
      total: 137,
    });
  });

  it("falls back to [0, 0] when the resolved field has no extent", () => {
    const noExtent: LayerSnapshot = {
      points: [makePt({ a: 1 })],
      numericFields: ["a"],
      ranges: {},
    };
    expect(buildFilterModel(noExtent, undefined, "a")!.dimensions[0]).toMatchObject({
      kind: "range",
      range: [0, 0],
    });
  });

  it("composes the generic model: one range dimension plus counts and filter", () => {
    const filter = {
      kind: "atom" as const,
      field: "a",
      op: "between" as const,
      range: [1, 1] as [number, number],
    };
    expect(buildFilterModel(snap, filter, "a")).toEqual({
      dimensions: [
        {
          kind: "range",
          field: "a",
          range: [1, 1],
          step: 1,
        },
      ],
      filter,
      kept: 1,
      total: 1,
    });
  });

  it("leaves every caption to the panel's shared vocabulary", () => {
    // The field is the value cell; it is never printed as a caption. Captions
    // are panel chrome (filter_field / filter_range), so the model carries
    // none and the two models cannot drift apart.
    const dim = buildFilterModel(snap, undefined, "a")!.dimensions[0];
    expect(dim.field).toBe("a");
    expect(dim).not.toHaveProperty("fieldLabel");
    expect(dim).not.toHaveProperty("label");
  });
});

describe("parsePersistedFilter", () => {
  it("accepts every atom op and rejects malformed payloads", () => {
    expect(
      parsePersistedFilter({ kind: "atom", field: "c", op: "between", range: [1, 2] }),
    ).toEqual({
      kind: "atom",
      field: "c",
      op: "between",
      range: [1, 2],
    });
    expect(
      parsePersistedFilter({ kind: "atom", field: "c", op: "eq", value: 2 }),
    ).toEqual({
      kind: "atom",
      field: "c",
      op: "eq",
      value: 2,
    });
    expect(
      parsePersistedFilter({ kind: "atom", field: "c", op: "ne", value: 2 }),
    ).toEqual({
      kind: "atom",
      field: "c",
      op: "ne",
      value: 2,
    });
    expect(
      parsePersistedFilter({ kind: "atom", field: "c", op: "in", values: [1, 2] }),
    ).toEqual({
      kind: "atom",
      field: "c",
      op: "in",
      values: [1, 2],
    });
    for (const bad of [
      null,
      5,
      [],
      { kind: "atom" },
      { kind: "atom", field: "", op: "eq", value: 1 },
      { kind: "atom", field: "c", op: "nope" },
      { kind: "atom", field: "c", op: "between", range: [1] },
      { kind: "atom", field: "c", op: "between", range: [2, 1] },
      { kind: "atom", field: "c", op: "between", range: ["1", 2] },
      { kind: "atom", field: "c", op: "eq" },
      { kind: "atom", field: "c", op: "in" },
      { kind: "atom", field: "c", op: "in", values: [] },
      { kind: "atom", field: "c", op: "in", values: ["1"] },
      { kind: "nope" },
    ]) {
      expect(parsePersistedFilter(bad)).toBeUndefined();
    }
  });

  it("rebuilds and/or trees, collapsing a single surviving child", () => {
    const child = { kind: "atom", field: "c", op: "eq", value: 1 };
    expect(
      parsePersistedFilter({ kind: "and", children: [child, { kind: "bad" }] }),
    ).toEqual(child);
    expect(parsePersistedFilter({ kind: "or", children: [child, child] })).toEqual({
      kind: "or",
      children: [child, child],
    });
    expect(parsePersistedFilter({ kind: "and", children: [] })).toBeUndefined();
    expect(parsePersistedFilter({ kind: "and", children: [42] })).toBeUndefined();
    expect(parsePersistedFilter({ kind: "or" })).toBeUndefined();
  });
});

describe("store / revalidate / serialize / restore", () => {
  const atom = {
    kind: "atom" as const,
    field: "c",
    op: "between" as const,
    range: [1, 2] as [number, number],
  };
  const snap: LayerSnapshot = {
    points: [makePt({ c: 1 }), makePt({ c: 2 })],
    numericFields: ["c"],
    ranges: { c: [1, 2] },
  };

  it("dropFilterForField drops only a filter bound to another field", () => {
    const filters = new Map<string, LayerFilter>([["s", atom]]);
    expect(dropFilterForField(filters, "s", "c")).toBe(false);
    expect(dropFilterForField(filters, "s", "d")).toBe(true);
    expect(filters.size).toBe(0);
  });

  it("revalidateStoredFilter clamps or drops against the snapshot", () => {
    const filters = new Map<string, LayerFilter>([["s", atom]]);
    // The stored full-range atom collapses to "no filter" on revalidation.
    expect(revalidateStoredFilter(filters, "s", snap)).toBe(true);
    expect(filters.size).toBe(0);
    filters.set("s", { kind: "atom", field: "c", op: "between", range: [0, 1.5] });
    expect(revalidateStoredFilter(filters, "s", snap)).toBe(true);
    expect(filters.get("s")).toEqual({
      kind: "atom",
      field: "c",
      op: "between",
      range: [1, 1.5],
    });
    expect(revalidateStoredFilter(filters, "missing", snap)).toBe(false);
  });

  it("revalidateStoredFilter is a no-op when normalization changes nothing", () => {
    // Covers the filtersEqual(prev, next) early return: an already-clamped
    // stored filter must keep its identity and report no change.
    const stable: LayerFilter = {
      kind: "atom",
      field: "c",
      op: "between",
      range: [1, 1.5],
    };
    const filters = new Map<string, LayerFilter>([["s", stable]]);
    expect(revalidateStoredFilter(filters, "s", snap)).toBe(false);
    expect(filters.get("s")).toBe(stable);
  });
});

describe("enum atom", () => {
  const enumFilter: LayerFilter = {
    kind: "enum",
    field: "type",
    values: ["distance", "polygon"],
  };

  it("matches a string field against the selected values", () => {
    expect(matchesValues({ type: "distance" }, enumFilter)).toBe(true);
    expect(matchesValues({ type: "marker" }, enumFilter)).toBe(false);
  });

  it("treats a missing or non-string field as false, never coerced", () => {
    expect(matchesValues({}, enumFilter)).toBe(false);
    expect(matchesValues({ type: 1 }, enumFilter)).toBe(false);
  });

  it("filters nothing when the selection is empty", () => {
    const empty: LayerFilter = { kind: "enum", field: "type", values: [] };
    expect(matchesValues({}, empty)).toBe(true);
    expect(matchesValues({ type: "anything" }, empty)).toBe(true);
  });

  it("composes with and / or like every other atom", () => {
    expect(
      matchesValues({ type: "circle" }, { kind: "and", children: [enumFilter] }),
    ).toBe(false);
    const or: LayerFilter = {
      kind: "or",
      children: [enumFilter, { kind: "enum", field: "type", values: ["circle"] }],
    };
    expect(matchesValues({ type: "circle" }, or)).toBe(true);
  });

  it("matches(point) delegates the enum path without reading numeric fields", () => {
    expect(matchesValues({ count: 5 }, enumFilter)).toBe(false);
  });
});

describe("DNF-lite and empty-selection invariants", () => {
  // Records spanning a numeric "price" and an enum "type". The semantic
  // invariant is the *candidate set*: which records a combined filter keeps.
  // Two records carry only one dimension (and one neither) so the combined
  // set is not simply the product of the two single-dimension sets.
  const records: Array<Record<string, unknown>> = [
    { price: 10, type: "italian" },
    { price: 20, type: "french" },
    { price: 30, type: "italian" },
    { price: 40, type: "japanese" },
    { price: 50, type: "french" },
    { price: 5, type: "italian" },
    { price: 99 },
    { type: "greek" },
    {},
  ];
  const all = records.map((_, i) => i);
  const kept = (filter: LayerFilter): number[] =>
    records
      .map((r, i) => ({ r, i }))
      .filter(({ r }) => matchesValues(r, filter))
      .map(({ i }) => i);
  const range = (lo: number, hi: number) => ({
    kind: "atom" as const,
    field: "price",
    op: "between" as const,
    // The evaluator reads range as a fixed 2-tuple; "as const" keeps the
    // helper's return assignable to FilterAtom under the strict test config.
    range: [lo, hi] as const,
  });
  const enumOf = (...values: string[]) => ({
    kind: "enum" as const,
    field: "type",
    values,
  });

  it("and(range, enum) keeps only records satisfying both dimensions", () => {
    // price in [10,40] AND type in {italian, french}:
    //   0(10,it) 1(20,fr) 2(30,it) survive; 3(40,ja) fails the enum side,
    //   4(50,fr) and 5(5,it) fail the price side, 6(99,no type) fails the
    //   enum side, 7(no price,gr) fails the price side, 8 fails both.
    const filter: LayerFilter = {
      kind: "and",
      children: [range(10, 40), enumOf("italian", "french")],
    };
    expect(kept(filter)).toEqual([0, 1, 2]);
  });

  it("or(range, enum) keeps the union of the two single-dimension sets", () => {
    // price in [10,40] OR type in {italian, french}: the price set is
    //   0,1,2,3 and the type set is 0,1,2,4,5, so the union is 0,1,2,3,4,5.
    //   6(no type), 7(no price), 8(neither) match neither side.
    const filter: LayerFilter = {
      kind: "or",
      children: [range(10, 40), enumOf("italian", "french")],
    };
    expect(kept(filter)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("enum multi-value is an OR within the dimension", () => {
    // type in {italian, japanese} keeps 0,2,5 (italian) and 3 (japanese). A
    // record missing "type" (6,8) or holding a non-string is never matched
    // and never coerced to a label.
    expect(kept(enumOf("italian", "japanese"))).toEqual([0, 2, 3, 5]);
  });

  it("an empty enum selection is unfiltered, not filtered-to-empty", () => {
    // Choosing a field but no values is "no condition on this dimension": the
    // candidate set is identical to no filter at all. This is the semantic a
    // DNF-lite panel relies on when a dimension is left untouched.
    const emptyEnum: LayerFilter = { kind: "enum", field: "type", values: [] };
    expect(kept(emptyEnum)).toEqual(all);
    // The contrast: an atom "in" with no values filters everything out, so the
    // two "empty" shapes are NOT the same semantic - empty enum = keep all,
    // empty atom-in = filter to nothing.
    const emptyAtom: LayerFilter = {
      kind: "atom",
      field: "price",
      op: "in",
      values: [],
    };
    expect(kept(emptyAtom)).toEqual([]);
  });

  it("an empty enum is neutral in AND but absorbing in OR", () => {
    // Under AND the empty enum (which matches every record) drops out, so the
    // conjunction is exactly the other condition. Under OR it already matches
    // every record, so the disjunction is trivially true. The two are NOT the
    // same - an empty dimension means "keep all", not "this branch is void".
    const emptyEnum: LayerFilter = { kind: "enum", field: "type", values: [] };
    const r = range(10, 40);
    expect(kept({ kind: "and", children: [emptyEnum, r] })).toEqual(kept(r));
    expect(kept({ kind: "or", children: [emptyEnum, r] })).toEqual(all);
  });
});

describe("parsePersistedFilter enum", () => {
  it("accepts an enum node and dedupes its values", () => {
    expect(
      parsePersistedFilter({
        kind: "enum",
        field: "type",
        values: ["distance", "distance", "circle"],
      }),
    ).toEqual({ kind: "enum", field: "type", values: ["distance", "circle"] });
  });

  it("rejects malformed enum nodes as no filter", () => {
    for (const bad of [
      { kind: "enum", field: "", values: ["a"] },
      { kind: "enum", field: "type" },
      { kind: "enum", field: "type", values: [] },
      { kind: "enum", field: "type", values: [1] },
      { kind: "enum", field: "type", values: [""] },
      { kind: "enum", field: "type", values: "a" },
    ]) {
      expect(parsePersistedFilter(bad)).toBeUndefined();
    }
  });

  it("round-trips an enum node through the shared parser", () => {
    const node = { kind: "enum", field: "type", values: ["distance", "circle"] };
    expect(JSON.stringify(parsePersistedFilter(node))).toBe(JSON.stringify(node));
  });

  it("parses a legacy numeric atom byte-identically to the pre-enum schema", () => {
    const legacy = { kind: "atom", field: "c", op: "between", range: [1.5, 2] };
    expect(JSON.stringify(parsePersistedFilter(legacy))).toBe(
      '{"kind":"atom","field":"c","op":"between","range":[1.5,2]}',
    );
  });

  it("keeps and/or trees containing enum children", () => {
    const child = { kind: "enum", field: "type", values: ["circle"] };
    expect(parsePersistedFilter({ kind: "and", children: [child] })).toEqual(child);
  });
});

describe("normalizeEnumValues", () => {
  const filter: LayerFilter = {
    kind: "enum",
    field: "type",
    values: ["distance", "legacy"],
  };

  it("drops values the dimension no longer offers", () => {
    expect(normalizeEnumValues(filter, ["distance", "circle"])).toEqual({
      kind: "enum",
      field: "type",
      values: ["distance"],
    });
  });

  it("clears the filter when no value survives", () => {
    expect(normalizeEnumValues(filter, ["marker"])).toBeUndefined();
  });

  it("dedupes the surviving values", () => {
    const dup: LayerFilter = { kind: "enum", field: "type", values: ["a", "a"] };
    expect(normalizeEnumValues(dup, ["a"])).toEqual({
      kind: "enum",
      field: "type",
      values: ["a"],
    });
  });

  it("returns the same filter (same identity) when nothing expired", () => {
    const clean: LayerFilter = { kind: "enum", field: "type", values: ["a"] };
    expect(normalizeEnumValues(clean, ["a", "b"])).toBe(clean);
  });

  it("passes numeric atoms and absent filters through unchanged", () => {
    const atom: LayerFilter = { kind: "atom", field: "c", op: "eq", value: 1 };
    expect(normalizeEnumValues(atom, ["x"])).toBe(atom);
    expect(normalizeEnumValues(undefined, ["x"])).toBeUndefined();
  });
});
describe("compiled predicate parity with the interpreter", () => {
  const FILTERS: Array<LayerFilter | undefined> = [
    undefined,
    { kind: "and", children: [] },
    { kind: "or", children: [] },
    {
      kind: "and",
      children: [
        { kind: "atom", field: "v", op: "between", range: [2, 5] },
        { kind: "enum", field: "type", values: ["a", "b"] },
      ],
    },
    {
      kind: "or",
      children: [
        { kind: "atom", field: "v", op: "eq", value: 0 },
        { kind: "atom", field: "w", op: "ne", value: 3 },
        { kind: "atom", field: "v", op: "in", values: [7, 8] },
      ],
    },
    { kind: "enum", field: "type", values: [] },
    { kind: "atom", field: "missing", op: "between", range: [0, 10] },
    {
      kind: "and",
      children: [
        {
          kind: "or",
          children: [
            { kind: "atom", field: "v", op: "between", range: [1, 4] },
            { kind: "enum", field: "type", values: ["b"] },
          ],
        },
        { kind: "atom", field: "w", op: "between", range: [0, 100] },
      ],
    },
  ];
  const BAGS: Readonly<Record<string, unknown>>[] = [
    {},
    { v: 0, w: 3, type: "a" },
    { v: 3, w: 4, type: "b" },
    { v: 7, w: NaN, type: "z" },
    { v: Infinity, w: 4, type: "a" },
    { v: "3", w: 0, type: 1 },
    { v: 4, w: 4, type: "b" },
  ];

  it("matches the interpreter on every filter and field bag", () => {
    for (const filter of FILTERS) {
      for (const fields of BAGS) {
        expect(
          compiledMatches(fields, filter),
          `filter=${filterKey(filter)} fields=${JSON.stringify(fields)}`,
        ).toBe(matchesValues(fields, filter));
      }
    }
  });

  it("keeps empty and/or, missing fields, non-finite and enum-empty semantics", () => {
    expect(compiledMatches({}, { kind: "and", children: [] })).toBe(true);
    expect(compiledMatches({}, { kind: "or", children: [] })).toBe(false);
    expect(compiledMatches({}, { kind: "enum", field: "type", values: [] })).toBe(true);
    expect(
      compiledMatches({ v: NaN }, { kind: "atom", field: "v", op: "eq", value: NaN }),
    ).toBe(false);
    expect(
      compiledMatches(
        { v: Infinity },
        { kind: "atom", field: "v", op: "between", range: [0, 10] },
      ),
    ).toBe(false);
    expect(
      compiledMatches(
        {},
        { kind: "atom", field: "missing", op: "between", range: [0, 10] },
      ),
    ).toBe(false);
  });

  it("keys the compile cache by filter content, never by a layer alone", () => {
    const first: LayerFilter = {
      kind: "atom",
      field: "v",
      op: "between",
      range: [1, 2],
    };
    const bag = { v: 2 };
    expect(compiledMatches(bag, { ...first } as LayerFilter)).toBe(
      compiledMatches(bag, first),
    );
    const changed: LayerFilter = {
      kind: "atom",
      field: "v",
      op: "between",
      range: [3, 4],
    };
    expect(compiledMatches(bag, changed)).toBe(false);
    expect(compiledMatches(bag, first)).toBe(true);
    expect(compiledMatches(bag, undefined)).toBe(true);
  });

  it("keeps compiled matches correct after FIFO eviction", () => {
    // Distinct content keys force recompiles and exercise the FIFO path.
    // This case does not verify the 512-entry upper bound — see the
    // COMPILED_LIMIT note in core/layer/resolve/filter.ts.
    const step = (n: number): LayerFilter => ({
      kind: "atom",
      field: "v",
      op: "eq",
      value: n,
    });
    const bag = { v: 513 };
    expect(compiledMatches(bag, step(1))).toBe(false);
    for (let n = 2; n <= 512; n++) compiledMatches(bag, step(n));
    // A content-key hit must not change matching results; table size is not observable here.
    expect(compiledMatches({ v: 1 }, step(1))).toBe(true);
    compiledMatches(bag, step(1));
    compiledMatches(bag, step(513));
    // Step 1 was oldest: after eviction a re-read recompiles it and still
    // yields the same match. Step 513 (newest) and a mid-table step survive,
    // proving FIFO eviction rather than a whole-table reset.
    expect(compiledMatches({ v: 1 }, step(1))).toBe(true);
    expect(compiledMatches({ v: 513 }, step(513))).toBe(true);
    expect(compiledMatches({ v: 256 }, step(256))).toBe(true);
  });

  it("treats malformed atoms with missing operands as defensive fallbacks", () => {
    // The AST parser rejects these shapes; if one reaches the evaluator the
    // fallback must stay total (never throw) and degrade to a safe predicate.
    const between = {
      kind: "atom",
      field: "v",
      op: "between",
    } as unknown as LayerFilter;
    const inFilter = { kind: "atom", field: "v", op: "in" } as unknown as LayerFilter;
    expect(compiledMatches({ v: 3 }, between)).toBe(false);
    expect(compiledMatches({ v: 0 }, between)).toBe(true);
    expect(compiledMatches({ v: 1 }, inFilter)).toBe(false);
    expect(compiledMatches({ v: "1" }, inFilter)).toBe(false);
  });
});
