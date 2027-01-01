// test/js/perf/layerReadCosts.bench.test.ts - the read slots do not degrade with the layer count.
//
// What it protects: `layerIds` must be a cached frozen identity per registry
// revision, and `getExportFacts` must resolve by key - never scan the ordered
// layers array. The static half of that invariant is
// test/js/guard/layerapi-facts-producer.test.ts; this file is the wall-clock
// shadow.
//
// Provenance: the thresholds were refilled from the first same-machine
// measurement of this file on 2026-12-17 (22 cores, ~15% load, median of 3
// single-worker runs): layerIds 10k reads 0.301 ms (cap 50 ms, ~166x), one 10k
// export round 1.295 ms (cap 100 ms, ~77x), 5k->10k ratio 1.084 (cap 3). The
// bounds that motivate them: an uncached map+freeze of 10k ids ~0.145 ms per
// read -> ~1.45 s for 10k reads; a layers.find scan of 10k entries ~129 us ->
// ~1.29 s for one 10k export round. The machine-relative RATIO is the primary
// criterion; the absolute caps are a regression shadow kept far above both the
// measured value and the O(n^2) signal.
import {
  createLayerControllerFixture,
  teardownLayerControllerFixture,
} from "../control/LayerControl/controller.fixture.js";
import { describe, expect, it } from "vitest";
import type { LayerRecord } from "#core/layer/index.js";
import type { LayerController } from "#control/LayerControl/controller.js";
import { BUDGETS } from "#script/budget.mjs";

/** 10k cached id reads: the uncached lower bound is ~1.45 s. */
const EXPECT_10K_READS_MS = BUDGETS.perf.layerReads10kMs;
/** One 10k export round: the O(n^2) lower bound is ~1.29 s. */
const EXPECT_FACTS_10K_MS = BUDGETS.perf.facts10kMs;
/** A cached read is ~1 at both sizes; O(n^2) reads ~4. */
const EXPECT_RATIO = BUDGETS.perf.factsRatioMax;

const time = (run: () => void): number => {
  const start = performance.now();
  run();
  return performance.now() - start;
};

/** The controller fixture plus `n` extra light layers (no carrier: this times
 *  the id lookup path, which is exactly the producer's key-addressed read). */
const controllerWith = (n: number): LayerController => {
  const data = Array.from({ length: n }, (_, i) => ({
    id: `bench-layer-${i}`,
    name: `Bench ${i}`,
    role: "overlay",
  })) as LayerRecord[];
  const { manager } = createLayerControllerFixture(data);
  return manager;
};

/** One export walk: every id in registry order, reading its facts. Returns the
 *  elapsed milliseconds; the resolved count is asserted, so the walk cannot
 *  shrink to a no-op and still report a time. */
const exportRound = (manager: LayerController): number => {
  const ids = manager.layerIds;
  let resolved = 0;
  const elapsed = time(() => {
    for (const id of ids) if (manager.getExportFacts(id) !== null) resolved += 1;
  });
  // A fact, not a tautology: the id view and the registry resolve agree.
  expect(resolved).toBe(ids.length);
  return elapsed;
};

describe(
  "read slots keep their cost as the layer count grows",
  { timeout: 120_000 },
  () => {
    it("layerIds answers 10k reads from one cached identity", () => {
      const manager = controllerWith(10_000);
      try {
        const ids = manager.layerIds;
        expect(manager.layerIds).toBe(ids);
        const elapsed = time(() => {
          for (let i = 0; i < 10_000; i += 1) {
            if (manager.layerIds !== ids) throw new Error("identity changed at read");
          }
        });
        expect(elapsed).toBeLessThan(EXPECT_10K_READS_MS);
      } finally {
        teardownLayerControllerFixture(manager);
      }
    });

    it("one export round stays linear in the layer count", () => {
      const small = controllerWith(5_000);
      const large = controllerWith(10_000);
      try {
        // Warm the id projection once, then measure the round.
        exportRound(small);
        exportRound(large);
        // One round is sub-millisecond and noisy. The samples are interleaved
        // (so a load spike hits both sizes alike) and each size keeps its
        // minimum: the fastest round is the closest estimate of the real cost.
        // This does not weaken the death test - an O(n^2) round cannot produce
        // a small minimum ratio, because the work itself is four times larger.
        let t5k = Infinity;
        let t10k = Infinity;
        for (let round = 0; round < 5; round += 1) {
          t5k = Math.min(t5k, exportRound(small));
          t10k = Math.min(t10k, exportRound(large));
        }
        expect(t5k).toBeGreaterThan(0);
        expect(t10k).toBeLessThan(EXPECT_FACTS_10K_MS);
        expect(t10k / t5k).toBeLessThan(EXPECT_RATIO);
      } finally {
        teardownLayerControllerFixture(small);
        teardownLayerControllerFixture(large);
      }
    });
  },
);
