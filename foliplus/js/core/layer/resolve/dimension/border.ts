// core/layer/resolve/dimension/border — the single typed write seam for a layer's border.
//
// Border is a style-value dimension with two owners: a vector layer stores the
// user's intent keys and paints through eachLayer, while a delegated layer
// (HeatmapControl) owns its own canvas and accepts the same canonical patch.
// labelPatch (the sibling seam) established the contract: only known keys are
// accepted, each keeps its type contract, the result is a sparse record that
// carries exactly the keys the patch supplied, and `changed` says whether any
// key landed, so a caller can refuse to record an empty write. Border follows
// the same shape, which is what keeps the vector and delegated write paths from
// drifting apart.
import { isFiniteNumber } from "#core/value/index.js";

/** One border write. Sparse on purpose: the component or the intent store owns
 *  the missing keys and must keep them. */
type BorderPatch = {
  color?: string;
  weight?: number;
};

/** Merge one user patch over a base border value. Unknown or wrong-typed keys
 *  are dropped, so a stray value never reaches persistence or a component. */
const borderPatch = (
  base: BorderPatch,
  patch: BorderPatch,
): { value: BorderPatch; changed: boolean } => {
  let value = base;
  if (typeof patch.color === "string") value = { ...value, color: patch.color };
  if (isFiniteNumber(patch.weight)) value = { ...value, weight: patch.weight };
  return { value, changed: value !== base };
};

/** Translate a component's delegated style-provider values into a border
 *  patch — the write-side counterpart of the read merge in controller.getStyle.
 *  A provider that publishes no border keys yields null, so a caller can skip
 *  the write entirely. */
const borderPatchFromProvider = (
  values: Readonly<Record<string, unknown>>,
): BorderPatch | null => {
  const patch: BorderPatch = {};
  if (typeof values.borderColor === "string") patch.color = values.borderColor;
  if (isFiniteNumber(values.borderWeight)) patch.weight = values.borderWeight;
  return Object.keys(patch).length > 0 ? patch : null;
};

export { borderPatch, borderPatchFromProvider };
export type { BorderPatch };
