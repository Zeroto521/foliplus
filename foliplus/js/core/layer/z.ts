// core/layer/z — the layer z ladder, in one place.
//
// Contract: only leaves (layers) own a pane and a z slot. Folder/group nodes own
// neither; their subtree position in the DFS leaf order prices the leaves, so a
// sibling rank change inside a group really changes pane z. A hidden leaf keeps
// its slot for restore and is filtered from visible panel rows, not from z.
// Assert relative id order, never absolute ladder numbers.
//
// Vocabulary: this file is the "layer z" family (plus the focus band at its
// top). The three-family z policy table (layer / control / export) lives in
// css/common/token.css → Z-index — read that first when asking which family
// a number belongs to.
//
// Four sites used to each derive a z by hand: the ordering pass priced a
// layer's slot from its registry index, a surface added its pane's draw
// offset, PaneManager gave a freshly created pane a provisional one, and
// LayerControl's focus lift derived its own ladder from component constants.
// They agreed with each other only by coincidence — a step change in one
// desynchronised the rest silently. Every z the layer stack writes now comes
// out of `zFor`.
//
// One ladder stays out on purpose: the popup/tooltip/marker relationship the
// ordering pass writes onto Leaflet's own panes (`NATIVE_PANE_Z_OFFSET` in
// `LayerController.enforceOrder`). The base for those three lines comes out of
// the ladder (`topSlotZ`); what stays out is the fixed relationship between
// them — they describe the relative order of Leaflet's *native* panes, not a
// foliplus layer's slot. Folding it in would mean adding `PaneRole` values
// (marker/tooltip/popup) that no layer ever declares, polluting the frozen
// role contract, and the per-role renderer defaults do not apply to a native
// pane at all. So the relationship is named here (with the other offsets) but
// stays OUT of the ladder: a fixed relationship, not a ladder.
//
// Division of labor: core owns the z space — every value the layer stack
// writes, including the focus spotlight ceiling. LayerControl owns *when* to
// use it (the focus state machine), not what the numbers are. That is why
// `FOCUS_Z` lives here rather than in the component dir: a second home would
// recreate the "two places must stay in sync" problem this file exists to end.
//
// Pure: no DOM, no CONFIG, no Leaflet.
import { PANE_ROLE, ROLE, Z_INDEX } from "./const.js";
import type { LayerRole } from "./role.js";
import type { PaneRole } from "./runtime/type.js";

/** A layer's label pane rides one step above its own panes: the labels cover
 *  that layer's geometry, and the next layer up still covers the labels — the
 *  stack the panel shows. */
const LABEL_Z_OFFSET = 1;

/** A layer's marker-shadow pane rides one step BELOW its own panes: a shadow
 *  must paint under its icon no matter what inline z the icon carries.
 *  Leaflet writes `pos.y + zIndexOffset` onto marker icons (latitude
 *  stacking), which goes negative near the viewport top or under a negative
 *  offset — and CSS paints a negative-z positioned element BELOW a z:auto
 *  sibling, so DOM order alone cannot keep the shadow down. The pane
 *  boundary is the one ordering that survives: the icons' inline z competes
 *  inside the base pane's stacking context, never against the shadow pane. */
const SHADOW_Z_OFFSET = -1;

/** The fixed offsets the ordering pass writes onto Leaflet's OWN panes -
 *  popup one step above the topmost layer slot, tooltip at that slot, and
 *  markers one step below but still above every data pane. These describe the
 *  relative order of Leaflet's *native* panes (not a foliplus layer's slot),
 *  so they are deliberately NOT part of the layer-z ladder - see the file
 *  header. Named here (with the other offsets) so the three lines in
 *  `LayerController.enforceOrder` do not spell bare numbers, and so a change
 *  to the relationship has exactly one place to edit. */
const NATIVE_PANE_Z_OFFSET = {
  popup: 1,
  tooltip: 0,
  marker: -1,
} as const;

/** The z the focus spotlight writes. Layer panes start at `Z_INDEX.BASE` and
 *  step by `Z_INDEX.STEP`, so both values sit clear above any layer stack: the
 *  overlay pane holds the dim mask and the selection rectangle, and a focused
 *  layer is lifted to just below it so the hidden layers stacked above it
 *  cannot cover it. */
const FOCUS_Z = {
  overlay: 9000,
  gap: 10,
} as const;

/** The base z a focused layer is lifted to: below the overlay, above every
 *  layer pane. */
const focusLayerZ = (): number => FOCUS_Z.overlay - FOCUS_Z.gap;

/** Everything `zFor` can be told about the pane it prices. */
interface ZArgs {
  /** The layer's position in the ordered registry: index 0 is the topmost. */
  index?: number;
  /** How many layers the registry holds — the step multiplier. */
  count?: number;
  /** Base-role layers (tile basemaps and the solid-color basemap) share the
   *  lower `TILE_BASE` ladder; overlay-role layers use `BASE`. Row order
   *  within a role = visual stack order, since both share one `STEP`. */
  role?: LayerRole;
  /** The pane's role in its layer's draw stack. Only `label` prices a
   *  relation of its own (one step above its layer); the rest use `order`. */
  paneRole?: PaneRole;
  /** The pane's draw offset within its layer (`PaneSpec.order`). */
  order?: number;
  /** An absolute base z instead of a slot — the focus lift. */
  base?: number;
}

/**
 * The z one pane of the layer stack paints at.
 *
 * `index` and `count` price the layer's slot: a layer at index `i` of `count`
 * layers sits `count - i` steps above the base, so the last one sits one step
 * above it. Without a `count` the slot is priced at the base itself — the shape
 * a freshly created pane is given before the ordering pass has claimed a slot.
 * `role` and `order` place the pane inside that slot; `base` prices an absolute
 * lift instead of a slot.
 */
const zFor = ({
  index = 0,
  count = index,
  role = ROLE.OVERLAY,
  paneRole = PANE_ROLE.BASE,
  order = 0,
  base,
}: ZArgs): number => {
  const slot =
    base ??
    (role === ROLE.BASE ? Z_INDEX.TILE_BASE : Z_INDEX.BASE) +
      (count - index) * Z_INDEX.STEP;
  if (paneRole === PANE_ROLE.LABEL) return slot + LABEL_Z_OFFSET;
  if (paneRole === PANE_ROLE.SHADOW) return slot + SHADOW_Z_OFFSET;
  return slot + order;
};

/** The z one step above the topmost layer's slot — the base for the three
 *  native-pane offsets (`NATIVE_PANE_Z_OFFSET`) in `LayerController.enforceOrder`. */
const topSlotZ = (count: number): number => zFor({ index: -1, count });

/**
 * Slot facts of one registry entry, transient or ordinary.
 *
 * The registry keeps two ledgers: `layers` (the ordered panel ladder) and
 * `transientItems` (entries that paint but never reach the panel/doc). Both
 * share this one pricing input, so a transient is the SAME ladder extended at
 * its top — `index = -1 - ordinal` over a count that includes the transient
 * tail — rather than a second arithmetic. `ordinal` 0 is the newest transient
 * (topmost); the pair shifts together when the ledger changes, which is why
 * the price is recomputed on every ordering pass.
 */
interface EntrySlotInput {
  /** Live index in the ordinary ladder. */
  index: number;
  /** How many entries the ordinary ladder holds. */
  count: number;
  role: LayerRole;
  /** True for a transient entry (never true for a `role: "base"` one). */
  transient?: boolean;
  /** Insertion ordinal inside `transientItems`: 0 = topmost. */
  transientIndex?: number;
  /** How many transient entries the registry holds. */
  transientCount?: number;
}

/**
 * The z of one registry entry, ordinary or transient.
 *
 * An ordinary entry is the existing ladder, untouched. The transient tail is
 * the SAME ladder continued one step above the ordinary top: ordinal 0 (the
 * newest transient) is highest and sits exactly one step below the native-pane
 * base (`entryTopZ`), each older transient one step lower, and the oldest one
 * sits one step above the ordinary top. Spelling the extension here (rather
 * than feeding a virtual `index` into `zFor`) keeps the count multiplier
 * honest: a virtual index would have to be counted twice and would either
 * collide with the ordinary top or rise above the native panes.
 */
const zForEntry = (entry: EntrySlotInput): number => {
  if (!entry.transient) {
    return zFor({ index: entry.index, count: entry.count, role: entry.role });
  }
  // Neater as one expression, but the two named pieces are the contract:
  // the ordinary top (one step under the tail) and the tail's own width.
  const tailBase = topSlotZ(entry.count);
  const stepsUp = Math.max(
    0,
    (entry.transientCount ?? 1) - 1 - (entry.transientIndex ?? 0),
  );
  return tailBase + stepsUp * Z_INDEX.STEP;
};

/** The base for the native panes: one step above the whole stack, including
 *  the transient tail — popup/tooltip/markers must sit over a transient too. */
const entryTopZ = (count: number, transientCount = 0): number =>
  topSlotZ(count + transientCount);

export {
  LABEL_Z_OFFSET,
  FOCUS_Z,
  focusLayerZ,
  NATIVE_PANE_Z_OFFSET,
  entryTopZ,
  zFor,
  zForEntry,
};
export type { EntrySlotInput };
