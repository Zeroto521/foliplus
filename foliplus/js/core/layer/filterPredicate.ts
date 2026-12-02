// core/layer/filterPredicate — compiled generic-filter predicates with a bounded three-dimensional cache.
//
// The interpreter in core/layer/filter stays the source of truth: every compiled
// closure must agree with matchesValues for the same AST and field bag. The cache
// key is AST structure + field domain + data revision, so a changed filter, a
// changed field set or changed data each forces exactly one recompile. Only the
// closure is cached; feature arrays, leaves and DOM elements remain owned by
// filterFeature snapshots and the #1571 leafClassDiff element cache.
import { Cache } from "#platform/cache.js";
import {
  filterKey,
  isNumeric,
  type FilterExpr,
  type LayerFilter,
} from "./filter.js";
import type { LayerFilterFeatures } from "./filterFeature.js";

type FieldSet = Pick<LayerFilterFeatures, "numericFields" | "enumFields">;
type Predicate = (bag: Readonly<Record<string, unknown>>) => boolean;

type PredicateStats = {
  compiled: number;
  hits: number;
  evictions: number;
};

type FilterPredicateCache = {
  compileHiddenSet: (
    features: LayerFilterFeatures,
    filter: LayerFilter,
    revision: number,
  ) => Set<L.Layer>;
  signature: (filter: LayerFilter, fields: FieldSet, revision: number) => string;
  stats: () => PredicateStats;
  size: () => number;
  clear: () => void;
};

/** One AST node lowered to one closure. Constant operands and field names
 *  are bound here; the run path does no kind switch and no Set construction. */
const compileExpr = (expr: FilterExpr): Predicate => {
  switch (expr.kind) {
    case "and": {
      const children = expr.children.map(compileExpr);
      return bag => {
        for (const child of children) if (!child(bag)) return false;
        return true;
      };
    }
    case "or": {
      const children = expr.children.map(compileExpr);
      return bag => {
        for (const child of children) if (child(bag)) return true;
        return false;
      };
    }
    case "enum": {
      const field = expr.field;
      const values = new Set(expr.values);
      // Empty selection means no filtering, matching matchesValues.
      if (values.size === 0) return () => true;
      return bag => {
        const value = bag[field];
        return typeof value === "string" && values.has(value);
      };
    }
    case "atom": {
      const field = expr.field;
      if (expr.op === "between") {
        const range = expr.range ?? [0, 0];
        const lo = range[0];
        const hi = range[1];
        return bag => {
          const value = bag[field];
          return isNumeric(value) && value >= lo && value <= hi;
        };
      }
      if (expr.op === "eq") {
        const target = expr.value;
        return bag => {
          const value = bag[field];
          return isNumeric(value) && value === target;
        };
      }
      if (expr.op === "ne") {
        const target = expr.value;
        return bag => {
          const value = bag[field];
          return isNumeric(value) && value !== target;
        };
      }
      const values = new Set(expr.values ?? []);
      return bag => {
        const value = bag[field];
        return isNumeric(value) && values.has(value);
      };
    }
  }
};

/** Pure compiler used by the equivalence matrix. The cache wrapper adds the
 *  three-dimensional key; this function carries no state. */
const compileFilter = (expr: LayerFilter): Predicate =>
  expr ? compileExpr(expr) : () => true;

/** AST key + field domain + data revision. No third signature algorithm:
 *  filterKey is the same stable serialization the store already uses. */
const filterPredicateSignature = (
  filter: LayerFilter,
  fields: FieldSet,
  revision: number,
): string =>
  `${filterKey(filter)}|${JSON.stringify([fields.numericFields, fields.enumFields])}|${revision}`;

/** One bounded cache per layer owner. Capacity is fixed so a slider that
 *  emits a unique AST per step cannot grow the cache without limit. */
const createFilterPredicateCache = (max = 16): FilterPredicateCache => {
  const stats: PredicateStats = { compiled: 0, hits: 0, evictions: 0 };
  const cache = new Cache<string, Predicate>(max, 0, () => {
    stats.evictions += 1;
  });
  const signature = filterPredicateSignature;
  const compile = (
    filter: LayerFilter,
    fields: FieldSet,
    revision: number,
  ): Predicate => {
    const key = signature(filter, fields, revision);
    const hit = cache.get(key);
    if (hit) {
      stats.hits += 1;
      return hit;
    }
    stats.compiled += 1;
    const predicate = compileFilter(filter);
    cache.set(key, predicate);
    return predicate;
  };
  return {
    compileHiddenSet: (features, filter, revision) => {
      const hidden = new Set<L.Layer>();
      if (!filter) return hidden;
      const predicate = compile(filter, features, revision);
      for (const feature of features.features) {
        if (!predicate(feature.fields)) hidden.add(feature.leaf);
      }
      return hidden;
    },
    signature,
    stats: () => ({ ...stats }),
    size: () => cache.size,
    clear: () => cache.clear(),
  };
};

export {
  compileFilter,
  createFilterPredicateCache,
  filterPredicateSignature,
};
export type { FilterPredicateCache, Predicate, PredicateStats };
