// core/layer/command/visibilityPolicy — the pure intent/policy/effective rule.
//
// `effectiveShown = intent && policy` is the one formula the map write, the
// row face and the basemap hatch all read. It lives here so a policy sweep
// (focus, zoom range) and a carrier commit cannot drift into two expressions.
// The caller gathers the runtime facts (map rail, stored/author range, focus);
// this module decides. Nothing here touches the map or the DOM.
type ZoomRange = readonly [number, number];

/** The zoom-range policy inputs. `authorRange` is the author's declaration as
 *  the policy sees it (already validated and degraded to "undeclared" by the
 *  caller when it cannot meet the map rail); `storedRange` is the user's
 *  persisted choice and wins when present. */
type ZoomPolicyInput = {
  storedRange: ZoomRange | undefined;
  authorRange: ZoomRange | undefined;
  mapMin: number;
  mapMax: number;
  zoom: number;
};

/** The policy inputs for one layer: focus suspends the range gate for every
 *  layer while a focus is active, exactly as the panel has always behaved. */
type VisibilityPolicyInput = ZoomPolicyInput & { isFocused: boolean };

/** Clamp a range onto the map's own rail. Display/policy step only: the
 *  declared values are never rewritten, so a basemap switch restores them. */
const clampRangeToMap = (
  range: ZoomRange,
  mapMin: number,
  mapMax: number,
): ZoomRange => [Math.max(range[0], mapMin), Math.min(range[1], mapMax)];

/** Whether a clamped range covers the current zoom. An inverted range (the
 *  map rail moved past both endpoints) covers nothing. */
const rangeCoversZoom = (range: ZoomRange, zoom: number): boolean =>
  range[0] <= range[1] && zoom >= range[0] && zoom <= range[1];

/** The zoom-range half of the policy: the user's stored range when it exists,
 *  otherwise the author's declaration, otherwise unconstrained. */
const inZoomRange = (input: ZoomPolicyInput): boolean => {
  const range = input.storedRange ?? input.authorRange;
  if (!range) return true;
  return rangeCoversZoom(
    clampRangeToMap(range, input.mapMin, input.mapMax),
    input.zoom,
  );
};

/** The whole policy: focus suspends the range gate, otherwise the range wins. */
const composeVisibilityPolicy = (input: VisibilityPolicyInput): boolean =>
  input.isFocused || inZoomRange(input);

export { composeVisibilityPolicy, inZoomRange };
