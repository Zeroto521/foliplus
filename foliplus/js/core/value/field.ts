// core/value/field — Shared field enumeration for value-based fill: the numeric property
// keys a layer's features expose. Lives here (next to `classify.ts` and
// `palette.ts`) so the "By value" fill dimension and any future consumer
// share one definition of "which fields are numeric".
//
// The numeric predicate is deliberately strict: `typeof v === "number" &&
// Number.isFinite(v)` — NaN, Infinity, -Infinity, and numeric strings are
// excluded. A field whose sample value is non-finite cannot be classified
// (the breaks algorithm sorts, and non-finite values break the sort), so
// it is not offered to the picker at all.
import { walkLeaf } from "../layer/runtime/walkLeaf.js";
import { VALUE_KIND, type ValueKind } from "./valueKind.js";

/** Whether a property value can drive a numeric classification.
 *
 *  `typeof number && Number.isFinite` — NaN / ±Infinity are excluded (the
 *  classify algorithm's sort would put them at an undefined position), and
 *  numeric strings are excluded (a field that is sometimes "10" and
 *  sometimes "ten" is a string column, not a number column). */
const isNumericValue = (value: unknown): boolean =>
  typeof value === "number" && Number.isFinite(value);

/** A leaf's `feature.properties`, when it has any. */
const leafProperties = (leaf: L.Layer): Record<string, unknown> | null =>
  (leaf as L.Layer & { feature?: { properties?: Record<string, unknown> } }).feature
    ?.properties ?? null;

/** Collect distinct numeric property keys across a layer's leaves, in
 *  first-seen order. Each key is sampled once; a later leaf that carries
 *  a non-finite value under the same key does not downgrade the field
 *  (the first finite sample wins — the same "type upgrade" rule
 *  `collectLabelFields` uses for label fields).
 *
 *  A field is offered only if at least one leaf carries a finite number
 *  under it. Fields whose values are all strings / null / NaN / Infinity
 *  are excluded — they cannot drive a classification. */
const numericPropertiesKeys = (layer: L.Layer): string[] => {
  const keys: string[] = [];
  const seen = new Set<string>();
  walkLeaf(layer, leaf => {
    const props = leafProperties(leaf);
    if (!props) return;
    for (const [name, value] of Object.entries(props)) {
      if (seen.has(name)) continue;
      if (isInternalProperty(name)) continue;
      if (!isNumericValue(value)) continue;
      seen.add(name);
      keys.push(name);
    }
  });
  return keys;
};

/** Whether a property value can drive a categorical classification.
 *
 *  A category is a non-empty string. Numeric IDs (a column of numbers that
 *  merely labels rows) are deliberately NOT categories: a "category" must be
 *  a name the reader can tell apart, and a number column is a numeric
 *  classification's input even when the user wants to color by it. The
 *  value-based fill therefore never offers a number column to the category
 *  mode — it is already the numeric mode's input. */
const isCategoryValue = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

/** Whether a property key is folium/geopandas internal bookkeeping rather than
 *  business data the user should see.
 *
 *  folium's documented recipes (and geopandas' explore output) carry per-feature
 *  render state in `__`-prefixed keys — `__folium_color` is the per-feature fill
 *  color a recipe colors through, `__geojson_properties` / `__id` are geopandas'
 *  own. They arrive as ordinary properties, so a field picker would offer them
 *  as columns: `__folium_color` is a `#hex` string, which the categorical rule
 *  alone would accept. Filter them at every field-collection point.
 *
 *  Single source: the label field list, the filter panel's field dropdown, the
 *  value-fill field pickers and any future consumer all read this one predicate,
 *  so no consumer can re-derive a second, drifting notion of "internal".
 *
 *  Deliberately NOT stripped from the data — `authorFill.ts` reads
 *  `__folium_color` for the author's declarative fill, so the value must stay on
 *  the feature; this only keeps it out of the user-facing field lists. */
const isInternalProperty = (key: string): boolean => key.startsWith("__");

/** Collect distinct categorical property keys across a layer's leaves, in
 *  first-seen order. A field is offered only if at least one leaf carries a
 *  non-empty string under it (the same "type upgrade" rule
 *  `numericPropertiesKeys` uses for numbers). Fields whose values are all
 *  numbers / null / empty strings are excluded — a number ID column is a
 *  numeric field, not a category. */
const categoricalPropertiesKeys = (layer: L.Layer): string[] => {
  const keys: string[] = [];
  const seen = new Set<string>();
  walkLeaf(layer, leaf => {
    const props = leafProperties(leaf);
    if (!props) return;
    for (const [name, value] of Object.entries(props)) {
      if (seen.has(name)) continue;
      if (isInternalProperty(name)) continue;
      if (!isCategoryValue(value)) continue;
      seen.add(name);
      keys.push(name);
    }
  });
  return keys;
};

/** The distinct string values a categorical field takes across a layer, in
 *  first-seen order, with the empty string dropped and non-string values
 *  ignored (a mixed column contributes only its strings — a numeric ID value
 *  in a text column is not a category label).
 *
 *  `cap` bounds the returned domain. When the layer carries more distinct
 *  values than the cap, the result is truncated at `cap` and `overflow` is
 *  true, so the caller can paint an "other" bucket instead of silently
 *  dropping labels the user might expect to see. A cap of 0 is "no limit". */
const categoryDomain = (
  layer: L.Layer,
  field: string,
  cap = 0,
): { values: string[]; overflow: boolean } => {
  const values: string[] = [];
  const seen = new Set<string>();
  let overflow = false;
  walkLeaf(layer, leaf => {
    const props = leafProperties(leaf);
    if (!props) return;
    const value = props[field];
    if (!isCategoryValue(value)) return;
    if (seen.has(value)) return;
    if (cap > 0 && values.length >= cap) {
      overflow = true;
      return;
    }
    seen.add(value);
    values.push(value);
  });
  return { values, overflow };
};
/** Resolve a stored field name against the numeric fields a layer currently
 *  offers: the stored name wins when it is still present, otherwise the first
 *  offered field. The fill ramp paints with this rule; the heatmap's
 *  aggregation row resolves through its own manager (`effectiveField`), which
 *  adds the Python declaration and never writes the resolution back.
 *
 *  An empty list resolves to "" (no field to offer). */
const resolveField = (stored: string, fields: readonly string[]): string =>
  stored && fields.includes(stored) ? stored : (fields[0] ?? "");

/** The kind a layer field's values can drive. "numeric" for finite numbers,
 *  "category" for non-empty strings and booleans, "mixed" when both appear,
 *  "empty" when no usable value exists at all (all null, or no feature). */
type InferredFieldKind = ValueKind | "mixed" | "empty";

/** How many leaves the kind inference samples before it stops walking. A
 *  categorical column can hold thousands of rows, but the inference only needs
 *  to see the first non-null value to type the field and one more to detect a
 *  mix, so 64 is far more than enough and keeps the declaration read cheap. */
const INFER_SAMPLE_CAP = 64;

/** Classify one non-null value into the kind it can drive, or undefined when
 *  the value is not a usable number or label (NaN / Infinity / an empty string
 *  / an object — the same non-values the numeric and category predicates skip). */
const valueKindOf = (value: unknown): ValueKind | undefined => {
  if (typeof value === "number" && Number.isFinite(value)) return VALUE_KIND.NUMERIC;
  if (typeof value === "boolean") return VALUE_KIND.CATEGORY;
  if (typeof value === "string" && value.length > 0) return VALUE_KIND.CATEGORY;
  return undefined;
};

/** Per-(layer, field) inference cache. A usable first read is declaration-
 *  lifetime: a streamed addData that introduces a new type does NOT re-infer,
 *  so a field keeps the kind the declaration first saw. "empty" is the one
 *  exception — an async provider can register the layer before its features
 *  arrive, and caching that provisional result would drop a declared value
 *  fill forever. Keyed by (layer, field) because columns differ per layer. */
const inferredKindCache = new WeakMap<object, Map<string, InferredFieldKind>>();

/** Infer the fill kind a layer's field drives, from the first usable values.
 *
 *  A pure reader — it only walks leaves and reads `feature.properties[field]`,
 *  and caches its result per (layer, field) so the declaration path never
 *  re-walks. The rule: skip null / non-usable values, type the first usable
 *  one (number → "numeric"; non-empty string / boolean → "category"), and
 *  report "mixed" as soon as a second, different kind appears. All-null or no
 *  features reads "empty". The caller decides what "mixed" / "empty" mean
 *  (the fill declaration drops itself on both); this function only classifies.
 *
 *  @param layer the carrier to sample; a null/undefined or non-object carrier
 *    reads "empty" (nothing to infer from).
 *  @param field the property name to read under `feature.properties`.
 */
const inferFieldKind = (layer: unknown, field: string): InferredFieldKind => {
  if (layer === null || typeof layer !== "object") return "empty";
  const byField = inferredKindCache.get(layer as object);
  if (byField?.has(field)) return byField.get(field)!;
  let kind: InferredFieldKind | undefined;
  let count = 0;
  walkLeaf(layer as L.Layer, leaf => {
    if (kind === "mixed" || count >= INFER_SAMPLE_CAP) return;
    const props = leafProperties(leaf);
    if (!props) return;
    const valueKind = valueKindOf(props[field]);
    if (valueKind === undefined) return;
    count++;
    if (kind === undefined) {
      kind = valueKind;
    } else if (kind !== valueKind) {
      kind = "mixed";
    }
  });
  const result = kind ?? "empty";
  if (result !== "empty") {
    let store = byField;
    if (!store) {
      store = new Map();
      inferredKindCache.set(layer as object, store);
    }
    store.set(field, result);
  }
  return result;
};

/** Internal content-change hook: drop a layer's provisional/useful inferences.
 *  Re-exported by the value barrel only so scan-registry can publish the core
 *  name the value-fill replay imports; it is not a host-facing LayerAPI method. */
const forgetInferredKind = (layer: object): void => {
  inferredKindCache.delete(layer);
};

export {
  categoricalPropertiesKeys,
  categoryDomain,
  forgetInferredKind,
  inferFieldKind,
  isCategoryValue,
  isInternalProperty,
  isNumericValue,
  numericPropertiesKeys,
  resolveField,
};
