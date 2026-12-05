// core/layer/resolve/dimension/label — the single read seam for a layer's label config.
//
// Label is a content dimension: the effective value is built-in defaults then the
// author's declaration then the user's stored choice, and a delegated layer
// (Heatmap/Measure) hands its own values through the styleProvider keys. Both
// merges live here, so getStyle, the label manager's readers and the panel
// descriptor agree by construction: nothing downstream re-derives the
// precedence or re-maps a provider key.
import { STYLE_PROVENANCE } from "#core/layer/const.js";
import type { LabelConfig } from "#core/layer/intent.js";
import type { StyleProvenance } from "#core/layer/query/type.js";
import { isFiniteNumber } from "#core/value/index.js";
import type { NumberStyle } from "#foliplus/config-schema.js";
import { NUMBER_FORMAT } from "#platform/format.js";

/** The three inputs of the label merge, lowest precedence first. An absent or
 *  empty record means that layer of the merge contributed nothing: a partial
 *  declaration may name only the keys Python's normaliser accepted, and an
 *  absent key must stay absent so the default below it survives. */
type LabelInputs = {
  defaults: LabelConfig;
  declared?: Partial<LabelConfig> | undefined;
  intent?: Partial<LabelConfig> | undefined;
};

/** The resolved label value plus who owns it. NONE is the gate's answer, not
 *  this seam's: a caller that rejects the surface overrides the provenance. */
type LabelResolution = {
  value: LabelConfig;
  provenance: StyleProvenance;
};

const isSet = (record: Partial<LabelConfig> | undefined): boolean =>
  record !== undefined && Object.keys(record).length > 0;

/** Resolve a layer's label config from the caller's three inputs. The merge
 *  order IS the contract (defaults, then declared, then intent); provenance
 *  reports the highest input that contributed any key, so a declaration the
 *  user has never touched reads "declared" and the built-in defaults read
 *  "author". */
const labelOf = ({ defaults, declared, intent }: LabelInputs): LabelResolution => ({
  value: { ...defaults, ...declared, ...intent },
  provenance: isSet(intent)
    ? STYLE_PROVENANCE.INTENT
    : isSet(declared)
      ? STYLE_PROVENANCE.DECLARED
      : STYLE_PROVENANCE.AUTHOR,
});

const isNumberStyle = (value: unknown): value is NumberStyle =>
  (Object.values(NUMBER_FORMAT) as readonly unknown[]).includes(value);

/** One delegated provider key and how it lands on the label config. The
 *  provider's vocabulary (labelShow/labelColor/...) is translated here and
 *  nowhere else; each merge keeps the field's type contract, so a stray value
 *  is dropped rather than written into the snapshot. */
type LabelProviderSpec = {
  key: string;
  merge: (config: LabelConfig, value: unknown) => LabelConfig | null;
};

const LABEL_PROVIDER_KEYS: readonly LabelProviderSpec[] = [
  {
    key: "labelShow",
    merge: (config, v) => (typeof v === "boolean" ? { ...config, show: v } : null),
  },
  {
    key: "labelColor",
    merge: (config, v) => (typeof v === "string" ? { ...config, color: v } : null),
  },
  {
    key: "labelSize",
    merge: (config, v) => (typeof v === "number" ? { ...config, size: v } : null),
  },
  {
    key: "labelFormat",
    merge: (config, v) => (isNumberStyle(v) ? { ...config, format: v } : null),
  },
  {
    key: "labelCollide",
    merge: (config, v) => (typeof v === "boolean" ? { ...config, collide: v } : null),
  },
];

/** Config key → delegated provider key. One table for the read merge below
 *  and the write-back translation, so a renamed provider key is one edit. */
const PROVIDER_KEY_OF = {
  show: "labelShow",
  color: "labelColor",
  size: "labelSize",
  format: "labelFormat",
  collide: "labelCollide",
} as const;

/** Overlay a delegated provider's label keys on a resolved label value. A
 *  provider value is the component's own declared/live state, not
 *  LayerControl intent, so a supplied key reports "declared"; the extra
 *  supplied flag lets the caller override a capability gate the component
 *  cannot express here, and a provider that supplies nothing leaves the base
 *  provenance unchanged. */
const labelFromProvider = (
  base: LabelResolution,
  values: Readonly<Record<string, unknown>>,
): LabelResolution & { supplied: boolean } => {
  let value = base.value;
  let supplied = false;
  for (const spec of LABEL_PROVIDER_KEYS) {
    const next = spec.merge(value, values[spec.key]);
    if (next === null) continue;
    value = next;
    supplied = true;
  }
  return {
    value,
    provenance: supplied ? STYLE_PROVENANCE.DECLARED : base.provenance,
    supplied,
  };
};

/** The write-side counterpart of labelOf: merge one user patch over the
 *  resolved value and return the complete record the config manager stores.
 *  Only the six known keys are accepted, each keeping its type contract, so a
 *  wrong-typed or unknown key is dropped instead of entering persistence. The
 *  result is a complete record, not a sparse patch: the manager stores whole
 *  records, and a partial write must not shadow the author's declaration for
 *  the keys it never touched. `changed` is false when the patch supplied no
 *  valid field, so a caller can refuse to record an empty intent. */
const labelPatch = (
  base: LabelConfig,
  patch: Partial<LabelConfig>,
): { value: LabelConfig; changed: boolean } => {
  let value = base;
  if (typeof patch.show === "boolean") {
    value = { ...value, show: patch.show };
  }
  if (typeof patch.field === "string") {
    value = { ...value, field: patch.field };
  }
  if (typeof patch.color === "string") {
    value = { ...value, color: patch.color };
  }
  if (isFiniteNumber(patch.size)) {
    value = { ...value, size: patch.size };
  }
  if (isNumberStyle(patch.format)) {
    value = { ...value, format: patch.format };
  }
  if (typeof patch.collide === "boolean") {
    value = { ...value, collide: patch.collide };
  }
  return { value, changed: value !== base };
};

/** Translate a component's delegated style-provider values into a label
 *  patch, reusing the one provider-key table above so the read merge and the
 *  write-back cannot diverge. Null when the provider publishes no label key. */
const labelPatchFromProvider = (
  values: Readonly<Record<string, unknown>>,
): Partial<LabelConfig> | null => {
  let patch: Partial<LabelConfig> = {};
  const read = (
    key: keyof typeof PROVIDER_KEY_OF,
    accept: (value: unknown) => boolean,
  ): void => {
    const value = values[PROVIDER_KEY_OF[key]];
    if (accept(value)) {
      patch = { ...patch, [key]: value };
    }
  };
  read("show", v => typeof v === "boolean");
  read("color", v => typeof v === "string");
  read("size", v => typeof v === "number");
  read("format", isNumberStyle);
  read("collide", v => typeof v === "boolean");
  return Object.keys(patch).length > 0 ? patch : null;
};

export { labelOf, labelFromProvider, labelPatch, labelPatchFromProvider };
export type { LabelResolution };
