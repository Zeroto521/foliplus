// test/js/core/layer/filterPredicate.bench — 12k scan timing, reporting only.
//
// Wall-clock numbers vary with machine load, so CI asserts only set equality
// and a loose upper bound. The measured median/p95 are printed for the
// benchmark report; this test is not a performance gate.
import { describe, expect, it } from "vitest";
import {
  type LayerFilterFeatures,
  compileFilter,
  createFilterPredicateCache,
  filterLeafSet,
  matchesValues,
} from "#core/layer/index.js";

const N = 12000;
const features = Array.from({ length: N }, (_unused, i) => ({
  leaf: { stamp: i } as unknown as L.Layer,
  fields: { v: i % 2000, status: String.fromCharCode(97 + (i % 6)) },
}));
const snapshot: LayerFilterFeatures = {
  features,
  total: N,
  numericFields: ["v"],
  enumFields: ["status"],
  ranges: { v: [0, 1999] },
  enumValues: { status: ["a", "b", "c", "d", "e", "f"] },
};
const filter = {
  kind: "and",
  children: [
    {
      kind: "or",
      children: [
        { kind: "atom", field: "v", op: "between", range: [100, 900] } as const,
        { kind: "atom", field: "v", op: "in", values: [3, 17, 91, 455, 1201, 1777] } as const,
      ],
    },
    { kind: "enum", field: "status", values: ["a", "b", "c", "d", "e", "f"] } as const,
  ],
} as const;

const timed = (run: () => void): number => {
  const start = performance.now();
  run();
  return performance.now() - start;
};
const median = (xs: number[]): number =>
  [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
const p95 = (xs: number[]): number =>
  [...xs].sort((a, b) => a - b)[Math.floor(xs.length * 0.95)] ?? 0;

describe("12k compiled scan", () => {
  it("matches the interpreted hidden set and stays comfortably bounded", () => {
    const cache = createFilterPredicateCache();
    const interpreted = filterLeafSet(features, filter);
    const compiledHidden = () => cache.compileHiddenSet(snapshot, filter, 1);
    expect([...compiledHidden()].sort()).toEqual([...interpreted].sort());
    expect(compileFilter(filter)({ v: 500, status: "a" })).toBe(true);
    expect(matchesValues({ v: 500, status: "a" }, filter)).toBe(true);

    for (let i = 0; i < 5; i += 1) {
      filterLeafSet(features, filter);
      compiledHidden();
    }
    const interpretedTimes = Array.from({ length: 20 }, () => timed(() => filterLeafSet(features, filter)));
    const compiledTimes = Array.from({ length: 20 }, () => timed(compiledHidden));
    const iMed = median(interpretedTimes);
    const cMed = median(compiledTimes);
    console.log(
      `12k scan median/p95 ms: interpreted ${iMed.toFixed(3)}/${p95(interpretedTimes).toFixed(3)}, compiled ${cMed.toFixed(3)}/${p95(compiledTimes).toFixed(3)}`,
    );
    expect(cMed).toBeLessThan(20);
  });
});
