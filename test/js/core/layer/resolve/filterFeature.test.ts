// Unit tests for core/layer/resolve/filterFeature — the generic data-layer filter
// snapshot builder + hidden-set computation.
//
// The filter contract (per the generic-layer-filter design):
//  ① Field domain: finite number → numeric; non-empty string → enum; boolean
//     → enum ("true"/"false" labels, bag holds the RAW boolean); null / object
//     / array / NaN / ±Infinity / undefined → key omitted from the bag, the
//     feature still counts toward total.
//  ② total = all geometry leaf (Polygon/Polyline/getLatLng-capability leaf,
//     skip isLabel, ignore properties); filterable feature = subset (≥1 field).
//  ③ no properties → in total, not filterable; has properties but only
//     non-filterable values → in total, not filterable.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type LayerFilter,
  type LayerFilterFeatures,
  booleanEnumLabel,
  buildFilterFeatures,
  featuresToDimensions,
  filterLeafSet,
  invalidateFilterLeafSet,
  isFilterableValue,
} from "#core/layer/index.js";

// Minimal Leaflet classes for the `instanceof` checks in the builder. The
// base setup does not install these, so this file brings its own stubs.
class Polygon {}

class Polyline {}

class CircleMarker {}

class Marker {}

beforeEach(() => {
  window.L.Polygon = Polygon;
  window.L.Polyline = Polyline;
  window.L.CircleMarker = CircleMarker;
  window.L.Marker = Marker;
  let id = 0;
  window.L.stamp = vi.fn(() => ++id);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// A leaf face carrying exactly what the builder probes: instanceof for
// path families, getLatLng capability for points, feature/isLabel reads.
type LeafFace = L.Layer & {
  feature?: { properties: Record<string, unknown> };
  isLabel?: boolean;
  getLatLng?: () => { lat: number; lng: number };
};

// A Leaflet-style container that walkLeaf can descend into.
const group = (...children: LeafFace[]) => ({
  eachLayer: (fn: (l: unknown) => void) => children.forEach(fn),
});

type Kind = "polygon" | "polyline" | "circle" | "marker";
const makeLeaf = (
  kind: Kind,
  props?: Record<string, unknown>,
  isLabel?: boolean,
): LeafFace => {
  const cls =
    kind === "polygon"
      ? Polygon
      : kind === "polyline"
        ? Polyline
        : kind === "circle"
          ? CircleMarker
          : Marker;
  const leaf = new cls() as LeafFace;
  if (kind === "circle" || kind === "marker") {
    leaf.getLatLng = () => ({ lat: 0, lng: 0 });
  }
  if (props !== undefined) leaf.feature = { properties: props };
  if (isLabel) leaf.isLabel = true;
  return leaf;
};

describe("buildFilterFeatures — walk, geometry types, total", () => {
  it("collects every geometry leaf and counts total in walk order", () => {
    const a = makeLeaf("polygon", { name: "a", count: 1 });
    const b = makeLeaf("marker", { name: "b", count: 2 });
    const c = makeLeaf("polyline", { name: "c", count: 3 });
    const d = makeLeaf("circle", { name: "d", count: 4 });
    const feat = buildFilterFeatures(group(a, b, c, d));
    expect(feat.total).toBe(4);
    expect(feat.features).toHaveLength(4);
    expect(feat.features.map(f => f.leaf)).toEqual([a, b, c, d]);
  });

  it("skips isLabel leaves and non-geometry leaves", () => {
    const labelled = makeLeaf("marker", { count: 1 }, true);
    const nonGeom = { getLatLngs: () => [] };
    const a = makeLeaf("marker", { count: 1 });
    const feat = buildFilterFeatures(group(labelled, nonGeom, a));
    expect(feat.total).toBe(1);
    expect(feat.features).toHaveLength(1);
  });

  it("counts a plain Marker without feature in total but with empty fields", () => {
    const bare = makeLeaf("marker");
    const feat = buildFilterFeatures(group(bare));
    expect(feat.total).toBe(1);
    expect(feat.features[0].fields).toEqual({});
  });

  it("counts a custom getLatLng leaf by capability, matching the panel census", () => {
    // The shared geometry predicate is getLatLng capability, not a class list:
    // a third-party point leaf without `.feature` is still data geometry, so
    // the filter total agrees with countFeatureGeometry.
    const custom: LeafFace = {
      getLatLng: () => ({ lat: 1, lng: 2 }),
    } as LeafFace;
    const feat = buildFilterFeatures(group(custom));
    expect(feat.total).toBe(1);
    expect(feat.features[0].leaf).toBe(custom);
    expect(feat.features[0].fields).toEqual({});
  });

  it("dedupes by stamp — the same object twice yields one feature", () => {
    const original = makeLeaf("marker", { count: 1 });
    window.L.stamp = vi.fn(() => "same-id");
    const feat = buildFilterFeatures(group(original, original));
    expect(feat.total).toBe(1);
  });
});

describe("buildFilterFeatures — field domain", () => {
  it("collects finite numbers into numericFields/ranges", () => {
    const a = makeLeaf("marker", { score: 10 });
    const b = makeLeaf("marker", { score: 30 });
    const feat = buildFilterFeatures(group(a, b));
    expect(feat.numericFields).toEqual(["score"]);
    expect(feat.ranges.score).toEqual([10, 30]);
    expect(feat.features[0].fields.score).toBe(10);
    expect(feat.features[1].fields.score).toBe(30);
  });

  it("keeps a string field named like an Object.prototype member", () => {
    // GeoJSON property names are external. The enum dictionary is a plain
    // object, so "constructor" resolved to Object.prototype's constructor and
    // the builder called .add on it.
    const leaf = makeLeaf("marker", { constructor: "c", toString: "t" });
    const feat = buildFilterFeatures(group(leaf));
    expect(feat.features[0].fields.constructor).toBe("c");
    expect(feat.features[0].fields.toString).toBe("t");
    expect(feat.enumFields).toEqual(["constructor", "toString"]);
    expect(feat.enumValues.constructor).toEqual(["c"]);
    expect(feat.enumValues.toString).toEqual(["t"]);
  });

  it("keeps a numeric field named like an Object.prototype member", () => {
    // Same root in the range dictionary: the inherited member was truthy, so
    // the first value was never recorded as a range.
    const a = makeLeaf("marker", { constructor: 5 });
    const b = makeLeaf("marker", { constructor: 9 });
    const feat = buildFilterFeatures(group(a, b));
    expect(feat.numericFields).toEqual(["constructor"]);
    expect(feat.ranges.constructor).toEqual([5, 9]);
  });

  it("keeps a boolean field named like an Object.prototype member", () => {
    const leaf = makeLeaf("marker", { valueOf: true });
    const feat = buildFilterFeatures(group(leaf));
    expect(feat.enumFields).toEqual(["valueOf"]);
    expect(feat.enumValues.valueOf).toEqual([
      booleanEnumLabel(true),
      booleanEnumLabel(false),
    ]);
  });

  it("shrinks the range when a later value is below the running minimum", () => {
    // A value below the running minimum rewrites the range low edge.
    const a = makeLeaf("marker", { score: 30 });
    const b = makeLeaf("marker", { score: 10 });
    const feat = buildFilterFeatures(group(a, b));
    expect(feat.ranges.score).toEqual([10, 30]);
  });

  it("excludes NaN / ±Infinity from numeric fields; a numeric-looking string is enum", () => {
    const a = makeLeaf("marker", { ok: 5, bad: Number.NaN, inf: Infinity, str: "5" });
    const feat = buildFilterFeatures(group(a));
    // NaN / ±Infinity never reach a numeric field; "5" is a string → enum.
    expect(feat.numericFields).toEqual(["ok"]);
    expect(feat.enumFields).toEqual(["str"]);
    expect(feat.features[0].fields).toEqual({ ok: 5, str: "5" });
  });

  it("collects non-empty strings into enumFields and stores raw strings", () => {
    const a = makeLeaf("marker", { kind: "x" });
    const b = makeLeaf("marker", { kind: "y" });
    const feat = buildFilterFeatures(group(a, b));
    expect(feat.enumFields).toEqual(["kind"]);
    expect(feat.enumValues.kind).toEqual(["x", "y"]);
    expect(feat.features[0].fields.kind).toBe("x");
    expect(feat.features[1].fields.kind).toBe("y");
  });

  it("enum-izes boolean: labels true/false, bag holds the raw boolean", () => {
    const a = makeLeaf("marker", { flag: true });
    const feat = buildFilterFeatures(group(a));
    expect(feat.enumFields).toEqual(["flag"]);
    expect(feat.enumValues.flag).toEqual([
      booleanEnumLabel(true),
      booleanEnumLabel(false),
    ]);
    expect(feat.features[0].fields.flag).toBe(true);
  });

  it("omits null from the bag but keeps the feature in total", () => {
    const a = makeLeaf("marker", { score: null, name: "x" });
    const feat = buildFilterFeatures(group(a));
    expect(feat.total).toBe(1);
    expect(feat.features[0].fields).toEqual({ name: "x" });
    expect(feat.numericFields).toEqual([]);
  });

  it("omits object / array / undefined from the bag but keeps the feature", () => {
    const a = makeLeaf("marker", { obj: { a: 1 }, arr: [1, 2], undef: undefined });
    const feat = buildFilterFeatures(group(a));
    expect(feat.total).toBe(1);
    expect(feat.features[0].fields).toEqual({});
    expect(feat.numericFields).toEqual([]);
    expect(feat.enumFields).toEqual([]);
  });

  it("fixes a field's kind by first value; a later different type is omitted", () => {
    const a = makeLeaf("marker", { score: 10 });
    const b = makeLeaf("marker", { score: "ten" });
    const feat = buildFilterFeatures(group(a, b));
    expect(feat.numericFields).toEqual(["score"]);
    expect(feat.features[1].fields).toEqual({}); // "ten" omitted (mixed type)
  });

  it("keeps a numeric value inside the established range unchanged", () => {
    // A value inside [min, max] takes neither range rewrite branch — the
    // running extents are unchanged (the else-if false branches).
    const a = makeLeaf("marker", { score: 10 });
    const b = makeLeaf("marker", { score: 30 });
    const c = makeLeaf("marker", { score: 20 });
    const feat = buildFilterFeatures(group(a, b, c));
    expect(feat.ranges.score).toEqual([10, 30]);
    expect(feat.features[2].fields.score).toBe(20);
  });

  it("omits a later non-string from a string-typed field", () => {
    // The string domain is fixed by the first value; a later number is not a
    // string, so it is omitted from the bag (it cannot match an enum filter).
    const a = makeLeaf("marker", { kind: "x" });
    const b = makeLeaf("marker", { kind: 5 });
    const feat = buildFilterFeatures(group(a, b));
    expect(feat.enumFields).toEqual(["kind"]);
    expect(feat.enumValues.kind).toEqual(["x"]);
    expect(feat.features[1].fields).toEqual({}); // 5 omitted (mixed type)
  });

  it("omits a later non-boolean from a boolean field and reuses the enum set", () => {
    // Two booleans share one enum set; a later non-boolean is omitted. The
    // boolean branch keeps the RAW boolean in the bag, never a string.
    const a = makeLeaf("marker", { flag: true });
    const b = makeLeaf("marker", { flag: false });
    const c = makeLeaf("marker", { flag: "yes" });
    const feat = buildFilterFeatures(group(a, b, c));
    expect(feat.enumFields).toEqual(["flag"]);
    expect(feat.enumValues.flag).toEqual([
      booleanEnumLabel(true),
      booleanEnumLabel(false),
    ]);
    expect(feat.features[0].fields.flag).toBe(true);
    expect(feat.features[1].fields.flag).toBe(false);
    expect(feat.features[2].fields).toEqual({}); // "yes" omitted (mixed type)
  });
});

describe("buildFilterFeatures — total vs filterable", () => {
  it("a leaf with only non-filterable values is in total but not filterable", () => {
    const a = makeLeaf("marker", { score: null });
    const feat = buildFilterFeatures(group(a));
    expect(feat.total).toBe(1);
    expect(feat.features[0].fields).toEqual({});
    expect(feat.numericFields).toEqual([]);
  });
});

describe("filterLeafSet — hidden set", () => {
  it("hides nothing when the filter is absent", () => {
    const a = makeLeaf("marker", { score: 10 });
    const feat = buildFilterFeatures(group(a));
    const hidden = filterLeafSet(feat.features, undefined);
    expect(hidden.has(a)).toBe(false);
  });

  it("hides leaves outside a numeric range", () => {
    const a = makeLeaf("marker", { score: 10 });
    const b = makeLeaf("marker", { score: 30 });
    const c = makeLeaf("marker", { score: 50 });
    const feat = buildFilterFeatures(group(a, b, c));
    const hidden = filterLeafSet(feat.features, {
      kind: "atom",
      field: "score",
      op: "between",
      range: [20, 40],
    });
    expect(hidden.has(a)).toBe(true);
    expect(hidden.has(b)).toBe(false);
    expect(hidden.has(c)).toBe(true);
  });

  it("filters a boolean field through its enum option", () => {
    const on = makeLeaf("marker", { flag: true });
    const off = makeLeaf("marker", { flag: false });
    const feat = buildFilterFeatures(group(on, off));
    // The panel offers the labels, the bag keeps the raw boolean.
    expect(feat.enumFields).toContain("flag");
    expect(feat.enumValues.flag).toEqual([
      booleanEnumLabel(true),
      booleanEnumLabel(false),
    ]);
    const hidden = filterLeafSet(feat.features, {
      kind: "enum",
      field: "flag",
      values: ["true"],
    });
    expect(hidden.has(off)).toBe(true);
    expect(hidden.has(on)).toBe(false);
  });

  it("hides a non-filterable leaf (empty bag) when a filter is active", () => {
    const bare = makeLeaf("marker");
    const a = makeLeaf("marker", { score: 10 });
    const feat = buildFilterFeatures(group(bare, a));
    const hidden = filterLeafSet(feat.features, {
      kind: "atom",
      field: "score",
      op: "between",
      range: [0, 100],
    });
    expect(hidden.has(bare)).toBe(true); // empty bag → hidden when filtered
    expect(hidden.has(a)).toBe(false);
  });

  it("matches an enum filter on a string field", () => {
    const a = makeLeaf("marker", { kind: "x" });
    const b = makeLeaf("marker", { kind: "y" });
    const feat = buildFilterFeatures(group(a, b));
    const hidden = filterLeafSet(feat.features, {
      kind: "enum",
      field: "kind",
      values: ["x"],
    });
    expect(hidden.has(a)).toBe(false);
    expect(hidden.has(b)).toBe(true);
  });
});

describe("internal keys (__-prefixed)", () => {
  it("omits __folium_color from the field bag even though it is a non-empty string", () => {
    // folium/geopandas render-state keys must stay out of the filter panel's
    // field domain: __folium_color is a #hex string, which the non-empty-string
    // categorical rule alone would accept. The value stays on the leaf (the
    // author-fill read still needs it); it is only hidden from the bag.
    const a = makeLeaf("polygon", { kind: "park", __folium_color: "#22a06b" });
    const feat = buildFilterFeatures(group(a));
    expect(Object.keys(feat.features[0].fields)).toEqual(["kind"]);
  });

  it("omits every __-prefixed key (geopandas __id / __geojson_properties)", () => {
    const a = makeLeaf("polygon", {
      name: "a",
      __id: "x",
      __geojson_properties: "y",
    });
    const feat = buildFilterFeatures(group(a));
    expect(Object.keys(feat.features[0].fields)).toEqual(["name"]);
  });

  it("a leaf carrying only __-prefixed keys is in total but not filterable", () => {
    // Same shape as "no feature / only non-filterable values": the leaf counts
    // toward total and appears in features with an empty bag, so it is hidden
    // when a filter is active (empty bag → matchesValues false) and visible
    // when no filter. It is never offered as a column.
    const internal = makeLeaf("polygon", { __folium_color: "#22a06b" });
    const feat = buildFilterFeatures(group(internal));
    expect(feat.total).toBe(1);
    expect(feat.features).toHaveLength(1);
    expect(feat.features[0].fields).toEqual({});
  });
});

describe("isFilterableValue — one value domain for the probe and the full builder", () => {
  it("accepts exactly finite numbers, non-empty strings and booleans", () => {
    for (const raw of [0, -1.5, Number.MAX_SAFE_INTEGER, "", "x", false, true]) {
      expect(isFilterableValue(raw), String(raw)).toBe(raw !== "");
    }
    for (const raw of [NaN, Infinity, -Infinity, null, undefined, {}, [], () => 0]) {
      expect(isFilterableValue(raw)).toBe(false);
    }
  });

  it("leaves field-name policy to the caller (an internal key is still a value)", () => {
    expect(isFilterableValue("__folium_color")).toBe(true);
    const internal = makeLeaf("polygon", { __folium_color: "#22a06b" });
    expect(buildFilterFeatures(group(internal)).features[0].fields).toEqual({});
  });
});

describe("filterLeafSet memo", () => {
  const filter: LayerFilter = {
    kind: "atom",
    field: "score",
    op: "between",
    range: [20, 40],
  };

  it("returns the identical Set for repeated (features, filterKey, revision)", () => {
    const a = makeLeaf("marker", { score: 10 });
    const b = makeLeaf("marker", { score: 30 });
    const features = buildFilterFeatures(group(a, b)).features;
    const opts = { revision: 0 };
    const first = filterLeafSet(features, filter, opts);
    const second = filterLeafSet(features, { ...filter }, opts);
    expect(second).toBe(first);
    expect([...first]).toEqual([a]);
  });

  it("misses when the filter content changes on the same features", () => {
    const a = makeLeaf("marker", { score: 10 });
    const features = buildFilterFeatures(group(a)).features;
    const first = filterLeafSet(features, filter, { revision: 0 });
    const changed: LayerFilter = { ...filter, range: [0, 100] };
    const second = filterLeafSet(features, changed, { revision: 0 });
    expect(second).not.toBe(first);
    expect(second.has(a)).toBe(false);
  });

  it("misses when the content revision moves", () => {
    const a = makeLeaf("marker", { score: 10 });
    const features = buildFilterFeatures(group(a)).features;
    const first = filterLeafSet(features, filter, { revision: 0 });
    const second = filterLeafSet(features, filter, { revision: 1 });
    expect(second).not.toBe(first);
  });

  it("the single invalidate funnel forces a recompute", () => {
    const a = makeLeaf("marker", { score: 10 });
    const features = buildFilterFeatures(group(a)).features;
    const first = filterLeafSet(features, filter, { revision: 0 });
    invalidateFilterLeafSet(features);
    const second = filterLeafSet(features, filter, { revision: 0 });
    expect(second).not.toBe(first);
    expect([...second]).toEqual([...first]);
  });
});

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
        isMulti: true,
        isTruncated: false,
      },
      {
        kind: "enum",
        field: "flag",
        options: [
          { value: "true", label: "true" },
          { value: "false", label: "false" },
        ],
        isMulti: true,
        isTruncated: false,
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
      isMulti: true,
      isTruncated: true,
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
