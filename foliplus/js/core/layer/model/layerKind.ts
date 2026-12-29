// core/layer/model/layerKind — the layer-kind facts table and the derived
// no-feature-tree kind set.
//
// LAYER_KIND_DESCRIPTOR is the one per-kind fact table: a kind either owns a
// feature tree (addressable geometry carrying `feature.properties`) or paints
// through a renderer / flat face / self-drawn canvas and exposes no individual
// features. NO_FEATURE_TREE_KINDS derives from it, so a kind gate elsewhere
// never restates the exclusion list and a new kind declares its fact once.
//
// It lives next to `LayerKind` (its element type) rather than in const.ts, so
// the vocabulary does not import back from its own type home.
import { LAYER_KIND } from "../const.js";
import type { LayerKind } from "./type.js";

/** Per-kind facts. `hasFeatureTree` is false for the kinds that own no feature
 *  tree — no addressable geometry and no `feature.properties`. A tile basemap
 *  paints through a renderer, a solid face is one flat fill, and a self-drawn
 *  canvas is imagery; none of the three exposes individual features. */
const LAYER_KIND_DESCRIPTOR = {
  [LAYER_KIND.TILE]: { hasFeatureTree: false },
  [LAYER_KIND.SOLID]: { hasFeatureTree: false },
  [LAYER_KIND.CANVAS]: { hasFeatureTree: false },
  [LAYER_KIND.VECTOR]: { hasFeatureTree: true },
  [LAYER_KIND.CLUSTER]: { hasFeatureTree: true },
  [LAYER_KIND.CUSTOM]: { hasFeatureTree: true },
} as const satisfies Record<LayerKind, { hasFeatureTree: boolean }>;

/** Layer kinds that own no feature tree — no addressable geometry and no
 *  `feature.properties`. A tile basemap paints through a renderer, a solid
 *  face is one flat fill, and a self-drawn canvas is imagery; none of the
 *  three exposes individual features. One set so a kind gate elsewhere does
 *  not restate it (HeatmapControl's point scan, LabelManager's label repaint). */
const NO_FEATURE_TREE_KINDS: ReadonlySet<LayerKind> = new Set<LayerKind>(
  Object.values(LAYER_KIND).filter(kind => !LAYER_KIND_DESCRIPTOR[kind].hasFeatureTree),
);

export { LAYER_KIND_DESCRIPTOR, NO_FEATURE_TREE_KINDS };
