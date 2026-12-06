// core/layer/resolve/filter — filter AST and pure evaluator.
//
// A layer's filter is a tree of `and | or | atom` nodes, or absent. Absent
// means "no filtering" and is distinct from an empty `and` (which matches
// everything). The tree shape supports nested grouping today even though
// the first renderer only emits flat AND lists — the AST stays fixed so
// a grouped UI is a new renderer, not a data migration.
//
// No DOM, no Leaflet, no h3 — the evaluator is pure over
// `{ SnapshotPoint, LayerFilter }`, so it is unit-testable without a
// browser. `matches` decides a single point; `select` maps it over a
// snapshot.
import type { LayerSnapshot, SnapshotPoint } from "../query/type.js";
import type { LayerFilterFeatures } from "./filterFeature.js";
import { isFiniteNumber } from "#core/value/index.js";

/** The three leaf/dimension kinds persisted in filters and offered to panels.
 *  Only this table spells the strings; consumers use the named constants. */
const FILTER_KIND = {
  ENUM: "enum",
  RANGE: "range",
  ATOM: "atom",
} as const;

type FilterKind = (typeof FILTER_KIND)[keyof typeof FILTER_KIND];

/** The four atom ops persisted in filters. Only this table spells the strings;
 *  the union type and the runtime validator both derive from it. */
const FILTER_OP = {
  BETWEEN: "between",
  EQ: "eq",
  NE: "ne",
  IN: "in",
} as const;

type FilterOp = (typeof FILTER_OP)[keyof typeof FILTER_OP];

/** One condition. `op` selects which of `range` / `value` / `values` is
 *  the input — a well-formed atom sets exactly the field its op reads.
 *  Field naming that this point does not carry is false (a missing field
 *  is not "0"; treating absent as zero silently widens a filter). */
type FilterAtom = {
  readonly kind: typeof FILTER_KIND.ATOM;
  readonly field: string;
  readonly op: FilterOp;
  /** Point-valued: `[min, max]` for `between`, bounds inclusive. */
  readonly range?: readonly [number, number];
  /** Scalar-valued ops (`eq` / `ne`). */
  readonly value?: number;
  /** Set-valued: `in`. */
  readonly values?: ReadonlyArray<number>;
};

/** One textual condition: keep entries whose `field` carries one of
 *  `values`. It is its own member (not an `op` on the numeric atom) because
 *  the value domain is a closed set of strings — measurements report a
 *  measurement type, not a number, and coercing it into the numeric atom
 *  would require inventing a code table. An empty selection is the same
 *  state as "no filter"; see `matchesValues`. */
type FilterEnumAtom = {
  readonly kind: typeof FILTER_KIND.ENUM;
  readonly field: string;
  readonly values: ReadonlyArray<string>;
};

type FilterExpr =
  | FilterAtom
  | FilterEnumAtom
  | { readonly kind: "and"; readonly children: ReadonlyArray<FilterExpr> }
  | { readonly kind: "or"; readonly children: ReadonlyArray<FilterExpr> };

/** A filter is a tree or absent. Absent = no filtering; empty `and` and
 *  empty `or` are stated below and treated as different things. */
type LayerFilter = FilterExpr | undefined;

/** One dimension a filter-capable owner exposes to the panel. The owner
 *  supplies the value domain — numeric extents for `range`, a closed option
 *  list for `enum` — while every caption stays panel chrome: every owner
 *  reads the same shared locale keys (`filter_field` / `filter_range` /
 *  `filter_enum`), so the wording cannot drift between components. The panel
 *  renders one dimension today; the array keeps a multi-dimension UI a new
 *  renderer rather than a model migration.
 *
 *  A `range` dimension renders up to two rows: the field row — a shared
 *  "Field" caption over the read-only field name — and the condition row,
 *  whose caption is the shared "Range" wording. `field` is the value cell,
 *  never the caption (#779 review). */
type FilterRangeDimension = {
  readonly kind: typeof FILTER_KIND.RANGE;
  readonly field: string;
  readonly range: readonly [number, number];
  readonly step: number;
  /** Formats a number for the rail and the readout; raw numbers when absent. */
  readonly format?: (value: number) => string;
};

/** One option of an enum dimension — `value` is what the AST stores and
 *  matches, `label` is the owner-localized display text. */
type FilterEnumOption = {
  readonly value: string;
  readonly label: string;
};

type FilterEnumDimension = {
  readonly kind: typeof FILTER_KIND.ENUM;
  readonly field: string;
  readonly options: ReadonlyArray<FilterEnumOption>;
  /** Whether more than one option may be selected. Defaults to true. */
  /** The owner truncated the option list for the panel (a large discrete
   *  domain). The truncation is a display-layer policy only — the matching
   *  semantics never change, so a value outside the shown list still
   *  matches. The body shows the shared hint when set. */
  readonly truncated?: boolean;
  readonly multi?: boolean;
};

type FilterDimension = FilterRangeDimension | FilterEnumDimension;

/** Decide one record over its flat field bag. Recurses `and`
 *  (short-circuit on first false) and `or` (short-circuit on first true).
 *  Empty `and` → true, empty `or` → false — stated once here and pinned by
 *  tests.
 *
 *  The numeric atom keeps its strict finite-number contract: a missing or
 *  non-numeric field is false, never "0". The enum atom accepts strings
 *  only, and an empty selection means "no filter" (true) rather than
 *  "exclude everything" — clearing the last selected value must restore the
 *  unfiltered result, not empty the map. */
const matchesValues = (
  fields: Readonly<Record<string, unknown>>,
  expr: FilterExpr | undefined,
): boolean => {
  if (!expr) return true;
  switch (expr.kind) {
    case "and":
      for (const child of expr.children) {
        if (!matchesValues(fields, child)) return false;
      }
      return true;
    case "or":
      for (const child of expr.children) {
        if (matchesValues(fields, child)) return true;
      }
      return false;
    case "enum": {
      if (expr.values.length === 0) return true;
      const v = fields[expr.field];
      return typeof v === "string" && expr.values.includes(v);
    }
    case "atom": {
      const v = fields[expr.field];
      if (!isFiniteNumber(v)) return false;
      switch (expr.op) {
        case FILTER_OP.BETWEEN: {
          const [lo, hi] = expr.range ?? [0, 0];
          return v >= lo && v <= hi;
        }
        case FILTER_OP.EQ:
          return v === expr.value;
        case FILTER_OP.NE:
          return v !== expr.value;
        case FILTER_OP.IN:
          return expr.values?.includes(v) ?? false;
      }
    }
  }
};

/**
 * Compiled predicate — the AST is walked once into a closure that reads a
 * field bag directly. Every branch mirrors {@link matchesValues} exactly;
 * the interpreter stays as the reference implementation and the two are
 * compared case-by-case in the tests. Only the compile step pays for the
 * tree; a 12k-feature scan pays only for field reads.
 */
type CompiledPredicate = (fields: Readonly<Record<string, unknown>>) => boolean;

const compileExpr = (expr: FilterExpr): CompiledPredicate => {
  switch (expr.kind) {
    case "and": {
      const children = expr.children.map(compileExpr);
      return fields => {
        for (const child of children) if (!child(fields)) return false;
        return true;
      };
    }
    case "or": {
      const children = expr.children.map(compileExpr);
      return fields => {
        for (const child of children) if (child(fields)) return true;
        return false;
      };
    }
    case FILTER_KIND.ENUM: {
      const field = expr.field;
      const values = expr.values;
      const set = new Set(values);
      return fields => {
        if (values.length === 0) return true;
        const v = fields[field];
        return typeof v === "string" && set.has(v);
      };
    }
    case FILTER_KIND.ATOM: {
      const field = expr.field;
      switch (expr.op) {
        case FILTER_OP.BETWEEN: {
          const [lo, hi] = expr.range ?? [0, 0];
          return fields => {
            const v = fields[field];
            return isFiniteNumber(v) && v >= lo && v <= hi;
          };
        }
        case FILTER_OP.EQ: {
          const value = expr.value;
          return fields => {
            const v = fields[field];
            return isFiniteNumber(v) && v === value;
          };
        }
        case FILTER_OP.NE: {
          const value = expr.value;
          return fields => {
            const v = fields[field];
            return isFiniteNumber(v) && v !== value;
          };
        }
        case FILTER_OP.IN: {
          const values = expr.values ?? [];
          const set = new Set(values);
          return fields => {
            const v = fields[field];
            return isFiniteNumber(v) && set.has(v);
          };
        }
      }
    }
  }
};

/** Compiled predicates keyed by filter content, never by layer identity:
 *  the same layer with a changed condition must not hit the old closure.
 *  A slider drag creates a new filter per step, so the table is bounded —
 *  512 is a FIFO fallback (an arbitrary cap is acceptable here because a
 *  miss only recompiles one small AST, never changes a matching result).
 *  This is a performance fallback, not a correctness invariant: capacity has
 *  no external observable surface, so no test asserts an upper bound. */
const COMPILED_LIMIT = 512;
const compiledCache = new Map<string, CompiledPredicate>();

const compileFilter = (filter: LayerFilter): CompiledPredicate | undefined => {
  if (!filter) return undefined;
  const key = filterKey(filter);
  const hit = compiledCache.get(key);
  if (hit) return hit;
  const compiled = compileExpr(filter);
  if (compiledCache.size >= COMPILED_LIMIT) {
    // The size guard guarantees at least one key; the assertion is for the
    // type system only, matching the other bounded FIFO caches.
    compiledCache.delete(compiledCache.keys().next().value!);
  }
  compiledCache.set(key, compiled);
  return compiled;
};

/** Decide a field bag through the compiled predicate. An absent filter
 *  matches everything, exactly as in {@link matchesValues}. */
const compiledMatches = (
  fields: Readonly<Record<string, unknown>>,
  filter: LayerFilter,
): boolean => {
  const compiled = compileFilter(filter);
  return compiled ? compiled(fields) : true;
};

/** Apply a filter to a snapshot. `undefined` = no filtering, returns the
 *  snapshot's points array by reference — callers must not mutate it. A
 *  filter returns a new array of the matching points; an absent field on
 *  any point is false, so a filter over points that never carried that
 *  field returns an empty array. */
const select = (
  snapshot: LayerSnapshot,
  filter: LayerFilter,
): ReadonlyArray<SnapshotPoint> => {
  if (!filter) return snapshot.points;
  return snapshot.points.filter(p => compiledMatches(p.fields, filter));
};

/** Everything a filter panel renders, computed by the filter's owner
 *  (the component that declared `filterProvider`) so exactly one reader
 *  of the filter state exists. The panel is a view over this model —
 *  it never touches the owner's internal maps or caches. */
interface LayerFilterModel {
  /** The owner's filterable dimensions, in display order. The v2 panel
   *  renders the first one and ignores the rest; a multi-dimension UI is a
   *  new renderer, not a new model. An owner declaring more than one
   *  dimension is a wiring mistake, reported through the shared logger and
   *  never thrown — a bad declaration must not take the map down. */
  dimensions: ReadonlyArray<FilterDimension>;
  /** The committed filter, or undefined = no filter. A v2 owner writes
   *  either nothing or one top-level atom that matches its dimension; the
   *  grouped-tree shape stays in the AST for a deferred multi-condition UI. */
  filter?: LayerFilter;
  /** Units passing the committed filter, in the OWNER's unit — the
   *  Heatmap reports hex cells; Measure counts measurement rows. */
  kept: number;
  /** Units without the filter, in the same owner unit. */
  total: number;
  /** Field picker options (owner-provided). Absent = the current read-only
   *  field row, as Heatmap and Measure keep today (zero change). */
  fields?: readonly { value: string; label: string; numeric: boolean }[];
  /** Field-switch write channel. Switching clears the old atom so the
   *  panel re-derives from the new dimension; the owner is the single
   *  write-through (applies the hidden class + publishes the change). */
  onField?: (field: string) => void;
}

/** The only ops a persisted filter may carry. Anything else is a record from
 *  another build (or a hand edit) and is dropped rather than re-meant. */
const FILTER_OPS = new Set<string>(Object.values(FILTER_OP));

/** Read one persisted filter node through a runtime schema. An invalid node
 *  is `undefined` (= no filter), never a partially-applied condition: a
 *  filter that dropped one malformed child would silently widen a selection. */
const parsePersistedFilter = (raw: unknown): LayerFilter => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const node = raw as Record<string, unknown>;
  if (node.kind === FILTER_KIND.ENUM) {
    if (typeof node.field !== "string" || !node.field) return undefined;
    const values = node.values;
    if (
      !Array.isArray(values) ||
      values.length === 0 ||
      !values.every(v => typeof v === "string" && v.length > 0)
    ) {
      return undefined;
    }
    return { kind: FILTER_KIND.ENUM, field: node.field, values: [...new Set(values)] };
  }
  if (node.kind === FILTER_KIND.ATOM) {
    if (typeof node.field !== "string" || !node.field) return undefined;
    if (typeof node.op !== "string" || !FILTER_OPS.has(node.op)) return undefined;
    const op = node.op as FilterOp;
    if (op === FILTER_OP.BETWEEN) {
      const range = node.range;
      if (!Array.isArray(range) || range.length !== 2) return undefined;
      const [lo, hi] = range;
      if (!isFiniteNumber(lo) || !isFiniteNumber(hi) || lo > hi) {
        return undefined;
      }
      return { kind: FILTER_KIND.ATOM, field: node.field, op, range: [lo, hi] };
    }
    if (op === FILTER_OP.EQ || op === FILTER_OP.NE) {
      const value = node.value;
      if (!isFiniteNumber(value)) return undefined;
      return { kind: FILTER_KIND.ATOM, field: node.field, op, value };
    }
    const values = node.values;
    if (
      !Array.isArray(values) ||
      values.length === 0 ||
      !values.every(isFiniteNumber)
    ) {
      return undefined;
    }
    return {
      kind: FILTER_KIND.ATOM,
      field: node.field,
      op,
      values: values as number[],
    };
  }
  if (node.kind === "and" || node.kind === "or") {
    if (!Array.isArray(node.children)) return undefined;
    const children = node.children
      .map(parsePersistedFilter)
      .filter((child): child is NonNullable<LayerFilter> => Boolean(child));
    // Empty logical nodes are "no filter" in this schema; one surviving child
    // is the child itself (no wrapper to carry).
    if (children.length === 0) return undefined;
    if (children.length === 1) return children[0];
    return { kind: node.kind, children };
  }
  return undefined;
};

/** Slider step derived from the data's own precision — the number of
 *  decimals actually present in the field's bounds, capped at 6. A
 *  degenerate (zero-span) range gets 1: the slider renders disabled anyway. */
const filterStep = (range: readonly [number, number]): number => {
  const decimals = (v: number): number => {
    // Very small magnitudes stringify exponentially ("1e-7"), which has no
    // decimal point to count; the exponent carries the same precision.
    const exp = /e-(\d+)$/.exec(String(v));
    if (exp) return Math.min(Number(exp[1]), 6);
    const parts = String(v).split(".");
    return parts.length > 1 ? Math.min(parts[1].length, 6) : 0;
  };
  const span = range[1] - range[0];
  if (!Number.isFinite(span) || span <= 0) return 1;
  return 10 ** -Math.max(decimals(range[0]), decimals(range[1]));
};

/** Stable string key for a filter AST — same shape, same key, so a drag
 *  that keeps the same band does not invalidate a render cache. */
const filterKey = (filter: LayerFilter): string =>
  filter ? JSON.stringify(filter) : "";

/** Validate + clamp a filter AST against a snapshot: an unknown field or
 *  a range outside the field's extent degrades to "no filter"; a range
 *  equal to the full extent is the same state as "no filter" because a
 *  full-range atom would still exclude points missing the field. */
const normalizeFilter = (
  filter: LayerFilter,
  snapshot: LayerSnapshot | null,
): LayerFilter => {
  if (!filter) return undefined;
  if (filter.kind !== FILTER_KIND.ATOM) return filter;
  const bounds = snapshot?.ranges[filter.field];
  if (!snapshot || !snapshot.numericFields.includes(filter.field) || !bounds) {
    return undefined;
  }
  if (filter.op !== FILTER_OP.BETWEEN || !filter.range) return filter;
  const [lo0, hi0] = bounds;
  const lo = Math.max(lo0, Math.min(hi0, filter.range[0]));
  const hi = Math.max(lo0, Math.min(hi0, filter.range[1]));
  if (lo === lo0 && hi === hi0) return undefined;
  return { ...filter, range: [lo, hi] as [number, number] };
};

/** Keep only the enum values a dimension still offers — the enum
 *  counterpart of `normalizeFilter`'s extent clamp, for owners whose value
 *  domain is not a numeric snapshot. A selection whose every value expired is
 *  "no filter": an empty enum selection means "keep everything", never "keep
 *  nothing" (see `matchesValues`). Non-enum filters pass through unchanged. */
const normalizeEnumValues = (
  filter: LayerFilter,
  allowedValues: ReadonlyArray<string>,
): LayerFilter => {
  if (filter?.kind !== FILTER_KIND.ENUM) return filter;
  const values = [...new Set(filter.values)].filter(v => allowedValues.includes(v));
  if (values.length === 0) return undefined;
  return values.length === filter.values.length
    ? filter
    : { kind: FILTER_KIND.ENUM, field: filter.field, values };
};

/** Indices of the snapshot points that pass `filter` — the include list
 *  the aggregation reads. No filter or no snapshot → every index. */
const selectIndices = (
  snapshot: LayerSnapshot | null,
  filter: LayerFilter,
  total: number,
): Set<number> => {
  const include = new Set<number>();
  if (!filter || !snapshot) {
    for (let i = 0; i < total; i++) include.add(i);
    return include;
  }
  snapshot.points.forEach((pt, i) => {
    if (compiledMatches(pt.fields, filter)) include.add(i);
  });
  return include;
};

/** The field a filter is bound to: the owner's (aggregation) field when it
 *  exists on the snapshot, else the first numeric key. Read-only for the
 *  panel — one resolution path. */
const pickFilterField = (
  snapshot: LayerSnapshot | null,
  preferredField: string,
): string => {
  const numeric = snapshot?.numericFields ?? [];
  if (preferredField && numeric.includes(preferredField)) return preferredField;
  return numeric[0] ?? "";
};

/** Everything the filter panel renders, derived from the owner's state.
 *  The panel is a view over this model — it never reads the owner's maps.
 *  Null means "no filterable data" (no snapshot, or no numeric field).
 *
 *  `counts` lets an owner whose unit is not a snapshot point (the Heatmap
 *  counts hex cells) report its own kept/total; absent, the snapshot point
 *  count is used (a plain point layer filters its own features). */
const buildFilterModel = (
  snapshot: LayerSnapshot | null,
  filter: LayerFilter,
  preferredField: string,
  counts?: { kept: number; total: number },
): LayerFilterModel | null => {
  if (!snapshot || snapshot.numericFields.length === 0) return null;
  const field = pickFilterField(snapshot, preferredField);
  const range = snapshot.ranges[field] ?? [0, 0];
  return {
    dimensions: [
      {
        kind: FILTER_KIND.RANGE,
        field,
        range,
        step: filterStep(range),
      },
    ],
    filter,
    kept: counts?.kept ?? select(snapshot, filter).length,
    total: counts?.total ?? snapshot.points.length,
  };
};

/** Equality for stored filters (undefined = no filter). One canonical
 *  comparison so the write path and the revalidation tail cannot disagree. */
const filtersEqual = (a: LayerFilter, b: LayerFilter): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** A filter survives a field change only while it is still bound to that
 *  field; a different effective field drops it. A boolean tree has no field
 *  of its own and survives; every leaf (a range atom or an enum atom) is
 *  bound to its dimension field and must match it. */
const dropStaleFilter = (prev: LayerFilter, field: string): LayerFilter =>
  prev && (prev.kind === "and" || prev.kind === "or" || prev.field === field)
    ? prev
    : undefined;

/** Drop one source's filter when it is no longer bound to `field`.
 *  Returns true when the map changed. */
const dropFilterForField = (
  filters: Map<string, LayerFilter>,
  sourceId: string,
  field: string,
): boolean => {
  const prev = filters.get(sourceId);
  if (!prev || dropStaleFilter(prev, field) === prev) return false;
  filters.delete(sourceId);
  return true;
};

/** Re-align one source's stored filter with a freshly built snapshot
 *  (clamp to the current extent, drop when the field disappeared).
 *  Returns true when the map changed. */
const revalidateStoredFilter = (
  filters: Map<string, LayerFilter>,
  sourceId: string,
  snapshot: LayerSnapshot | null,
): boolean => {
  const prev = filters.get(sourceId);
  if (!prev) return false;
  const next = normalizeFilter(prev, snapshot);
  if (filtersEqual(prev, next)) return false;
  if (next === undefined) filters.delete(sourceId);
  else filters.set(sourceId, next);
  return true;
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
  FILTER_KIND,
  FILTER_OP,
  compiledMatches,
  featuresToDimensions,
  buildFilterModel,
  dropFilterForField,
  dropStaleFilter,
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
};
export type {
  FilterDimension,
  FilterKind,
  FilterEnumDimension,
  FilterRangeDimension,
  LayerFilter,
  LayerFilterModel,
};
