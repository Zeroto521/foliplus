// ui/placement/index — the placement family's live import face.
//
// isDegenerate stays on ./placement.js instead of being forwarded here: it has
// no live consumer and is recorded in the dead-export baseline, so a second
// re-export would add another dead entry to the ledger. ui/index.ts keeps
// exporting it from the module that defines it.
export { computePlacement } from "./placement.js";
export { applyPlacement, placeSurface, viewportBounds } from "./placementAdapter.js";
