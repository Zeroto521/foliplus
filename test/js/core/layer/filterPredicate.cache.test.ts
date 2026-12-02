// test/js/core/layer/filterPredicate.cache — three-dimensional predicate cache.
//
// The cache must rebuild exactly once when any of its three key dimensions
// changes, and never grow past its bound. Diagnostics are returned as a copy
// so production callers cannot reset the counters by accident.
import { describe, expect, it } from "vitest";
import {
  type FilterExpr,
  type LayerFilterFeatures,
  createFilterPredicateCache,
  filterPredicateSignature,
} from "#core/layer/index.js";

const fieldsOf = (numericFields: string[] = ["v"], enumFields: string[] = []): LayerFilterFeatures => ({
  features: [],
  total: 0,
  numericFields,
  enumFields,
  ranges: {},
  enumValues: {},
});

const between = (lo: number, hi: number): FilterExpr => ({
  kind: "atom",
  field: "v",
  op: "between",
  range: [lo, hi],
});

describe("filter predicate cache", () => {
  it("returns zero hidden leaves when no filter is set", () => {
    const cache = createFilterPredicateCache();
    expect(cache.compileHiddenSet(fieldsOf(), undefined, 1).size).toBe(0);
    expect(cache.stats().compiled).toBe(0);
  });

  it("reuses the same predicate across identical AST, fields and revision", () => {
    const cache = createFilterPredicateCache();
    const fields = fieldsOf();
    const filter = between(0, 10);
    cache.compileHiddenSet(fields, filter, 7);
    cache.compileHiddenSet(fields, filter, 7);
    cache.compileHiddenSet(fields, filter, 7);
    expect(cache.stats()).toEqual({ compiled: 1, hits: 2, evictions: 0 });
  });

  it("recompiles once when the revision bumps", () => {
    const cache = createFilterPredicateCache();
    const fields = fieldsOf();
    const filter = between(0, 10);
    cache.compileHiddenSet(fields, filter, 1);
    expect(filterPredicateSignature(filter, fields, 1)).not.toBe(
      filterPredicateSignature(filter, fields, 2),
    );
    cache.compileHiddenSet(fields, filter, 2);
    expect(cache.stats().compiled).toBe(2);
  });

  it("recompiles once when the AST changes", () => {
    const cache = createFilterPredicateCache();
    const fields = fieldsOf();
    cache.compileHiddenSet(fields, between(0, 10), 1);
    cache.compileHiddenSet(fields, between(0, 11), 1);
    expect(cache.stats().compiled).toBe(2);
  });

  it("recompiles once when the field domain changes", () => {
    const cache = createFilterPredicateCache();
    const filter = between(0, 10);
    cache.compileHiddenSet(fieldsOf(["v"], ["status"]), filter, 1);
    cache.compileHiddenSet(fieldsOf(["v"], []), filter, 1);
    expect(cache.stats().compiled).toBe(2);
  });

  it("stays bounded after 64 unique ASTs", () => {
    const cache = createFilterPredicateCache(4);
    for (let i = 0; i < 64; i += 1) {
      cache.compileHiddenSet(fieldsOf(), between(i, i + 1), 1);
    }
    expect(cache.size()).toBeLessThanOrEqual(4);
    expect(cache.stats().evictions).toBeGreaterThanOrEqual(60);
  });

  it("clear drops every cached predicate without changing diagnostics", () => {
    const cache = createFilterPredicateCache();
    cache.compileHiddenSet(fieldsOf(), between(0, 1), 1);
    const before = cache.stats();
    cache.clear();
    expect(cache.size()).toBe(0);
    expect(cache.stats()).toEqual({
      ...before,
      evictions: before.evictions + 1,
    });
  });
});
