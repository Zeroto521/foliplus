// core/layer/resolve/dimension/border — the single typed seams for a layer's border.
//
// Border is a style-value dimension with two owners: a vector layer stores the
// user's intent keys and paints through eachLayer, while a delegated layer
// (HeatmapControl) owns its own canvas and accepts the same canonical patch.
//
// Three seams live here with distinct roles, split by direction like label:
//   borderOf                read: intent ?? declared ?? author per key, with
//                           the mode derived from the merged result (the
//                           registered DimensionSpec.read)
//   borderPatch             write: one user patch → the stored record
//   borderPatchFromProvider write-back: provider keys → the patch a
//                           component's styleApply receives. The delegated
//                           provider MERGE onto the read value stays
//                           control-side in styleQuery (it is a carrier
//                           special case, not part of the single-owner
//                           three-tier synthesis).
//
// Provenance deliberately does not live in borderOf: the snapshot
// provenance is derived by the control's valueSource walk, and a
// second derivation in the read seam would be a second source.
//
// labelPatch (the sibling seam) established the write contract: only known
// keys are accepted, each keeps its type contract, the result is a sparse
// record that carries exactly the keys the patch supplied, and `changed`
// says whether any key landed, so a caller can refuse to record an empty
// write. Border follows the same shape, which is what keeps the vector and
// delegated write paths from drifting apart.
import { STYLE_MODE, type StyleMode, type ValueConfig } from "#core/layer/intent.js";
import { isFiniteNumber } from "#core/value/index.js";
import { isString } from "#platform/string.js";

/** One border write. Sparse on purpose: the component or the intent store owns
 *  the missing keys and must keep them. */
type BorderPatch = {
  color?: string;
  weight?: number;
};

/** One table for the two directions: the field name, its provider key and its
 *  type gate. A renamed provider key is one edit and both paths follow it. */
const BORDER_FIELDS = [
  {
    field: "color",
    provider: "borderColor",
    accept: isString,
  },
  { field: "weight", provider: "borderWeight", accept: isFiniteNumber },
] as const;

/** One border field spec, read off the table so the two write seams iterate
 *  the same closed set (a renamed provider key is one edit and both follow). */
type BorderField = (typeof BORDER_FIELDS)[number];

/** Merge one user patch over a base border value. Unknown or wrong-typed keys
 *  are dropped, so a stray value never reaches persistence or a component. */
const borderPatch = (
  base: BorderPatch,
  patch: BorderPatch,
): { value: BorderPatch; isChanged: boolean } => {
  let value = base;
  const source = patch as Record<string, unknown>;
  for (const spec of BORDER_FIELDS) {
    const fieldSpec = spec satisfies BorderField;
    const next = source[fieldSpec.field];
    if (fieldSpec.accept(next)) value = { ...value, [fieldSpec.field]: next };
  }
  return { value, isChanged: value !== base };
};

/** Translate a component's delegated style-provider values into a border
 *  patch — the write-side counterpart of the read merge in controller.getStyle.
 *  A provider that publishes no border keys yields null, so a caller can skip
 *  the write entirely. */
const borderPatchFromProvider = (
  values: Readonly<Record<string, unknown>>,
): BorderPatch | null => {
  const patch: Record<string, unknown> = {};
  for (const spec of BORDER_FIELDS) {
    const fieldSpec = spec satisfies BorderField;
    const next = values[fieldSpec.provider];
    if (fieldSpec.accept(next)) patch[fieldSpec.field] = next;
  }
  return Object.keys(patch).length > 0 ? (patch as BorderPatch) : null;
};

/** The pure candidates of the border merge, lowest precedence first. The
 *  author tier is the captured stroke paint as one record. */
type BorderInputs = {
  intent: {
    color?: string;
    weight?: number;
    mode?: StyleMode;
    value?: ValueConfig;
  };
  declared: {
    color?: string;
    weight?: number;
    mode?: StyleMode;
    value?: ValueConfig;
  };
  author: {
    color: string;
    weight: number;
  };
};

/** Resolve a layer's effective border paint (single owner, no provider
 *  merge): colour/weight merge intent ?? declared ?? author per key;
 *  the value config merges intent ?? declared; the mode is the merged
 *  explicit mode, else derived from the merged value's existence
 *  (value config present → "value", else "solid") — the one derivation
 *  the control-side `resolveStrokeMode` previously owned locally. */
const borderOf = ({
  intent,
  declared,
  author,
}: BorderInputs): {
  color: string;
  weight: number;
  mode: StyleMode;
  value: ValueConfig | undefined;
} => {
  const value = intent.value ?? declared.value;
  const mode =
    intent.mode ??
    declared.mode ??
    (value !== undefined ? STYLE_MODE.VALUE : STYLE_MODE.SOLID);
  return {
    color: intent.color ?? declared.color ?? author.color,
    weight: intent.weight ?? declared.weight ?? author.weight,
    mode,
    value,
  };
};

export { borderOf, borderPatch, borderPatchFromProvider };
export type { BorderPatch };
