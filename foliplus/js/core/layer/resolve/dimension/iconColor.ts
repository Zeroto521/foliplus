// core/layer/resolve/dimension/iconColor — the single read seam for a layer's icon glyph colour.
//
// The glyph paint has TWO stages with different absence semantics, and
// this seam owns both without collapsing them:
//   1. the intent segment — reported only when the user set at least
//      one axis (colour or opacity); this is the descriptor `value()`
//      shape, and its absence is meaningful (the face falls back);
//   2. the declared-or-author fallback — used only when the intent
//      segment is absent: colour is declared ?? author (a two-way pick, not a
//      per-axis merge), opacity is declared-only (the author tier has
//      no glyph opacity axis), and neither axis is invented here.
// The 100% opacity display default stays in the snapshot projection:
// a missing opacity reports `undefined` from this seam, never 100.
//
// Provenance deliberately does not live here: the snapshot provenance
// is derived by the control's prov()/valueSource walk, and a second
// derivation in the read seam would be a second source that can drift
// from it.
type IconColorInputs = {
  /** The stored intent axes (each present only when the user set it). */
  intent: { color?: string; opacity?: number };
  /** The declared glyph face axes (colour + alpha), when declared. */
  declared: { color?: string; opacity?: number };
  /** The author's captured glyph colour, when any leaf paints one. */
  authorColor: string | undefined;
};

/** Resolve a layer's effective icon glyph paint under the two-stage
 *  contract: an intent segment when any intent axis is set, else the
 *  declared-or-author fallback, else `undefined`. */
const iconColorOf = ({
  intent,
  declared,
  authorColor,
}: IconColorInputs): { color?: string; opacity?: number } | undefined => {
  if (intent.color !== undefined || intent.opacity !== undefined) {
    return { color: intent.color, opacity: intent.opacity };
  }
  const color = declared.color ?? authorColor;
  if (color === undefined && declared.opacity === undefined) return undefined;
  return { color, opacity: declared.opacity };
};

export { iconColorOf };
