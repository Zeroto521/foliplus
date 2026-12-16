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
import { describe, expect, it } from "vitest";
import {
  LAYER_KIND,
  type LayerInfo,
  ORDER_KIND,
  type OrderDoc,
  resolveOrderView,
} from "#core/layer/index.js";

const FOLDERS = 80;
const LAYERS_PER_FOLDER = 10;
const GROUPS = 20;
const LAYERS_PER_GROUP = 15;
const ROOT_OVERLAYS = 500;
const ROOT_BASES = 300;
const WAKEUP_ROUNDS = 3;
const SAMPLE_ROUNDS = 7;

/** Hang detector for the 2000-node resolve median, not a slowdown bar:
 *  measured 120 ms idle and 550 ms under load. Update when the fixture or the
 *  resolve pipeline changes. */
const RESOLVE_2000_MEDIAN_CEILING_MS = 5000;

/** Fractional-rank stand-in: any strictly increasing per-parent rank string is
 *  equivalent for the walk, and the padded index keeps the sort stable. */
const rank = (index: number): string => `a${String(index).padStart(4, "0")}`;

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

/** Build the synthetic 2,000-node doc and the matching registry. Only the
 *  registry ids are present, so the resolve projects every node (no dormant
 *  rows) and the measured work is the full walk + projection + freeze. */
const buildFixture = (): { doc: OrderDoc; registry: LayerInfo[] } => {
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

  for (let f = 0; f < FOLDERS; f += 1) {
    const key = `folder:overlay:folders-${f}`;
    nodes[key] = {
      kind: ORDER_KIND.FOLDER,
      parent: null,
      rank: rank(rootIndex),
      name: `Folder ${f}`,
      role: "overlay",
    };
    rootIndex += 1;
    for (let l = 0; l < LAYERS_PER_FOLDER; l += 1) {
      addLeaf(`ov-f${f}-l${l}`, "overlay", key, l);
    }
  }
  for (let g = 0; g < GROUPS; g += 1) {
    const key = `group:groups-${g}`;
    nodes[key] = {
      kind: ORDER_KIND.GROUP,
      parent: null,
      rank: rank(rootIndex),
      name: `Group ${g}`,
    };
    rootIndex += 1;
    for (let l = 0; l < LAYERS_PER_GROUP; l += 1) {
      addLeaf(`base-g${g}-l${l}`, "base", key, l);
    }
  }
  for (let i = 0; i < ROOT_OVERLAYS; i += 1) {
    addLeaf(`ov-root-${i}`, "overlay", null, rootIndex);
    rootIndex += 1;
  }
  for (let i = 0; i < ROOT_BASES; i += 1) {
    addLeaf(`base-root-${i}`, "base", null, rootIndex);
    rootIndex += 1;
  }
  return { doc: { nodes }, registry };
};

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
      const { doc, registry } = buildFixture();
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
      // live in the PR body, not in a machine-speed bar.
      // This box is shared with other agents and the same call measured 120ms
      // idle vs 550ms under load, so the bar catches a hang, not a slowdown.
      expect(median).toBeLessThan(RESOLVE_2000_MEDIAN_CEILING_MS);
    },
  );
});
