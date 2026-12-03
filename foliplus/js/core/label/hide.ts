// core/label/hide — the single overlap predicate behind label collision planning.
import type { Box } from "./labelCollision.js";

/** A label is hidden only when horizontal overlap covers this fraction of the
 *  narrower label's width. 0.75 lets labels coexist during a light graze. */
const HIDE_OVERLAP = 0.75;

/** Horizontal overlap width of two boxes, or 0 when they do not overlap. */
const horizontalOverlap = (a: Box, b: Box): number =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));

/** Vertical overlap height of two boxes, or 0 when they do not overlap. */
const verticalOverlap = (a: Box, b: Box): number =>
  Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/** True when two labels overlap enough on screen to warrant hiding one.
 *  Symmetric by Math.min and the symmetric y-overlap test. */
const hides = (a: Box, b: Box, overlap: number = HIDE_OVERLAP): boolean =>
  verticalOverlap(a, b) > 0 && horizontalOverlap(a, b) >= Math.min(a.w, b.w) * overlap;

export { HIDE_OVERLAP, hides };
