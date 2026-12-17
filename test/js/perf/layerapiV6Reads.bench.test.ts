// test/js/perf/layerapiV6Reads.bench.test.ts - the v6 reads do not degrade with the layer count.
//
// What it protects: `layerIds` must be a cached frozen identity per registry
// revision, and `getExportFacts` must resolve by key - never scan the ordered
// layers array. The static half of that invariant is
// test/js/guard/layerapi-facts-producer.test.ts; this file is the wall-clock
// shadow.
//
// Provenance: the thresholds are provisional, derived from the v6 cost audit on
// this machine (layerInfoRegistry Map.get ~12 ns; an uncached map+freeze of 10k
// ids ~0.145 ms per read -> ~1.45 s for 10k reads; a layers.find scan of 10k
// entries ~129 us -> ~1.29 s for one 10k export round). The machine-relative
// RATIO is the primary criterion; the absolute caps are a regression shadow with
// >=4x headroom and must be refilled after the first same-machine measurement.
import {
  createLayerControllerFixture,
  teardownLayerControllerFixture,
} from "../control/LayerControl/controller.fixture.js";
import { describe, expect, it } from "vitest";
import type { LayerInfo } from "#core/layer/model/layer.js";
import { type LayerController } from "#control/LayerControl/controller.js";

/** 10k cached id reads: the uncached lower bound is ~1.45 s. */
const EXPECT_10K_READS_MS = 200;
/** One 10k export round: the O(n^2) lower bound is ~1.29 s. */
const EXPECT_FACTS_10K_MS = 250;
/** O(n) should read ~2 between 5k and 10k; O(n^2) reads ~4. */
const EXPECT_RATIO = 3;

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
  })) as unknown as LayerInfo[];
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
  "v6 reads keep their cost as the layer count grows",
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
        const t5k = exportRound(small);
        const t10k = exportRound(large);
        expect(t10k).toBeLessThan(EXPECT_FACTS_10K_MS);
        expect(t10k / Math.max(t5k, 1)).toBeLessThan(EXPECT_RATIO);
      } finally {
        teardownLayerControllerFixture(small);
        teardownLayerControllerFixture(large);
      }
    });
  },
);
