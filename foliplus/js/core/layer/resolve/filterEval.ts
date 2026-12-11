// core/layer/resolve/filterEval — filter AST and pure evaluator.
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
import {
  FILTER_KIND,
  FILTER_OP,
  type FilterDimension,
  type FilterEnumDimension,
  type FilterExpr,
  type FilterKind,
  type FilterOp,
  type FilterRangeDimension,
  type LayerFilter,
  type LayerFilterModel,
} from "../model/filterAst.js";
import type { LayerSnapshot } from "../snapshot.js";
import { isFiniteNumber } from "#core/value/index.js";

/** The panel-facing label of a boolean enum value. The snapshot's option list
 *  and both evaluators spell a boolean through this one function, so a filter
 *  can never offer a label it cannot match. */
const booleanEnumLabel = (value: boolean): string => String(value);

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
      // A boolean field carries the raw value in the bag but is offered to the
      // panel as the "true"/"false" enum options, so matching spells it the
      // same way the option label does.
      const word = typeof v === "boolean" ? booleanEnumLabel(v) : v;
      return typeof word === "string" && expr.values.includes(word);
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
        // unreachable: FILTER_OP and FilterExpr are closed; the never assignment fails the build first.
        /* v8 ignore start */
        default: {
          const exhaustive: never = expr.op;
          throw new Error(`unknown filter op: ${exhaustive}`);
        }
      }
    }
    default: {
      const exhaustive: never = expr;
      throw new Error(`unknown filter kind: ${exhaustive}`);
    }
    /* v8 ignore stop */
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
        // Same boolean spelling as the interpreter (see matchesValues).
        const word = typeof v === "boolean" ? booleanEnumLabel(v) : v;
        return typeof word === "string" && set.has(word);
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
        // unreachable: FILTER_OP and FilterExpr are closed; the never assignment fails the build first.
        /* v8 ignore start */
        default: {
          const exhaustive: never = expr.op;
          throw new Error(`unknown filter op: ${exhaustive}`);
        }
      }
    }
    default: {
      const exhaustive: never = expr;
      throw new Error(`unknown filter kind: ${exhaustive}`);
    }
    /* v8 ignore stop */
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

/** The only ops a persisted filter may carry. Anything else is a record from
 *  another build (or a hand edit) and is dropped rather than re-meant. */
const FILTER_OPS: ReadonlySet<string> = new Set<string>(Object.values(FILTER_OP));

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
    const children: NonNullable<LayerFilter>[] = [];
    for (const child of node.children) {
      const parsed = parsePersistedFilter(child);
      // One malformed child rejects the whole logical node: keeping the valid
      // siblings would apply half of the saved tree (an AND would silently
      // widen, an OR would narrow).
      if (parsed === undefined) return undefined;
      children.push(parsed);
    }
    // Empty logical nodes are "no filter" in this schema; a single child is
    // the child itself (no wrapper to carry).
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

/** Equality for stored filters (undefined = no filter). One canonical
 *  comparison so the write path and the revalidation tail cannot disagree. */
const filtersEqual = (a: LayerFilter, b: LayerFilter): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** A filter survives a field change only while it is still bound to that
 *  field; a different effective field drops it. A boolean tree has no field
 *  of its own and survives; every leaf (a range atom or an enum atom) is
 *  bound to its dimension field and must match it.
 *
 *  `"field" in prev` asks the union itself instead of naming kinds: the
 *  branch narrows to the members that carry a field, so a future node with a
 *  field is treated as a leaf without a second string comparison to update.
 *  Legal input: `field` is the effective dimension field from
 *  `pickFilterField` and may be empty when the snapshot exposes no numeric
 *  field; an empty value simply fails the leaf comparison, while a tree is
 *  still kept. */
const dropStaleFilter = (prev: LayerFilter, field: string): LayerFilter =>
  prev && (!("field" in prev) || prev.field === field) ? prev : undefined;

export {
  FILTER_KIND,
  FILTER_OP,
  booleanEnumLabel,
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
};
export type {
  FilterDimension,
  FilterKind,
  FilterEnumDimension,
  FilterRangeDimension,
  LayerFilter,
  LayerFilterModel,
};
