// core/layer/resolve/filterFeature — generic per-feature attribute snapshot + filter set.
//
// The generic filter for ordinary data layers (GeoJSON polygons / lines /
// circles / markers) needs a per-feature field view that the point snapshot
// (snapshot.ts) does not carry: that builder only collects consumable point
// features, while the filter must reach every geometry leaf. This module is
// the sibling builder: one pass over walkLeaf, counting every geometry leaf
// (Polygon / Polyline / any point-capability leaf, skipping isLabel — the
// exact `countFeatureGeometry` rule, read from the shared predicates in
// `../geometry.js`) for `total`, and collecting each one's feature.properties
// into a normalised attribute bag.
//
// The filter contract (per the generic-layer-filter design):
//  ① Field domain: finite number → numeric; non-empty string → enum; boolean
//     → enum ("true"/"false" labels, but the bag holds the RAW boolean so it
//     stays distinguishable from a real string "true"); null / object / array
//     / NaN / ±Infinity / undefined → the key is omitted from the bag (a
//     missing field does not match — `matchesValues` returns false), the
//     feature still counts toward total.
//  ② total vs filterable set: `total` = all geometry leaf (skip isLabel,
//     ignore properties), matching `countFeatureGeometry`; the filterable
//     feature is a SUBSET of total (≥1 filterable field). A leaf with no
//     filterable field is in total but hidden whenever a filter is active
//     (empty bag → `matchesValues` false), visible when no filter.
//  ③ Two rules: no feature.properties → geometry leaf, in total, not
//     filterable; has properties but only non-filterable values → in total,
//     not filterable.
//
// No DOM, no h3 — `filterLeafSet` is pure over { LayerFilterFeatures,
// LayerFilter }, so it is unit-testable without a browser.
import { isPathGeometryLeaf, isPointGeometryLeaf } from "../geometry.js";
import {
  FILTER_KIND,
  type FilterDimension,
  type FilterEnumDimension,
  type FilterRangeDimension,
  type LayerFilter,
} from "../model/filterAst.js";
import type { LabelAwareLayer } from "../model/layer.js";
import { walkLeaf } from "../runtime/walkLeaf.js";
import {
  booleanEnumLabel,
  compiledMatches,
  filterKey,
  filterStep,
} from "./filterEval.js";
import {
  type FeatureCarrier,
  isFiniteNumber,
  isInternalProperty,
} from "#core/value/index.js";

/** One feature leaf's normalised attribute bag. number + string + boolean
 *  (boolean is stored raw — never stringified, so bool true and string
 *  "true" stay distinct). */
type FilterFieldValue = number | string | boolean;

/** One feature leaf: the leaf plus its flat attribute bag (empty when the
 *  leaf has no filterable field — it still counts toward total). */
type FilterFeature = {
  readonly leaf: L.Layer;
  readonly fields: Readonly<Record<string, FilterFieldValue>>;
};

/** A layer's filterable attributes, read once and cached alongside the runtime
 *  row. `features` is every geometry leaf (Polygon / Polyline / point-capability
 *  leaf, isLabel skipped); a leaf is filterable exactly when its `fields` bag
 *  is non-empty. */
type LayerFilterFeatures = {
  /** Every geometry leaf, deduped by L.stamp, in walk order. */
  readonly features: ReadonlyArray<FilterFeature>;
  /** `features.length` — the row's `countFeatureGeometry` count. */
  readonly total: number;
  /** Numeric field names, first-seen order. */
  readonly numericFields: ReadonlyArray<string>;
  /** Field name → [min, max] over finite values, for slider bounds. */
  readonly ranges: Readonly<Record<string, readonly [number, number]>>;
  /** Enum field names (string + boolean), first-seen order. */
  readonly enumFields: ReadonlyArray<string>;
  /** Field name → distinct option labels. A boolean field yields the two
   *  labels "true"/"false"; the bag still holds the raw boolean. */
  readonly enumValues: Readonly<Record<string, readonly string[]>>;
};

/** Feature leaf carrying GeoJSON properties (Path or Marker). */
type FeatureLeaf = L.Layer & FeatureCarrier;

/** A geometry leaf per `countFeatureGeometry` (core/layer/geometry.ts): Polygon /
 *  Polyline / any point-capability leaf (`getLatLng`, regardless of `.feature`).
 *  A plain L.Marker without .feature still counts (it is a geometry leaf with
 *  an empty bag); a custom getLatLng leaf counts the same way. */
const isGeometryLeaf = (leaf: L.Layer): boolean =>
  isPathGeometryLeaf(leaf) || isPointGeometryLeaf(leaf);

/** First-seen field domain type. A field's type is fixed by its first value
 *  in walk order; later values of another type are omitted from the bag (they
 *  cannot match a filter on the field's domain). */
type FieldKind = "numeric" | "string" | "boolean";

/** One typed-presence rule shared by the bounded menu probe and the full
 *  snapshot builder: finite number, non-empty string, or boolean. Field-name
 *  policy (internal keys) stays with the builder, so this stays a pure value
 *  predicate with no layer or DOM dependency. */
const isFilterableValue = (raw: unknown): boolean =>
  isFiniteNumber(raw) ||
  (typeof raw === "string" && raw.length > 0) ||
  typeof raw === "boolean";

/** An own-key dictionary. GeoJSON property names are external, and a plain
 *  object would answer inherited names ("constructor", "toString") from
 *  Object.prototype on read, silently drop a "__proto__" write, or
 *  re-prototype the dictionary on assignment. A null prototype makes every
 *  read and write below an own-key operation. */
const ownDict = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;

/** One pass over the layer's leaves produces the feature snapshot. Walk order
 *  is preserved, L.stamp dedupes, isLabel leaves are skipped, and only
 *  geometry leaves are kept (matching `countFeatureGeometry`). Numeric extents
 *  and enum option labels are computed alongside features, never in a second
 *  walk. */
const buildFilterFeatures = (layer: L.Layer): LayerFilterFeatures => {
  const features: FilterFeature[] = [];
  const seen = new Set<number>();
  const fieldKind = new Map<string, FieldKind>();
  const numericFields: string[] = [];
  const ranges = ownDict<[number, number]>();
  const enumFields: string[] = [];
  const enumValues = ownDict<Set<string>>();

  walkLeaf(layer, (leaf: L.Layer) => {
    if ((leaf as LabelAwareLayer).isLabel) return;
    const stamp = L.stamp(leaf);
    if (seen.has(stamp)) return;
    if (!isGeometryLeaf(leaf)) return;
    seen.add(stamp);

    const props = (leaf as FeatureLeaf).feature?.properties;
    const fields = ownDict<FilterFieldValue>();
    if (props) {
      for (const [name, raw] of Object.entries(props)) {
        if (isInternalProperty(name)) continue;
        if (!isFilterableValue(raw)) continue; // null / object / array / NaN / ±Inf / undefined
        let kind = fieldKind.get(name);
        if (kind === undefined) {
          kind = isFiniteNumber(raw)
            ? "numeric"
            : typeof raw === "string"
              ? "string"
              : "boolean";
          fieldKind.set(name, kind);
        }
        if (kind === "numeric") {
          if (!isFiniteNumber(raw)) continue; // wrong type later — omit
          fields[name] = raw;
          const entry = ranges[name];
          if (!entry) {
            numericFields.push(name);
            ranges[name] = [raw, raw];
          } else if (raw < entry[0]) {
            ranges[name] = [raw, entry[1]];
          } else if (raw > entry[1]) {
            ranges[name] = [entry[0], raw];
          }
        } else if (kind === "string") {
          if (typeof raw !== "string" || raw.length === 0) continue;
          fields[name] = raw;
          const set = enumValues[name];
          if (!set) {
            enumFields.push(name);
            enumValues[name] = new Set([raw]);
          } else {
            set.add(raw);
          }
        } else {
          // boolean
          if (typeof raw !== "boolean") continue;
          fields[name] = raw;
          if (!enumValues[name]) {
            enumFields.push(name);
            enumValues[name] = new Set([
              booleanEnumLabel(true),
              booleanEnumLabel(false),
            ]);
          }
        }
      }
    }
    features.push({ leaf, fields });
  });

  const enumValuesOut = ownDict<readonly string[]>();
  for (const [name, set] of Object.entries(enumValues)) {
    enumValuesOut[name] = [...set];
  }
  return {
    features,
    total: features.length,
    numericFields,
    ranges,
    enumFields,
    enumValues: enumValuesOut,
  };
};

/** The set of leaves a filter hides. Computed once per apply and reused by
 *  the class pass (path/icon/shadow), the label walk (predicate query), and
 *  the funnel readout — one source of truth, not three walks. An absent
 *  filter hides nothing. A leaf with an empty bag (no filterable field) does
 *  not match any non-empty filter, so it is hidden while a filter is active
 *  and visible when no filter is set. */
/** One cached hidden set per snapshot. The key is `filterKey`, never a layer
 *  object alone: a changed condition must miss even on the same layer. */
type FilterLeafMemo = {
  revision: number;
  filterKey: string;
  hidden: ReadonlySet<L.Layer>;
};

/** WeakMap keyed by the per-layer feature snapshot array: an entry dies with
 *  its snapshot (content change or layer teardown), so no global LRU is
 *  needed and a long session cannot accumulate stale keys. */
const memoByFeatures = new WeakMap<ReadonlyArray<FilterFeature>, FilterLeafMemo>();

/** The one invalidation funnel for the leaf-set memo. Every caller that can
 *  change filter state, content revision or ownership calls this; no one
 *  touches `memoByFeatures` directly. The WeakMap entry also self-invalidates
 *  when the owner drops its feature snapshot. */
const invalidateFilterLeafSet = (
  features: ReadonlyArray<FilterFeature> | undefined,
): void => {
  if (features) memoByFeatures.delete(features);
};

type FilterLeafSetOptions = {
  /** Content revision; a mismatch drops the cached hidden set. */
  revision: number;
};

const filterLeafSet = (
  features: ReadonlyArray<FilterFeature>,
  filter: LayerFilter,
  opts?: FilterLeafSetOptions,
): ReadonlySet<L.Layer> => {
  const compute = (): ReadonlySet<L.Layer> => {
    const hidden = new Set<L.Layer>();
    if (!filter) return hidden;
    for (const feature of features) {
      if (!compiledMatches(feature.fields, filter)) hidden.add(feature.leaf);
    }
    return hidden;
  };
  if (!opts || !filter) return compute();
  const key = filterKey(filter);
  const entry = memoByFeatures.get(features);
  if (entry?.revision === opts.revision && entry.filterKey === key) {
    return entry.hidden;
  }
  const hidden = compute();
  memoByFeatures.set(features, { revision: opts.revision, filterKey: key, hidden });
  return hidden;
};

/** Project a generic feature snapshot into panel dimensions: one range per
 *  numeric field, one enum per string/boolean field. The enum option cap is a
 *  host policy parameter, not a core constant — matching semantics never
 *  truncate, only the rendered option list does. */
const featuresToDimensions = (
  features: LayerFilterFeatures,
  opts: { enumOptionLimit: number },
): FilterDimension[] => {
  const range: FilterRangeDimension[] = features.numericFields.map(field => ({
    kind: FILTER_KIND.RANGE,
    field,
    range: features.ranges[field],
    step: filterStep(features.ranges[field]),
  }));
  const enums: FilterEnumDimension[] = features.enumFields.map(field => {
    const all = features.enumValues[field] ?? [];
    const truncated = all.length > opts.enumOptionLimit;
    const options = (truncated ? all.slice(0, opts.enumOptionLimit) : all).map(
      value => ({ value, label: value }),
    );
    return { kind: FILTER_KIND.ENUM, field, options, multi: true, truncated };
  });
  return [...range, ...enums];
};

export {
  buildFilterFeatures,
  featuresToDimensions,
  filterLeafSet,
  invalidateFilterLeafSet,
  isFilterableValue,
};
export type { LayerFilterFeatures };
