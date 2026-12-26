// core/layer/resolve/dimension/size — the single read seam for a layer's size.
//
// The effective radius is the user's stored intent, else the author's
// captured radius (the control side supplies it as a plain number; the
// WeakMap/leaf walk that captures it stays control-side because it reads
// Leaflet leaves). This seam owns only the precedence: intent ?? author,
// so the descriptor value and any future core reader cannot drift.
//
// Provenance deliberately does not live here: the snapshot provenance is
// derived by the control's prov()/valueSource walk (intent-set → INTENT,
// else AUTHOR), and a second derivation in the read seam would be a
// second source that can drift from it.
type SizeInputs = {
  intent: number | undefined;
  /** The author's captured radius. Always a number in production: the
   *  control side falls back to the built-in default radius when no leaf
   *  carries one, so this tier never reports "absent". */
  author: number;
};

/** Resolve a layer's effective radius: the user's stored intent wins,
 *  else the author's radius. */
const sizeOf = ({ intent, author }: SizeInputs): number => intent ?? author;

export { sizeOf };
