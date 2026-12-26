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
// band); else the full band. Provenance follows the shared rule: intent
// present → INTENT, else declared present → AUTHOR (the declared tier
// reports as author on this surface, matching the control prov() walk),
// else AUTHOR over the full band.
import { STYLE_PROVENANCE, type StyleProvenance } from "#core/layer/const.js";
import type { AuthorZoomRange } from "#core/layer/model/layer.js";

/** The pure candidates of the zoom-range merge. `intent` is the stored
 *  `[lo, hi]` tuple exactly as persisted; `declared` is the author's
 *  `{min, max}` after the control-side declaration validation. */
type ZoomRangeInputs = {
  intent: readonly [number, number] | undefined;
  declared: AuthorZoomRange | undefined;
  mapMin: number;
  mapMax: number;
};

/** The resolved endpoints plus who owns them. */
type ZoomRangeResolution = {
  value: { min: number; max: number };
  provenance: StyleProvenance;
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
}: ZoomRangeInputs): ZoomRangeResolution => {
  if (intent !== undefined) {
    return {
      value: clampIntentEndpoints(intent, mapMin, mapMax),
      provenance: STYLE_PROVENANCE.INTENT,
    };
  }
  if (declared !== undefined) {
    const lo = Math.max(declared.min, mapMin);
    const hi = Math.min(declared.max, mapMax);
    if (lo <= hi) {
      return { value: { min: lo, max: hi }, provenance: STYLE_PROVENANCE.AUTHOR };
    }
    const point = Math.min(Math.max(declared.min, mapMin), mapMax);
    return { value: { min: point, max: point }, provenance: STYLE_PROVENANCE.AUTHOR };
  }
  return {
    value: { min: mapMin, max: mapMax },
    provenance: STYLE_PROVENANCE.AUTHOR,
  };
};

export { zoomRangeOf };
