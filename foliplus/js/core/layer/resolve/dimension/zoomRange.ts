// core/layer/resolve/dimension/zoomRange — the single read seam for a layer's zoom range.
//
// The effective row endpoints come from three pure candidates the control
// side collects: the stored intent range, the author's declared range
// (already validated and intersected with the map rail by the control's
// declaration reader), and the map's own [mapMin, mapMax] band. This seam
// owns the three-branch synthesis the zoom-range row and the snapshot
// readout share, so the two cannot drift: stored intent wins (ordered and
// clamped into the band, collapsing onto the nearer end when the band lies
// entirely outside it); else the declaration intersected with the band
// (collapsing onto the nearest reachable bound when it cannot meet the
// band); else the full band.
//
// Provenance deliberately does not live here: the snapshot provenance is
// derived by the control's prov()/valueSource walk, and a second
// derivation in the read seam would be a second source that can drift
// from it. The collection contract keeps the tiers mutually exclusive
// exactly as the control collected them: when an intent range is stored
// the declared candidate is absent (the control passes `undefined`), so
// the branch taken here and the isIntentSet provenance verdict can never
// disagree about which tier supplied the value.
import type { AuthorZoomRange } from "#core/layer/model/layer.js";

/** The pure candidates of the zoom-range merge. `intent` is the stored
 *  `[lo, hi]` tuple exactly as persisted; `declared` is the author's
 *  `{min, max}` after the control-side declaration validation. The two
 *  are mutually exclusive by collection contract (see the header): a
 *  stored intent means the declared candidate is `undefined`. */
type ZoomRangeInputs = {
  intent: readonly [number, number] | undefined;
  declared: AuthorZoomRange | undefined;
  mapMin: number;
  mapMax: number;
};

/** Clamp a stored `[lo, hi]` into the map band, always ordered. A band lying
 *  entirely outside collapses onto the nearer map end. */
const clampIntentEndpoints = (
  stored: readonly [number, number],
  mapMin: number,
  mapMax: number,
): { min: number; max: number } => {
  const lo = Math.min(stored[0], stored[1]);
  const hi = Math.max(stored[0], stored[1]);
  const min = Math.max(lo, mapMin);
  const max = Math.min(hi, mapMax);
  if (min <= max) return { min, max };
  return hi <= mapMin ? { min: mapMin, max: mapMin } : { min: mapMax, max: mapMax };
};

/** Resolve a layer's effective zoom-range endpoints from its three pure
 *  candidates. */
const zoomRangeOf = ({
  intent,
  declared,
  mapMin,
  mapMax,
}: ZoomRangeInputs): { min: number; max: number } => {
  if (intent !== undefined) {
    return clampIntentEndpoints(intent, mapMin, mapMax);
  }
  if (declared !== undefined) {
    const lo = Math.max(declared.min, mapMin);
    const hi = Math.min(declared.max, mapMax);
    if (lo <= hi) return { min: lo, max: hi };
    const point = Math.min(Math.max(declared.min, mapMin), mapMax);
    return { min: point, max: point };
  }
  return { min: mapMin, max: mapMax };
};

export { zoomRangeOf };
