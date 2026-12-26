// core/layer/resolve/dimension/size — the single read seam for a layer's size.
//
// The effective radius is the user's stored intent, else the author's
// captured radius (the control side supplies it as a plain number; the
// WeakMap/leaf walk that captures it stays control-side because it reads
// Leaflet leaves). This seam owns only the precedence: intent ?? author,
// so the descriptor value and any future core reader cannot drift.
import { STYLE_PROVENANCE, type StyleProvenance } from "#core/layer/const.js";

/** The three inputs of the size merge, lowest precedence first. `author`
 *  is always present in production (the control side falls back to the
 *  built-in default radius), so the resolution is never NONE there; the
 *  undefined arm exists for the pure contract's completeness. */
type SizeInputs = {
  intent: number | undefined;
  author: number | undefined;
};

/** The resolved radius plus who owns it. */
type SizeResolution = {
  value: number | undefined;
  provenance: StyleProvenance;
};

/** Resolve a layer's effective radius: the user's stored intent wins,
 *  else the author's radius. Provenance follows the shared rule
 *  (intent present → INTENT, else author present → AUTHOR, else NONE). */
const sizeOf = ({ intent, author }: SizeInputs): SizeResolution => {
  if (intent !== undefined) {
    return { value: intent, provenance: STYLE_PROVENANCE.INTENT };
  }
  if (author !== undefined) {
    return { value: author, provenance: STYLE_PROVENANCE.AUTHOR };
  }
  return { value: undefined, provenance: STYLE_PROVENANCE.NONE };
};

export { sizeOf };
