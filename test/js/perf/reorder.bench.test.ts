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
import { describe, expect, it } from "vitest";
import {
  LAYER_KIND,
  type LayerInfo,
  ORDER_KIND,
  type OrderDoc,
  resolveOrderView,
  stepNode,
} from "#core/layer/index.js";

const SCALES = [200, 1000, 5000] as const;
const WAKEUP_ROUNDS = 2;
const SAMPLE_ROUNDS = 5;

/** Fractional-rank stand-in: any strictly increasing per-parent rank string is
 *  equivalent for the walk, and the padded index keeps the sort stable. */
const rank = (index: number): string => `a${String(index).padStart(5, "0")}`;

const info = (id: string, role: "overlay" | "base"): LayerInfo =>
  ({
    id,
    name: id,
    authorName: id,
    layer: null,
    kind: LAYER_KIND.TILE,
    carrier: { layer: null },
    role,
    show: true,
    paneName: null,
    paneSpecs: [],
    iconSvg: null,
    type: null,
  }) as LayerInfo;

type Fixture = {
  doc: OrderDoc;
  registry: LayerInfo[];
  leaves: number;
  rootLayerKey: string;
};

/** Same composition ratio as the reviewed 2,000-node fixture: 4% folders with
 *  10 layers each, 1% groups with 15, 25% root overlays, 15% root bases. Every
 *  node is registered, so the resolve projects the whole document (no dormant
 *  rows) and the measured work is the walk + projection + freeze. */
const buildFixture = (scale: number): Fixture => {
  const folders = Math.round(scale / 25);
  const groups = Math.round(scale / 100);
  const rootOverlays = Math.round(scale / 4);
  const rootBases = Math.round(scale * 0.15);
  const nodes: OrderDoc["nodes"] = {};
  const registry: LayerInfo[] = [];
  let rootIndex = 0;

  const addLeaf = (
    id: string,
    role: "overlay" | "base",
    parent: string | null,
    index: number,
  ): void => {
    nodes[`layer:${id}`] = {
      kind: ORDER_KIND.LAYER,
      parent,
      rank: rank(index),
    };
    registry.push(info(id, role));
  };

  for (let f = 0; f < folders; f += 1) {
    const key = `folder:overlay:folders-${f}`;
    nodes[key] = {
      kind: ORDER_KIND.FOLDER,
      parent: null,
      rank: rank(rootIndex),
      name: `Folder ${f}`,
      role: "overlay",
    };
    rootIndex += 1;
    for (let l = 0; l < 10; l += 1) addLeaf(`ov-f${f}-l${l}`, "overlay", key, l);
  }
  for (let g = 0; g < groups; g += 1) {
    const key = `group:groups-${g}`;
    nodes[key] = {
      kind: ORDER_KIND.GROUP,
      parent: null,
      rank: rank(rootIndex),
      name: `Group ${g}`,
    };
    rootIndex += 1;
    for (let l = 0; l < 15; l += 1) addLeaf(`base-g${g}-l${l}`, "base", key, l);
  }
  for (let i = 0; i < rootOverlays; i += 1) {
    addLeaf(`ov-root-${i}`, "overlay", null, rootIndex);
    rootIndex += 1;
  }
  for (let i = 0; i < rootBases; i += 1) {
    addLeaf(`base-root-${i}`, "base", null, rootIndex);
    rootIndex += 1;
  }

  return {
    doc: { nodes },
    registry,
    leaves: registry.length,
    rootLayerKey: "layer:ov-root-0",
  };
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

      const resolve = measure(() => void resolveOrderView(doc, registry));
      const move = measure(() => void stepNode(doc, rootLayerKey, +1));
      const reorder = measure(() => {
        const moved = stepNode(doc, rootLayerKey, +1);
        resolveOrderView(moved, registry);
      });
      rows.push({ scale, resolve, move, reorder });
    }

    if (rows.some(row => !Number.isFinite(row.resolve) || row.resolve <= 0)) {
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
