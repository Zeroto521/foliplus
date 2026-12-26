// test/js/perf/filterCompiled.bench — 12k features: interpreted vs compiled predicate.
// Numbers are reported to the console only; CI must not gate on wall-clock.
import { asLayer } from "#test/core/fixture.js";
import { describe, expect, it } from "vitest";
import {
  type LayerFilter,
  compiledMatches,
  filterLeafSet,
  matchesValues,
} from "#core/layer/index.js";

const N = 12000;
const features = Array.from({ length: N }, (_unused, i) => ({
  leaf: asLayer({ id: i }),
  fields: { v: i % 2000 },
}));
const steps: LayerFilter[] = Array.from({ length: 19 }, (_unused, i) => ({
  kind: "atom",
  field: "v",
  op: "between",
  range: [i * 10, i * 10 + 100],
}));
const timed = (run: () => void): number => {
  const start = performance.now();
  run();
  return Number((performance.now() - start).toFixed(2));
};

describe("compiled filter predicate 12k", () => {
  it("compiles once per key and matches the interpreted result", () => {
    const filter = steps[0] as LayerFilter;
    expect(compiledMatches({ v: 3 }, { ...filter } as LayerFilter)).toBe(
      compiledMatches({ v: 3 }, filter),
    );
    for (let i = 0; i < N; i += 997) {
      expect(compiledMatches(features[i].fields, filter)).toBe(
        matchesValues(features[i].fields, filter),
      );
    }
    let interpreted = 0;
    const direct = timed(() => {
      for (const step of steps) {
        for (const f of features) if (matchesValues(f.fields, step)) interpreted++;
      }
    });
    let compiledHits = 0;
    const fast = timed(() => {
      for (const step of steps) {
        for (const f of features) if (compiledMatches(f.fields, step)) compiledHits++;
      }
    });
    expect(compiledHits).toBe(interpreted);
    const hiddenDirect = filterLeafSet(features, filter).size;
    const hiddenCompiled = filterLeafSet(features, filter, { revision: 0 }).size;
    expect(hiddenCompiled).toBe(hiddenDirect);
    console.log(
      JSON.stringify({
        N,
        steps: steps.length,
        interpretedMs: direct,
        compiledMs: fast,
      }),
    );
  }, 60000);
});
