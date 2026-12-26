// core/layer/resolve/dimension/markerColor — the single read seam for a layer's marker chassis colour.
//
// Same two-stage shape as iconColor, kept as its own module with its
// own types (the two dimensions paint different faces — sprite chassis
// vs glyph — and a shared generic would trade precision for brevity):
//   1. the intent segment — reported only when the user set at least
//      one axis (chassis colour or opacity); the descriptor `value()`
//      shape, whose absence is meaningful;
//   2. the fallback — used only when the intent segment is absent: colour is
//      declared ?? author, where the author candidate the control
//      collects is ALREADY the resolved carrier paint (author chassis,
//      else declared, else the awesome-markers default blue), so the
//      pick is identity-peeling rather than a second resolution.
//      Opacity is declared-only (the carrier has no chassis-opacity
//      author axis). The 100% display default stays in the snapshot
//      projection, never here.
//
// Provenance deliberately does not live here: the snapshot provenance
// is derived by the control's prov()/valueSource walk, and a second
// derivation in the read seam would be a second source that can drift
// from it.
type MarkerColorInputs = {
  /** The stored intent axes (each present only when the user set it). */
  intent: { color?: string; opacity?: number };
  /** The declared chassis axes (hex + alpha), when declared. */
  declared: { color?: string; opacity?: number };
  /** The resolved carrier chassis colour (author / declared / default,
   *  already composed control-side), when a layer exists. */
  authorColor: string | undefined;
};

/** Resolve a layer's effective marker chassis paint under the
 *  two-stage contract: an intent segment when any intent axis is set,
 *  else the declared-or-resolved fallback, else `undefined`. */
const markerColorOf = ({
  intent,
  declared,
  authorColor,
}: MarkerColorInputs): { color?: string; opacity?: number } | undefined => {
  if (intent.color !== undefined || intent.opacity !== undefined) {
    return { color: intent.color, opacity: intent.opacity };
  }
  const color = declared.color ?? authorColor;
  if (color === undefined && declared.opacity === undefined) return undefined;
  return { color, opacity: declared.opacity };
};

export { markerColorOf };
