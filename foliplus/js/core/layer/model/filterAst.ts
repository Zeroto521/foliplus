// core/layer/model/filterAst — the filter AST vocabulary and deep-freeze helper.
//
// The AST is persisted data (LayerDoc.layers[id].filter[source]), so model owns
// the tables that spell it and the type face that shapes it (type.ts).
// resolve/filterEval owns the parser and the evaluator that read and write it;
// keeping the shape in the model means a data document never depends on a
// parser, and the dependency runs resolve -> model.
import type { LayerFilter } from "./type.js";
import { isObjectLike } from "#platform/object.js";

/** The three leaf/dimension kinds persisted in filters and offered to panels.
 *  Only this table spells the strings; consumers use the named constants. */
const FILTER_KIND = {
  ENUM: "enum",
  RANGE: "range",
  ATOM: "atom",
} as const;

/** The four atom ops persisted in filters. Only this table spells the strings;
 *  the union type and the runtime validator both derive from it. Both
 *  evaluator switches assert exhaustiveness with `never`, so adding a value
 *  here is a compile error until each switch decides how it matches. */
const FILTER_OP = {
  BETWEEN: "between",
  EQ: "eq",
  NE: "ne",
  IN: "in",
} as const;

/** The two logical group kinds persisted in filters. Only this table spells
 *  the strings; a raw group literal is a drift risk because the persisted value
 *  is a plain string. The evaluator switches assert exhaustiveness with `never`,
 *  so adding a value here is a compile error until each switch decides how it
 *  matches — same rule as FILTER_OP. */
const FILTER_GROUP = {
  AND: "and",
  OR: "or",
} as const;

type FilterOp = (typeof FILTER_OP)[keyof typeof FILTER_OP];
type FilterGroup = (typeof FILTER_GROUP)[keyof typeof FILTER_GROUP];

/** Roots already deep-frozen by `deepFreezeFilter`: repeated filter/slot/model
 *  reads hit this O(1) path instead of walking the tree again. */
const deeplyFrozenFilters = new WeakSet<object>();

/** Deep-freeze a filter AST in place and return the same reference. The write
 *  and read boundaries call this once per AST: hosts hand off ownership of a
 *  normalized tree, declarations and persisted values are frozen before they
 *  escape, and repeated reads reuse the same frozen reference (no copy). Only
 *  roots this function has already frozen deeply take the cache shortcut, so a
 *  merely shallow-frozen input still has its nested nodes/arrays frozen.
 *  Overloads preserve absence: an `undefined` input stays `undefined`, a
 *  present filter stays a present filter (the write path never re-introduces a
 *  "no filter" it did not carry). */
function deepFreezeFilter(filter: LayerFilter): LayerFilter;
function deepFreezeFilter(filter: LayerFilter | undefined): LayerFilter | undefined;
function deepFreezeFilter(filter: LayerFilter | undefined): LayerFilter | undefined {
  if (filter === undefined) return undefined;
  if (deeplyFrozenFilters.has(filter)) return filter;
  const seen = new WeakSet<object>();
  const visit = (value: unknown): void => {
    if (!isObjectLike(value) || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
    } else {
      for (const item of Object.values(value)) visit(item);
    }
    Object.freeze(value);
  };
  visit(filter);
  deeplyFrozenFilters.add(filter);
  return filter;
}

export { FILTER_GROUP, FILTER_KIND, FILTER_OP, deepFreezeFilter };
export type { FilterGroup, FilterOp };
