// control/LayerControl/type — shared LayerControl types: persistence record schema and row shapes
// LayerControl shared type definitions — persistence record schema and
// label config/label contracts. Pure types: everything here is erased at
// build, so persistence and label sub-modules can import without pulling
// value code.
//
// Intent-domain types (LayerOverride / LayerIntent / PersistedLayerState /
// IntentRow / LoadSource / LabelConfig) and the projection types
// (Projection / AppliedProjection) were sunk to core/layer — the
// barrel below re-exports them so every existing `LayerControl/type` import
// keeps working unchanged. `PersistedLayerState` is also imported locally
// because `LayerPersistedRecord.layers` names it directly.
import type { VisibilityCommit } from "./ui/apply.js";
import type { SchedulerFace } from "./ui/style/styleBag.js";
import type { LayerUI } from "./ui/surface.js";
import type { EventOrigin } from "#core/event/index.js";
import type {
  IntentKey,
  LayerDimKey,
  LayerRecord,
  LayerStyleSnapshot,
  PersistedLayerState,
  STYLE_PROVENANCE,
  StyleProvenance,
} from "#core/layer/index.js";

/** How one named LayerStylePatch domain landed in pre-validation. `invalid`
 *  rejects the whole patch, `noop` is a valid domain with nothing to write,
 *  `changed` has work for `commit`. */
/** The status vocabulary table — the only place the three literals live.
 *  `StyleWriteStatus` derives from it, so a comparison against a table
 *  member is type-checked and a typo'd member is a compile error. */
const STYLE_WRITE_STATUS = {
  INVALID: "invalid",
  NOOP: "noop",
  CHANGED: "changed",
} as const;

type StyleWriteStatus = (typeof STYLE_WRITE_STATUS)[keyof typeof STYLE_WRITE_STATUS];

/** One pre-validated style-domain write. `status` is known before anything is
 *  written; `commit` performs the write (a no-op for the other statuses) and
 *  reports whether it landed. */
type StyleWritePlan = {
  readonly status: StyleWriteStatus;
  commit: () => boolean;
  /** Undo an already-committed write when a later owner in the same call
   *  throws; absent when the write has nothing to restore. */
  revert?: () => void;
};

/** Metadata one dimension write forwards to its real commit point: the
 *  event origin and whether that commit announces (the unified setStyle
 *  suppresses the per-domain announcement because it publishes once). */
type StyleWriteContext = {
  readonly origin?: EventOrigin;
  readonly announce?: boolean;
};

export type {
  LabelConfig,
  IntentRow,
  LayerIntent,
  LayerOverride,
  LoadSource,
  PersistedLayerState,
  Projection,
} from "#core/layer/index.js";

/** Everything LayerControl persists, in the layer_doc record's `intent`
 *  domain. Intent only: declarations and derived state (what is actually on the
 *  map, z-indexes) are recomputed on every load and never written -- a zoom
 *  range is a declaration until the user moves the handles, which turns it into
 *  intent.
 *
 *  The domain carries no version of its own: the layer_doc record version is the
 *  one shape gate, so an older-generation record is discarded before this
 *  parser runs and no reader needs a migration branch. */
type LayerPersistedRecord = {
  /** Layer id → user-assigned display name. */
  renamedNames: Record<string, string>;
  /** Layer id → the user's per-layer intent. Empty means the user changed
   *  nothing, so every layer falls back to its declared default. */
  layers: Record<string, PersistedLayerState>;
};

/** Who currently owns this dimension's effective value. The three
 *  value-source tiers are the STYLE_PROVENANCE vocabulary minus
 *  DECLARATION: a dimension source never reports CONFIG-seeded declaration,
 *  while the host-facing StyleProvenance snapshot does. Deriving here keeps
 *  the two related vocabularies from drifting apart. */
type DimensionValueSource = Exclude<StyleProvenance, typeof STYLE_PROVENANCE.DECLARED>;

/** One per-layer dimension. `key` is the persistence-identifier and the
 *  registry key — one of `DIM`'s names (`"opacity"`, `"fill"`, `"border"`,
 *  `"zoomRange"`, `"label"`), typed by `LayerDimKey` so the vocabulary
 *  cannot drift from `DIM`. Persistence provenance is a different face
 *  (`LayerOverride`: `"fillColor"`, `"visible"`, …).
 *
 *  `write` / `reset` / `valueSource` are optional slots for *style-value*
 *  dimensions (fill, border, opacity, zoomRange, size, …), which own the
 *  intent+persist orchestration here; styleBag still owns the setStyle
 *  landing (commitStyleDim / restoreStyleDim / scheduleStyleDimApply) and is
 *  called from write/reset. A *content* dimension (label) omits all three by
 *  design — see the registry file header. */

/** How a dimension answers a content change (leaves landed or left on one
 *  layer). Mandatory on every descriptor — the type forces each dimension
 *  to state its policy, so a new dimension cannot silently skip the
 *  decision the way an optional callback allowed.
 *
 *  - `none` — nothing to replay. opacity and zoomRange declare this: their
 *    replay IS the projection sweep, and opacity's delta is the notify's
 *    payload, so neither can ride the registry loop in the hub.
 *  - `sync` — replay inline, inside the operation and before the notify.
 *    A throw stays part of the terminal event's error contract.
 *  - `frame` — replay on the next animation frame through the shared
 *    coalescer (one walk per face+layer per frame). `when` is the cheap
 *    precondition: when it answers false, no scheduler box is allocated at
 *    all. The scheduler's async boundary records late failures instead of
 *    raising them — the originating event has long returned by then. */
type ContentChangePolicy =
  | { kind: "none" }
  | { kind: "sync"; run: (ui: LayerUI, layerId: string) => void }
  | {
      kind: "frame";
      face: SchedulerFace;
      when?: (ui: LayerUI, layerId: string) => boolean;
      run: (ui: LayerUI, layerId: string) => void;
    };

type LayerDimension<D = unknown> = {
  key: LayerDimKey;
  /** The intent keys this dimension owns — the provenance markers a user
   *  write stamps. When present (and `valueSource` is not), the registry
   *  installs the default three-state valueSource from `gate` + these keys:
   *  gate rejects → "none"; any key user-set → "intent"; else "author". A
   *  content dimension (label) has no keys and omits this field by design
   *  (see registry.ts header). */
  intentKeys?: readonly IntentKey[];
  /** Row-honest gate, two layers in order:
   *  1. **Layer existence** — return `false` when the layer is not in the
   *     registry (a precondition guard against a programming error).
   *  2. **Capability** — `capabilities.{dim} !== "none"`, the surface's
   *     declared capability is the single source of truth for whether this
   *     row is honest to render.
   *  Nothing else: no carrier probes, no `isColorBasemap` special-cases,
   *  no canvas/style-delegation exclusion (a canvas-only surface already
   *     declares `"none"` for the dimension it can't carry, so the gate
   *  rejects it naturally). See the registry file header for the full
   *  invariant. */
  gate: (ui: LayerUI, layerId: string) => boolean;
  /** Resolved current value — the user's stored override, falling back to
   *  the author's declared default when the user has never touched the
   *  dimension. `undefined` when the layer is not in the registry. */
  value: (ui: LayerUI, layerId: string) => D | undefined;
  /** The author-side default for one intent key, read only when the user has no
   *  stored intent. `resolveIntent` (ui/style/registry.ts) is the one caller:
   *  the precedence intent > declared lives there, never at each consumer. */
  fallback?: (ui: LayerUI, layerId: string, key: IntentKey) => unknown;
  /** Build the style-panel row. The descriptor owns the DOM shape.
   *
   *  The panel assembly calls `row()` then immediately hands the result to
   *  `bind` (when declared) — binding is the descriptor's own responsibility
   *  and receives the exact row it built. This removes the panel's
   *  querySelector re-lookup, which was the root cause of the size-row bind
   *  landing on a reused class (STYLE_SIZE_ROW) that matched the wrong row. */
  row: (ui: LayerUI, layerId: string) => HTMLElement;
  /** Bind the row's live controls. Called by the panel assembly right after
   *  `row()` returns, with the exact element the descriptor just built — no
   *  class-based re-lookup, so a reused row class can never hit a neighbour's
   *  row. Optional: a dimension whose build already wired its own controls
   *  (opacity / zoomRange bind inside Slider construction) omits it. */
  bind?: (ui: LayerUI, layerId: string, row: HTMLElement) => void;
  /** Cohesive user write: persist the patch through LayerIntentStore (`set`
   *  marks provenance) then schedule the styleBag landing. Partial patch —
   *  omitted keys leave that sub-dimension untouched.
   *
   *  Style-value dimensions only: a *content* dimension (label) writes through
   *  its own config manager, not LayerIntentStore keys, so it omits this slot
   *  by design (see the registry.ts header for the slot model). */
  write?: (
    ui: LayerUI,
    layerId: string,
    patch: Partial<D> | D,
    context?: StyleWriteContext,
  ) => void;
  /** Cohesive reset: drop the dimension's LayerIntentStore rows (values +
   *  provenance) and restore the author's styleBag face. May return the
   *  projection delta the reset produced, so the complete reset entry can
   *  refresh its own row chrome before announcing — a notify fired mid-
   *  operation hands a subscriber a stale row. Dimensions without a projection
   *  (fill/border) return nothing. Style-value dimensions only — a content
   *  dimension (label) resets by deleting its config entry, so it omits this
   *  slot (see registry.ts header). */
  reset?: (ui: LayerUI, layerId: string) => VisibilityCommit | null | void;
  /** Project this dimension onto the host-facing LayerStyleSnapshot slice.
   *  The style query walks DIM_ORDER and asks each descriptor; a dimension
   *  without this face contributes nothing. The core dimension table says
   *  which dimensions must project a snapshot slice (`snapshot: true`);
   *  the registry test asserts every one of them
   *  has a registered face here, so a new snapshot dimension cannot silently
   *  omit its reader. */
  snapshot?: (
    ui: LayerUI,
    layerId: string,
    layerInfo: LayerRecord | undefined,
  ) => Partial<LayerStyleSnapshot> | undefined;
  /** Three-state source of the effective value. Gate rejects → `"none"`;
   *  store provenance → `"intent"`; otherwise `"author"`. Style-value dimensions
   *  only — a content dimension (label) has no provenance tiers, so it omits
   *  this slot. */
  valueSource?: (ui: LayerUI, layerId: string) => DimensionValueSource;
  /** The descriptor's content-change policy — see
   *  {@link ContentChangePolicy}. The hub (`onLayerItemCountChange` in
   *  ui/lifecycle.ts) executes it when the layer's content changed (leaves
   *  landed or left), before the operation's notify. */
  contentChange: ContentChangePolicy;
};

/** Cross-session UI-local state owned by LayerControl, not by the layer doc.
 *  The two fold opinion maps moved here from `LayerPersistedRecord` so a panel
 *  presentation choice never shares a record with layer intent; the panel's
 *  open intent joins them in the layer_doc record's `ui` domain rather than a
 *  second storage key. */
type ControlStateRecord = {
  /** Per-role user fold opinion. Key = role ("base" | "overlay"), value =
   *  true (fold) or false (explicit expand). Absent key = no user opinion. */
  foldedRoles: Record<string, boolean>;
  /** Folded folder identities the user collapsed: `role::normalizedFolderName`. */
  foldedFolders: Record<string, boolean>;
  /** The user's open/closed intent for the LayerControl panel. `undefined` =
   *  the user never expressed one, so mounting falls back to the author's
   *  `CONFIG.panel_open` (intent > declared > author). */
  panelOpen?: boolean;
};

export { STYLE_WRITE_STATUS };

export type {
  ControlStateRecord,
  DimensionValueSource,
  LayerDimension,
  LayerPersistedRecord,
  StyleWriteContext,
  StyleWritePlan,
};
