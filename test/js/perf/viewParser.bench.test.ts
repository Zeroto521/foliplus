// Wall-clock benchmark for core/layer/resolve/view — resolveOrderView over a
// synthetic 2,000-node OrderDoc.
//
// Why this shape: the parser refactor (#2251) moved the whole resolve body into
// a ViewParser instance and added two Object.freeze calls (folderView/present).
// The decision rule was pre-set: a 2000-node resolve must not regress by more
// than 10% against the pre-refactor body. The three-way comparison (old body /
// ViewParser / freeze on-off) is a provenance record in the PR body; this file
// only pins the current path so a future regression has a same-machine
// baseline sample.
//
// The fixture is synthetic on purpose: 2,000 nodes is the scale the review
// asked for, and a hand-built doc keeps the benchmark independent of Leaflet
// and of any persisted layer_doc. Composition: 80 overlay folders x 10 layers,
// 20 base groups x 15 layers, 500 overlay root layers, 300 base root layers
// = 1,900 leaves + 100 branches = 2,000 nodes.
//
// Known boundary: a host whose clock does not advance skips the timing
// assertion at runtime (ctx.skip), so that run contributes no timing sample.
// The skip is deliberate (not a CI opt-out) and the functional suites still
// cover the code; this header records it so the gap is not silently lost.
import { buildOrderFixture } from "./fixture.js";
import { describe, expect, it } from "vitest";
import { resolveOrderView } from "#core/layer/index.js";
import { BUDGETS } from "#script/budget.mjs";

const FOLDERS = 80;
const LAYERS_PER_FOLDER = 10;
const GROUPS = 20;
const LAYERS_PER_GROUP = 15;
const ROOT_OVERLAYS = 500;
const ROOT_BASES = 300;
const WAKEUP_ROUNDS = 3;
const SAMPLE_ROUNDS = 7;

/** Hang detector for the 2000-node resolve median, not a slowdown bar.
 *  Calibration history: this call measured 120 ms idle and 550 ms under load
 *  before the resolve stopped scanning the node map once per parent; with the
 *  per-resolve children index it measures ~4-7 ms on this box. The ceiling stays
 *  two orders of magnitude above both on purpose - a complexity regression is
 *  caught by the deterministic read-count guard in
 *  test/js/core/layer/resolve/tree.reads.test.ts, not by this wall clock.
 *  Update when the fixture or the resolve pipeline changes. */
const RESOLVE_2000_MEDIAN_CEILING_MS = BUDGETS.perf.viewResolve2000MedianMs;

const NODE_TOTAL =
  FOLDERS * (1 + LAYERS_PER_FOLDER) +
  GROUPS * (1 + LAYERS_PER_GROUP) +
  ROOT_OVERLAYS +
  ROOT_BASES;
const LEAF_TOTAL =
  FOLDERS * LAYERS_PER_FOLDER + GROUPS * LAYERS_PER_GROUP + ROOT_OVERLAYS + ROOT_BASES;

describe("perf/view resolve @2000 nodes", () => {
  it(
    "parses the 2000-node doc in a stable median (3 warm-up + 7 rounds)",
    { timeout: 60_000 },
    ctx => {
      const { doc, registry } = buildOrderFixture({
        folders: FOLDERS,
        layersPerFolder: LAYERS_PER_FOLDER,
        groups: GROUPS,
        layersPerGroup: LAYERS_PER_GROUP,
        rootOverlays: ROOT_OVERLAYS,
        rootBases: ROOT_BASES,
        rankWidth: 4,
      });
      expect(Object.keys(doc.nodes)).toHaveLength(NODE_TOTAL);
      expect(registry).toHaveLength(LEAF_TOTAL);

      // Sanity: the timed call walks the whole document and projects every node.
      const probe = resolveOrderView(doc, registry);
      expect(probe.resolved.leaves).toHaveLength(LEAF_TOTAL);
      expect(probe.resolved.branches).toHaveLength(FOLDERS + GROUPS);
      expect(probe.entries.overlay.length + probe.entries.base.length).toBe(
        FOLDERS + ROOT_OVERLAYS + GROUPS + ROOT_BASES,
      );

      const timeOnce = (): number => {
        const start = performance.now();
        resolveOrderView(doc, registry);
        return performance.now() - start;
      };

      // Warm-up belongs to neither path: first-call JIT, the tree module's
      // per-document declaration-index cache and cache misses are folded here.
      for (let i = 0; i < WAKEUP_ROUNDS; i += 1) timeOnce();
      const samples: number[] = [];
      for (let i = 0; i < SAMPLE_ROUNDS; i += 1) samples.push(timeOnce());
      samples.sort((a, b) => a - b);
      const median = samples[(samples.length - 1) >> 1];

      console.log(
        `[view-parser bench] 2000-node resolveOrderView: median ${median.toFixed(3)}ms` +
          ` (min ${samples[0].toFixed(3)} / max ${samples[samples.length - 1].toFixed(3)}; ` +
          `${WAKEUP_ROUNDS} warm-up + ${SAMPLE_ROUNDS} rounds)`,
      );

      if (!Number.isFinite(median) || median <= 0) {
        ctx.skip("performance.now() did not advance; this host cannot time");
      }

      // Pathological ceiling only: the raw numbers and the three-way comparison
      // live in the PR body, not in a machine-speed bar. This box is shared
      // with other agents, so the bar catches a hang rather than a slowdown.
      expect(median).toBeLessThan(RESOLVE_2000_MEDIAN_CEILING_MS);
    },
  );
});
