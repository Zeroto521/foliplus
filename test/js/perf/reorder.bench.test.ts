// test/js/perf/reorder.bench.test.ts
// Wall-clock benchmark for the order/reorder round at 200 / 1k / 5k nodes.
//
// Why this shape: the design note's 200/1k/5k numbers are a 2026-11-27 sample
// from a local scratch script that mirrored a module since deleted - they are
// provenance, not a reproduction. This benchmark pins the *current* resolve
// path at those three scales with the estimator the other perf files use
// (warm-up + median) and REPORTS the milliseconds instead of asserting them:
// a fixed ceiling measures the host, not the code.
//
// Timed per scale, on the same synthetic document:
//   resolve  resolveOrderView(doc, registry) - the one projection entry;
//   move     stepNode(doc, rootLayerKey, +1) - the command half (doc clone
//            plus the ordered-children scan);
//   reorder  move then resolve - one full reorder round.
//
// The only hard assertion is structural (every registered leaf is projected at
// every scale). There is deliberately no ratio gate: the current resolve is
// already superlinear by known debt (childrenOf scans the node table for every
// parent, measured ~12x per-node from 200 to 5k), which is the same order the
// old O(N^2 log N) comparator bug produced - a wall-clock ratio cannot separate
// them. The machine-independent pin for that bug is the byRank order-argument
// guard (test/js/guard/layer-children-order-param.test.ts), not a timer.
//
// Known boundary: a host whose clock does not advance skips the timing smoke
// at runtime (ctx.skip), so that run contributes no timing sample.
import { type OrderFixture, buildOrderFixture } from "./fixture.js";
import { describe, expect, it } from "vitest";
import { resolveOrderView, stepNode } from "#core/layer/index.js";

const SCALES = [200, 1000, 5000] as const;
const WAKEUP_ROUNDS = 2;
const SAMPLE_ROUNDS = 5;

type Fixture = OrderFixture;

/** Same composition ratio as the reviewed 2,000-node fixture: 4% folders with
 *  10 layers each, 1% groups with 15, 25% root overlays, 15% root bases. */
const buildFixture = (scale: number): Fixture => {
  const fixture = buildOrderFixture({
    folders: Math.round(scale / 25),
    layersPerFolder: 10,
    groups: Math.round(scale / 100),
    layersPerGroup: 15,
    rootOverlays: Math.round(scale / 4),
    rootBases: Math.round(scale * 0.15),
    rankWidth: 5,
  });
  if (fixture.rootLayerKey === "") {
    throw new Error("the reorder fixture needs a root overlay");
  }
  return fixture;
};

const timeOnce = (run: () => void): number => {
  const start = performance.now();
  run();
  return performance.now() - start;
};

const medianOf = (samples: number[]): number => {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[(sorted.length - 1) >> 1];
};

/** Warm up first (JIT, the tree module's declaration-index cache) so the
 *  samples measure the steady path, then take the median of the rounds. */
const measure = (run: () => void): number => {
  for (let i = 0; i < WAKEUP_ROUNDS; i += 1) timeOnce(run);
  const samples: number[] = [];
  for (let i = 0; i < SAMPLE_ROUNDS; i += 1) samples.push(timeOnce(run));
  return medianOf(samples);
};

describe("perf/order reorder @200/1k/5k nodes", { timeout: 120_000 }, () => {
  it("projects every node at each scale and reports the round cost", ctx => {
    const rows: Array<{
      scale: number;
      resolve: number;
      move: number;
      reorder: number;
    }> = [];
    for (const scale of SCALES) {
      const { doc, registry, leaves, rootLayerKey } = buildFixture(scale);
      // Sanity: the timed call walks the whole document and projects every node.
      expect(resolveOrderView(doc, registry).resolved.leaves).toHaveLength(leaves);

      // The move/reorder timings must not measure a clamp at the sibling-list
      // end: step once and pin that the node really left its old position.
      const before = doc.nodes[rootLayerKey]!;
      const movedOnce = stepNode(doc, rootLayerKey, +1);
      expect(movedOnce).not.toBe(doc);
      expect(movedOnce.nodes[rootLayerKey]!.rank).not.toBe(before.rank);
      const nextSibling = Object.values(doc.nodes)
        .filter(node => node.parent === null && node.rank > before.rank)
        .sort((a, b) => a.rank.localeCompare(b.rank))[0];
      expect(nextSibling).toBeDefined();
      expect(movedOnce.nodes[rootLayerKey]!.rank > nextSibling!.rank).toBe(true);

      const resolve = measure(() => void resolveOrderView(doc, registry));
      const move = measure(() => void stepNode(doc, rootLayerKey, +1));
      const reorder = measure(() => {
        const moved = stepNode(doc, rootLayerKey, +1);
        resolveOrderView(moved, registry);
      });
      rows.push({ scale, resolve, move, reorder });
    }

    const timed = (ms: number): boolean => Number.isFinite(ms) && ms > 0;
    if (
      rows.some(row => !timed(row.resolve) || !timed(row.move) || !timed(row.reorder))
    ) {
      ctx.skip("performance.now() did not advance; this host cannot time");
      return;
    }

    for (const row of rows) {
      console.log(
        `[order bench] ${String(row.scale).padStart(5)} nodes: resolve ${row.resolve.toFixed(3)}ms` +
          ` (${((row.resolve * 1e3) / row.scale).toFixed(3)}us/node), move ${row.move.toFixed(3)}ms,` +
          ` reorder ${row.reorder.toFixed(3)}ms`,
      );
    }
  });
});
