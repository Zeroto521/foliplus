// core/layer/visibility — the single-source "is it visible now" aggregation.
//
// resolveVisibility ANDs the independent visibility factors and names the
// FIRST false one. It is pure over an input record: the caller (LayerApi
// visibilityOf, or a control that reads its own sources) gathers each factor
// from its single source and delegates the composition here. Keeping it pure
// and DOM-free lets Heatmap/Measure - which do not all go through LayerApi -
// reuse the same composition without a second copy of the AND + reason logic.
//
// Two named projections answer the two questions the panel actually asks,
// each a subset of the same factors:
//
//   paintProjection   = container*zoom*opacity (the basemap hatch)
//   labelProjection   = container*focus        (label rendering)
//
// A projection never re-derives its factors: it reads the SAME record the
// caller assembled for resolveVisibility, so the two answers cannot drift.
import { LAYER_REASON } from "./query/public.js";

/** Why a layer is not visible right now: a subset of LAYER_REASON.visibility.
 *  The fixed evaluation order below is part of the contract: a caller can
 *  branch on the reason knowing it names the first failing factor. */
type VisibilityReasonCode =
  (typeof LAYER_REASON.visibility)[keyof typeof LAYER_REASON.visibility];

/** The independent visibility factors, gathered by the caller.
 *
 *  - isDeclared (actually intent): the intent fact (user choice, else the author's declared
 *    default) - the effective declared default, i.e. the user's intent when one
 *    exists, else the author's declaration. This is the panel checkbox's fact,
 *    NOT the map membership.
 *  - container: the effective container face - on the map and not carrying the
 *    HIDDEN class. This is the rendered truth for canvas-only surfaces.
 *  - zoom: inside the layer's own minZoom/maxZoom (a tile-layer gate; vector
 *    layers render at any zoom and pass this by construction).
 *  - opacity: the resolved opacity is > 0 (a fully transparent layer paints
 *    nothing even though it is on the map).
 *  - filter: not hidden by the layer's current feature filter (feature-level).
 *
 *  There is deliberately no ancestor factor: a folded ancestor hides its
 *  rows in the panel projection (RowModel.isHiddenByAncestor), never on the
 *  map container, so no caller could observe a fold from the map side and
 *  the old always-true factor only carried dead weight. The former
 *  LAYER_REASON.visibility.ANCESTOR code was removed from the published
 *  vocabulary with that factor.
 */
type VisibilityFactors = {
  isDeclared: boolean;
  container: boolean;
  zoom: boolean;
  opacity: boolean;
  filter: boolean;
};

/** The single-source visibility answer. isVisible is true only when every
 *  factor holds; reason names the first false one (or null when isVisible). */
type VisibilityQuery = {
  isVisible: boolean;
  factors: VisibilityFactors;
  reason: VisibilityReasonCode | null;
};

/** The fixed evaluation order for the reason. Declared first because it is the
 *  user's own choice (the most actionable), then container, then zoom, then
 *  opacity, then filter (the most indirect). */
const REASON_ORDER: ReadonlyArray<{
  factor: keyof VisibilityFactors;
  reason: VisibilityReasonCode;
}> = [
  { factor: "isDeclared", reason: LAYER_REASON.visibility.DECLARED },
  { factor: "container", reason: LAYER_REASON.visibility.CONTAINER },
  { factor: "zoom", reason: LAYER_REASON.visibility.ZOOM },
  { factor: "opacity", reason: LAYER_REASON.visibility.OPACITY },
  { factor: "filter", reason: LAYER_REASON.visibility.FILTER },
];

/** AND every factor; name the first false one. Pure - no DOM, no map. */
const resolveVisibility = (factors: VisibilityFactors): VisibilityQuery => {
  let reason: VisibilityReasonCode | null = null;
  for (const { factor, reason: code } of REASON_ORDER) {
    if (!factors[factor]) {
      reason = code;
      break;
    }
  }
  return { isVisible: reason === null, factors, reason };
};

/** The basemap-hatch answer: on the map, in range, and not fully transparent.
 *  isDeclared is deliberately excluded - a basemap can be "checked" yet absent
 *  from the screen (outside its zoom range, off the map, opacity 0), and the
 *  hatch judges the paint observation, not the intent flag. */
const paintProjection = (f: VisibilityFactors): boolean =>
  f.container && f.zoom && f.opacity;

/** The label-rendering answer: on the map and (while a focus is active) the
 *  spotlighted layer. Vector canvas has no zoom gate, so zoom is excluded. */
const labelProjection = (f: VisibilityFactors, isFocused: boolean): boolean =>
  f.container && isFocused;

/** @internal - LayerControl-private composition; not part of the public LayerApi. */
export { labelProjection, paintProjection, resolveVisibility };
export type { VisibilityFactors, VisibilityQuery };
