// control/LayerControl/ui/style/dimTable — single-source structural
// facts for every style dimension, consumed by the registry's display
// orders and the capability projection.
//
// The nine style dims used to be declared four times (the dims interface
// and return site in styleCapability, DIM_ORDER + LABEL_DIM_ORDER in
// registry, DELEGATED_DIM_ORDER in delegated). This table is now the only
// place that says "what dimensions exist, in which panel role, read from
// which capability slot". Intent keys are a domain fact of the core table
// (DIMENSION_REGISTRY), never a panel fact: the descriptor derives them.
// A new core dimension is a compile error here until it gets a row; the
// parity test locks the table against the registry and the capability interface.
import {
  CAP_TIER,
  DIM,
  DIMENSION_REGISTRY,
  type LayerCapabilities,
} from "#core/layer/index.js";
import { createLogger } from "#platform/log.js";

const log = createLogger(() => CONFIG.name);

/** Capability comparison for a style dimension. The table is the only source of
 *  the strings: the union indexes it and every construction / compare uses its
 *  members. */
const DIM_TIER = {
  NATIVE: "native",
  NOT_NONE: "not-none",
} as const;

type DimTier = (typeof DIM_TIER)[keyof typeof DIM_TIER];

/** One style dimension's structural facts, in one table entry.
 *
 *  `role` is the panel role the row renders in — the vocabulary names this
 *  `role`, never `section`.
 *  `tier` is the capability comparison: "native" means the surface must
 *  declare the slot exactly `"native"` (a native write carrier);
 *  "not-none" means anything but `"none"` (a pane projection still counts).
 *  `capSlot` is the LayerCapabilities key the dimension reads (not always
 *  the same word as the dim: border reads `stroke`).
 *  `isDelegatedOwned` is true when the delegated component (Heatmap /
 *  Measure) renders the dim itself, so the delegated drawer excludes it —
 *  the delegated drawer keeps only the LayerControl-owned rows. */
interface StyleDimSpec {
  key: string;
  role: "layer" | "label";
  tier: DimTier;
  capSlot: keyof LayerCapabilities;
  isDelegatedOwned: boolean;
}

/** The core dimension keys this panel decides for: every entry of the core
 *  table, so a new dimension is a compile error here until it gets a row. */
type CoreDimKey = (typeof DIMENSION_REGISTRY)[number]["key"];

/** One panel fact without the key and the capability slot: the slot is the
 *  core table's (DimensionSpec.capability), so the panel cannot restate it. */
type StyleDimFact = Omit<StyleDimSpec, "key" | "capSlot">;

/** The shape capSlotOf needs from a core row, so a test can inject one. */
type CapabilityRow = {
  readonly key: string;
  readonly capability: keyof LayerCapabilities | null;
};

/** The capability slot a style dim reads, from the core table. Injectable so a
 *  test can prove the projection follows the core value, not a panel copy. */
const capSlotOf = (
  key: CoreDimKey,
  table: readonly CapabilityRow[] = DIMENSION_REGISTRY,
): keyof LayerCapabilities => {
  const slot = table.find(candidate => candidate.key === key)?.capability;
  // type-enforced: the style table is total over CoreDimKey and every style
  // row's core row declares a capability (the dimension-registry guard pins it).
  /* v8 ignore next 3 */
  if (slot === null || slot === undefined) {
    throw new Error(log.msg(`dimension ${key} declares no capability`));
  }
  return slot;
};

/** The panel decision for every core dimension, in display order: a style row
 *  or an explicit null (visible/name own intent keys but are not style-panel
 *  dimensions). Total over CoreDimKey - the core table is the key source, and
 *  this record only says how the panel presents each one. */
/** The panel role vocabulary. Named so the order-vocabulary guard sees no bare
 *  literal: a role word here is panel vocabulary, not an order node kind. */
const PANEL_ROLE = { LAYER: "layer", LABEL: "label" } as const;

const PANEL_FACT = {
  [DIM.ICON]: {
    role: PANEL_ROLE.LAYER,
    tier: DIM_TIER.NATIVE,
    isDelegatedOwned: true,
  },
  [DIM.ICON_COLOR]: {
    role: PANEL_ROLE.LAYER,
    tier: DIM_TIER.NATIVE,
    isDelegatedOwned: true,
  },
  [DIM.MARKER_COLOR]: {
    role: PANEL_ROLE.LAYER,
    tier: DIM_TIER.NATIVE,
    isDelegatedOwned: true,
  },
  [DIM.FILL]: {
    role: PANEL_ROLE.LAYER,
    tier: DIM_TIER.NATIVE,
    isDelegatedOwned: true,
  },
  [DIM.SIZE]: {
    role: PANEL_ROLE.LAYER,
    tier: DIM_TIER.NATIVE,
    isDelegatedOwned: true,
  },
  [DIM.BORDER]: {
    role: PANEL_ROLE.LAYER,
    tier: DIM_TIER.NATIVE,
    isDelegatedOwned: true,
  },
  [DIM.OPACITY]: {
    role: PANEL_ROLE.LAYER,
    tier: DIM_TIER.NOT_NONE,
    isDelegatedOwned: false,
  },
  [DIM.ZOOM_RANGE]: {
    role: PANEL_ROLE.LAYER,
    tier: DIM_TIER.NOT_NONE,
    isDelegatedOwned: false,
  },
  [DIM.LABEL]: {
    role: PANEL_ROLE.LABEL,
    tier: DIM_TIER.NOT_NONE,
    isDelegatedOwned: false,
  },
  isVisible: null,
  name: null,
} as const satisfies Readonly<Record<CoreDimKey, StyleDimFact | null>>;

/** The style-panel rows: the non-null panel decisions, in declaration order.
 *  Derived from PANEL_FACT, whose keys are the core table's, so this list has
 *  no second key source. */
const STYLE_DIM_TABLE: readonly StyleDimSpec[] = (
  Object.entries(PANEL_FACT) as readonly [CoreDimKey, StyleDimFact | null][]
).flatMap(([key, fact]) =>
  fact === null ? [] : [{ key, ...fact, capSlot: capSlotOf(key) }],
);

/** The dims boolean map, keyed by the style dimensions (the non-null panel
 *  decisions) - derived so the interface and the projection cannot disagree. */
type StyleDimKey = {
  [K in CoreDimKey]: (typeof PANEL_FACT)[K] extends null ? never : K;
}[CoreDimKey];
type StyleDims = Record<StyleDimKey, boolean>;

/** Read one dim's boolean off a capability record, by its tier. A missing
 *  slot is one the surface never declared, and the two tiers read that
 *  differently: a "native" dim needs the slot to declare "native" (the write
 *  carrier), so an undeclared slot cannot enable it, while a "not-none" dim
 *  only needs something other than "none" — a surface that said nothing is
 *  not one that said "none". The missing-layer short circuit is a different
 *  answer (a layer that does not exist has no rows at all) and goes through
 *  EMPTY_DIMS rather than this projection. */
const dimEnabled = (spec: StyleDimSpec, caps: Partial<LayerCapabilities>): boolean => {
  const v = caps[spec.capSlot];
  if (v === undefined) return spec.tier !== DIM_TIER.NATIVE;
  return spec.tier === DIM_TIER.NATIVE ? v === CAP_TIER.NATIVE : v !== CAP_TIER.NONE;
};

/** Every dim false, derived from the table — the missing-layer short
 *  circuit. A missing layer has no rows at all, and that must not be
 *  answered by projecting an empty record: `dimEnabled` reads an undeclared
 *  "not-none" dim as enabled, so {} would turn the empty-layer branch into a
 *  fully open panel. */
const EMPTY_DIMS: StyleDims = (() => {
  const out: Record<string, boolean> = {};
  for (const spec of STYLE_DIM_TABLE) out[spec.key] = false;
  return out as StyleDims;
})();

/** The role's authoritative display order (registry.ts consumers). */
const dimsInRole = (
  role: (typeof PANEL_ROLE)[keyof typeof PANEL_ROLE],
): readonly string[] => STYLE_DIM_TABLE.filter(d => d.role === role).map(d => d.key);

/** The delegated drawer's rows: LayerControl-owned layer-role dims only
 *  (delegated.ts consumer). */
const DELEGATED_DIM_ORDER: readonly string[] = STYLE_DIM_TABLE.filter(
  d => !d.isDelegatedOwned && d.role === PANEL_ROLE.LAYER,
).map(d => d.key);

/** Project a capability record into the StyleCapability.dims boolean map
 *  (styleCapability.ts consumer). Partial on purpose: a surface declares
 *  only the slots it owns, and `dimEnabled` reads an undeclared slot by its
 *  tier. The missing-layer short circuit does not project an empty record —
 *  it returns EMPTY_DIMS. */
const projectDims = (caps: Partial<LayerCapabilities>): StyleDims => {
  const out: Record<string, boolean> = {};
  for (const spec of STYLE_DIM_TABLE) out[spec.key] = dimEnabled(spec, caps);
  return out as StyleDims;
};

export { DELEGATED_DIM_ORDER, EMPTY_DIMS, STYLE_DIM_TABLE, dimsInRole, projectDims };
export type { StyleDimKey, StyleDims };
