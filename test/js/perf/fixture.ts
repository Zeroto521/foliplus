// test/js/perf/fixture.ts
// One synthetic OrderDoc fixture for the wall-clock benchmarks.
//
// Both benchmarks time resolveOrderView over a synthetic tree with the
// reviewed composition ratio (4% folders x 10 layers, 1% groups x 15 layers,
// 25% root overlays, 15% root bases) and a registry holding exactly the leaf
// ids, so the resolve projects every node (no dormant rows) and the measured
// work is the full walk + projection + freeze. One builder means the two
// benchmarks cannot drift into measuring different work.
import { LAYER_KIND, ORDER_KIND, type OrderDoc } from "#core/layer/index.js";
import type { LayerInfo } from "#core/layer/model/layer.js";

/** Fractional-rank stand-in: any strictly increasing per-parent rank string is
 *  equivalent for the walk, and the padded index keeps the sort stable. */
const rank = (index: number, width: number): string =>
  `a${String(index).padStart(width, "0")}`;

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

/** One document's composition. Branch counts are node counts; root counts are
 *  leaves. `rankWidth` only has to fit the largest sibling index. */
type FixtureShape = {
  readonly folders: number;
  readonly layersPerFolder: number;
  readonly groups: number;
  readonly layersPerGroup: number;
  readonly rootOverlays: number;
  readonly rootBases: number;
  readonly rankWidth?: number;
};

type OrderFixture = {
  readonly doc: OrderDoc;
  readonly registry: LayerInfo[];
  readonly leaves: number;
  /** First root overlay, `""` when the shape has none: the node a move or
   *  reorder benchmark steps. */
  readonly rootLayerKey: string;
};

const buildOrderFixture = (shape: FixtureShape): OrderFixture => {
  const {
    folders,
    layersPerFolder,
    groups,
    layersPerGroup,
    rootOverlays,
    rootBases,
    rankWidth = 5,
  } = shape;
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
      rank: rank(index, rankWidth),
    };
    registry.push(info(id, role));
  };

  for (let f = 0; f < folders; f += 1) {
    const key = `folder:overlay:folders-${f}`;
    nodes[key] = {
      kind: ORDER_KIND.FOLDER,
      parent: null,
      rank: rank(rootIndex, rankWidth),
      name: `Folder ${f}`,
      role: "overlay",
    };
    rootIndex += 1;
    for (let l = 0; l < layersPerFolder; l += 1) {
      addLeaf(`ov-f${f}-l${l}`, "overlay", key, l);
    }
  }
  for (let g = 0; g < groups; g += 1) {
    const key = `group:groups-${g}`;
    nodes[key] = {
      kind: ORDER_KIND.GROUP,
      parent: null,
      rank: rank(rootIndex, rankWidth),
      name: `Group ${g}`,
    };
    rootIndex += 1;
    for (let l = 0; l < layersPerGroup; l += 1) {
      addLeaf(`base-g${g}-l${l}`, "base", key, l);
    }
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
    rootLayerKey: rootOverlays > 0 ? "layer:ov-root-0" : "",
  };
};

export { buildOrderFixture };
export type { FixtureShape, OrderFixture };
