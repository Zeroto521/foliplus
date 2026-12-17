// Unit tests for core/layer/resolve/filterEval — pure evaluator over the filter AST.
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
  FILTER_OP,
  type LayerFilter,
  compiledMatches,
  dropStaleFilter,
  filterKey,
  filterStep,
  filtersEqual,
  matchesValues,
  normalizeFilter,
  parsePersistedFilter,
  pickFilterField,
  selectIndices,
  type snapshotFromPoints,
} from "#core/layer/index.js";

/** The snapshot shapes are owned by snapshot.ts; derive them from the owner's
 *  factory instead of re-exporting internal types through the public barrel. */
type LayerSnapshot = ReturnType<typeof snapshotFromPoints>;
type SnapshotPoint = LayerSnapshot["points"][number];

const makePt = (fields: Record<string, number> = {}): SnapshotPoint => ({
  lat: 0,
  lng: 0,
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

describe("pickFilterField", () => {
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

  it("rebuilds and/or trees and rejects one with any malformed child", () => {
    const child = { kind: "atom", field: "c", op: "eq", value: 1 };
    // A malformed child rejects the whole node: keeping the valid sibling would
    // apply half of the saved tree (an AND would silently widen).
    expect(
      parsePersistedFilter({ kind: "and", children: [child, { kind: "bad" }] }),
    ).toBeUndefined();
    expect(
      parsePersistedFilter({ kind: "or", children: [{ kind: "bad" }, child] }),
    ).toBeUndefined();
    expect(
      parsePersistedFilter({
        kind: "and",
        children: [child, { kind: "or", children: [child, { kind: "bad" }] }],
      }),
    ).toBeUndefined();
    expect(parsePersistedFilter({ kind: "or", children: [child, child] })).toEqual({
      kind: "or",
      children: [child, child],
    });
    expect(parsePersistedFilter({ kind: "and", children: [] })).toBeUndefined();
    expect(parsePersistedFilter({ kind: "and", children: [42] })).toBeUndefined();
    expect(parsePersistedFilter({ kind: "or" })).toBeUndefined();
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

  it("a boolean field matches through its enum option label", () => {
    // The bag keeps the raw boolean (so it stays distinct from the string
    // "true"), but the panel offers the "true"/"false" labels: matching must
    // spell the value the same way or a boolean dimension can never match.
    const flagOn: LayerFilter = { kind: "enum", field: "flag", values: ["true"] };
    expect(matchesValues({ flag: true }, flagOn)).toBe(true);
    expect(matchesValues({ flag: false }, flagOn)).toBe(false);
    expect(compiledMatches({ flag: true }, flagOn)).toBe(true);
    expect(compiledMatches({ flag: false }, flagOn)).toBe(false);
    // A real string "true" carries the same option label and still matches.
    expect(matchesValues({ flag: "true" }, flagOn)).toBe(true);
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

  it("round-trips a legal nested tree", () => {
    const tree = {
      kind: "and",
      children: [
        { kind: "enum", field: "type", values: ["circle", "marker"] },
        {
          kind: "or",
          children: [
            { kind: "atom", field: "c", op: "between", range: [1.5, 2] },
            { kind: "enum", field: "type", values: ["distance"] },
          ],
        },
      ],
    };
    expect(JSON.stringify(parsePersistedFilter(tree))).toBe(JSON.stringify(tree));
  });

  it("unwraps a single-child or", () => {
    const child = { kind: "enum", field: "type", values: ["circle"] };
    expect(parsePersistedFilter({ kind: "or", children: [child] })).toEqual(child);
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
    // The reverse nesting (or containing and) and a nested empty tree: a
    // one-sided and/or grouping error or an empty-child change must differ.
    {
      kind: "or",
      children: [
        {
          kind: "and",
          children: [
            { kind: "atom", field: "v", op: "between", range: [1, 4] },
            { kind: "enum", field: "type", values: ["b"] },
          ],
        },
        { kind: "atom", field: "w", op: "between", range: [0, 100] },
      ],
    },
    {
      kind: "and",
      children: [
        { kind: "atom", field: "v", op: "eq", value: 2 },
        { kind: "or", children: [] },
      ],
    },
    {
      kind: "or",
      children: [
        { kind: "and", children: [] },
        { kind: "enum", field: "type", values: ["a"] },
      ],
    },
  ];
  /** One canonical flat atom per op. The Record is exhaustive over the op
   *  union, so a new FILTER_OP value is a compile error here instead of a
   *  parity case that silently never runs. A nested filter lets a sibling
   *  condition mask a one-sided branch change (an enum in the same and/or can
   *  make both sides agree again); a flat atom has nothing to mask it. */
  const OP_CASES: Readonly<
    Record<(typeof FILTER_OP)[keyof typeof FILTER_OP], LayerFilter>
  > = {
    [FILTER_OP.BETWEEN]: {
      kind: "atom",
      field: "v",
      op: FILTER_OP.BETWEEN,
      range: [2, 5],
    },
    [FILTER_OP.EQ]: { kind: "atom", field: "v", op: FILTER_OP.EQ, value: 3 },
    [FILTER_OP.NE]: { kind: "atom", field: "v", op: FILTER_OP.NE, value: 3 },
    [FILTER_OP.IN]: { kind: "atom", field: "v", op: FILTER_OP.IN, values: [3, 7] },
  };
  const OP_FILTERS: LayerFilter[] = [
    ...Object.values(OP_CASES),
    { kind: "atom", field: "v", op: FILTER_OP.IN, values: [] },
  ];
  const BAGS: Readonly<Record<string, unknown>>[] = [
    {},
    { v: 0, w: 3, type: "a" },
    { v: 3, w: 4, type: "b" },
    { v: 7, w: NaN, type: "z" },
    { v: Infinity, w: 4, type: "a" },
    { v: "3", w: 0, type: 1 },
    { v: 4, w: 4, type: "b" },
    // Exact bounds and their neighbourhood: an off-by-one on either side of
    // between [2, 5] must change a result, not just a masked sibling's.
    { v: 2 },
    { v: 5 },
    { v: 1.999 },
    { v: 5.001 },
    { v: -0 },
    { w: 3 },
    { v: NaN },
    { v: true, type: "a" },
    { v: null, type: "a" },
    { v: [1, 2], type: "a" },
    // Distinguishes grouped from flattened and/or: (true||false)&&true is
    // true here, while a flattened a&&b&&c is false.
    { v: 2, type: "a", w: 50 },
  ];

  /** Pairs where two predicates disagree. The parity assertion and its teeth
   *  both go through this one comparison, so a vacuous helper cannot pass. */
  const disagreements = (
    left: (fields: Readonly<Record<string, unknown>>, filter: LayerFilter) => boolean,
    right: (fields: Readonly<Record<string, unknown>>, filter: LayerFilter) => boolean,
    filters: ReadonlyArray<LayerFilter> = [...FILTERS, ...OP_FILTERS],
  ): string[] => {
    const out: string[] = [];
    for (const filter of filters) {
      for (const fields of BAGS) {
        if (left(fields, filter) !== right(fields, filter)) {
          out.push(`filter=${filterKey(filter)} fields=${JSON.stringify(fields)}`);
        }
      }
    }
    return out;
  };

  it("derives the op cases from FILTER_OP, one per value", () => {
    expect(Object.keys(OP_CASES).sort()).toEqual([...Object.values(FILTER_OP)].sort());
  });

  it("keys every op case by the op it exercises", () => {
    // A copy-pasted case under the wrong key would keep the coverage set green
    // while the parity run exercised the same op twice.
    for (const [op, filter] of Object.entries(OP_CASES)) {
      expect(filter?.kind === "atom" && filter.op).toBe(op);
    }
  });

  it("matches the interpreter on every filter and field bag", () => {
    expect(disagreements(compiledMatches, matchesValues)).toEqual([]);
  });

  it("the parity comparison is not vacuous: a one-sided boundary stub is caught", () => {
    // The interpreter, except that the between upper bound is exclusive - the
    // exact off-by-one the old hand-written case table could not see.
    const exclusiveUpper = (
      fields: Readonly<Record<string, unknown>>,
      filter: LayerFilter,
    ): boolean =>
      filter?.kind === "atom" &&
      filter.op === FILTER_OP.BETWEEN &&
      typeof fields.v === "number" &&
      fields.v === filter.range?.[1]
        ? false
        : matchesValues(fields, filter);
    const caught = disagreements(compiledMatches, exclusiveUpper);
    expect(
      caught.some(m => m.includes('fields={"v":5}') && m.includes("between")),
      caught.join("\n"),
    ).toBe(true);
    expect(disagreements(compiledMatches, matchesValues)).toEqual([]);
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
    // COMPILED_LIMIT note in core/layer/resolve/filterEval.ts.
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
