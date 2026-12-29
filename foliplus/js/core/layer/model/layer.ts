// core/layer/model/layer — layer identity, authoring and carrier contracts,
// plus the kind exclusion set that reads them.
// Transient home; no logic. Final ownership follows the runtime split.
import { LAYER_KIND } from "../const.js";
import type { LayerKind } from "./type.js";

/** Layer kinds that own no feature tree — no addressable geometry and no
 *  `feature.properties`. A tile basemap paints through a renderer, a solid
 *  face is one flat fill, and a self-drawn canvas is imagery; none of the
 *  three exposes individual features. One triple so a kind gate elsewhere does
 *  not restate it (HeatmapControl's point scan, LabelManager's label repaint).
 *  It lives next to `LayerKind` (its element type) rather than in const.ts, so
 *  the vocabulary does not import back from its own type home. */
const NO_FEATURE_TREE_KINDS: ReadonlySet<LayerKind> = new Set<LayerKind>([
  LAYER_KIND.TILE,
  LAYER_KIND.SOLID,
  LAYER_KIND.CANVAS,
]);

export { NO_FEATURE_TREE_KINDS };
