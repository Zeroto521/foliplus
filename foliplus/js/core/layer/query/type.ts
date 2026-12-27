// core/layer/query/type — transient query type landing spot.
// Final ownership follows query/api; do not anchor new logic here.
import type { StyleProvenance, UI_INTENT } from "../const.js";
import type { LabelConfig, StyleMode, ValueConfig } from "../intent.js";
import type { LayerFilter, LayerFilterModel } from "../model/filterAst.js";
import type { FilterSourceHost } from "../model/filterSource.js";
import type { OrderKind } from "../model/kind.js";
import type { LayerKind } from "../model/layer.js";
import type { LayerPaint } from "../paint/read.js";
import type { LayerRole } from "../role.js";
import type {
  CanvasHandle,
  CreateCanvasOpts,
  CreateLayersOpts,
  LayersHandle,
} from "../runtime/type.js";
import type { VisibilityQuery } from "../visibility.js";
import type {
  FILTER_HOST_CONTRACT_VERSION,
  LAYER_API_CAPABILITIES,
  LAYER_COMMAND,
  LAYER_REASON,
} from "./public.js";
import type { NumberStyle } from "#foliplus/config-schema.js";

/** One row of the public layer-view projection. `order` is the facade's
 *  view-order index; consumers use it as-is and never re-sort the rows. */
interface LayerViewRow {
  readonly key: string;
  readonly id?: string;
  readonly kind: OrderKind;
  readonly name: string;
  readonly role: LayerRole;
  readonly parentKey: string | null;
  readonly path: readonly string[];
  readonly order: number;
  readonly authorName?: string;
}

/** One read-only view snapshot. `version` moves once per successful applyOrder. */
interface LayerView {
  readonly rows: readonly LayerViewRow[];
  readonly version: number;
}

/** Narrow per-layer lookup: structurally omits every internal hook. */
interface LayerDetail {
  readonly id: string;
  readonly kind: LayerKind;
  readonly name: string;
  readonly role: LayerRole;
  readonly authorName?: string;
  readonly parentKey: string | null;
  readonly path: readonly string[];
  /** The label dimension's resolved value and who owns it, read through the
   *  one core seam. A consumer reads this instead of re-running the priority
   *  chain or a delegated provider's label keys. */
  readonly label?: {
    readonly value: LabelConfig;
    readonly provenance: StyleProvenance;
  };
}

/** One `uiIntent` value. Derived from `UI_INTENT` (const.ts) so the union and
 *  the runtime words cannot drift. Not re-exported: it is structural to
 *  `LayerVisibilityCommand` and has no standalone consumer. */
type UIIntent = (typeof UI_INTENT)[keyof typeof UI_INTENT];

/** One visibility write. `visible` omitted means toggle the stored intent;
 *  `uiIntent` is UI-only metadata and never enters persistence or events. */
interface LayerVisibilityCommand {
  readonly kind: typeof LAYER_COMMAND.VISIBILITY;
  readonly id: string;
  readonly visible?: boolean;
  readonly uiIntent?: UIIntent;
}

/** One UI-intent command: unfold and reveal a row without changing the
 *  layer's visibility or any layer document state. A separate arm from the
 *  visibility write on purpose - a presentation request is not a state value. */
interface LayerUIIntentCommand {
  readonly kind: typeof LAYER_COMMAND.UI_INTENT;
  readonly id: string;
  readonly intent: UIIntent;
}

/** One public filter write: commit `value` to the slot's user intent. */
interface LayerFilterCommand {
  readonly kind: typeof LAYER_COMMAND.FILTER;
  readonly id: string;
  readonly source: string;
  /** The committed value, or `undefined` to clear (the declaration re-seeds). */
  readonly value: LayerFilter | undefined;
}

/** Clear one source's user intent (declaration re-seeds) or, without
 *  `source`, every owned filter on the layer (a layer reset). */
interface LayerFilterResetCommand {
  readonly kind: typeof LAYER_COMMAND.FILTER_RESET;
  readonly id: string;
  readonly source?: string;
}

/** Drop a departed source's stored value + declaration and release its host. */
interface LayerFilterDropCommand {
  readonly kind: typeof LAYER_COMMAND.FILTER_DROP;
  readonly id: string;
  readonly source: string;
}

/** Ask the registered host to re-validate its committed/declared value. */
interface LayerFilterRevalidateCommand {
  readonly kind: typeof LAYER_COMMAND.FILTER_REVALIDATE;
  readonly id: string;
  readonly source: string;
}

/** Every filter command accepted by the public dispatch funnel. */
type LayerFilterCommandUnion =
  | LayerFilterCommand
  | LayerFilterResetCommand
  | LayerFilterDropCommand
  | LayerFilterRevalidateCommand;

/** Every command the public dispatch funnel accepts. The union is the
 *  contract `capabilities.commands` is pinned to. */
type LayerCommand =
  LayerVisibilityCommand | LayerUIIntentCommand | LayerFilterCommandUnion;

/** The published API capability table, derived from LAYER_API_CAPABILITIES
 *  (public.ts) so the advertised shape and the runtime value cannot drift. */
type LayerApiCapabilities = typeof LAYER_API_CAPABILITIES;

/** One value from any family of a frozen reason table. */
type FamilyValues<T> = T[keyof T];

/** Every public reason code: the union of the three LAYER_REASON families.
 *  Derived, never re-listed - a new code is one row in public.ts. */
type LayerReason = FamilyValues<{
  [K in keyof typeof LAYER_REASON]: FamilyValues<(typeof LAYER_REASON)[K]>;
}>;

/** The published visibility answer: the effective verdict plus the first
 *  failing factor's name. `visible` stays tied to VisibilityQuery; `reason`
 *  names the LAYER_REASON.visibility subset so callers can branch on it
 *  without re-deriving the factors (those stay internal to the composition). */
type VisibilityVerdict = Pick<VisibilityQuery, "visible"> & {
  readonly reason:
    (typeof LAYER_REASON.visibility)[keyof typeof LAYER_REASON.visibility] | null;
};

/** One public dispatch answer: the write was accepted, or the closed reason it
 *  was not. A boolean cannot carry the reason, so callers branch here instead
 *  of guessing from false. */
type LayerDispatchResult =
  | { readonly ok: true; readonly changed?: boolean }
  | { readonly ok: false; readonly reason: LayerReason };

/** LayerControl public API, exposed on `map.foliplus.layerApi`.
 *
 * Two implementations must satisfy this contract:
 *   - LayerController (full: registry + sorting + panel integration)
 *   - ensureLayerApi's lightweight default (createLayers/createCanvas only;
 *     registry/query methods are no-ops returning empty results)
 *
 * The members declared below are the surface - there is no second list here.
 * test/js/guard/layerapi-contract pins the interface, the tracked guide table
 * (doc/source/guide/layer-api.md) and the mounted facade keys to each other.
 *
 * **Read-only contract.** LayerApi is the public surface other controls and
 * third-party code interact with. It deliberately does not expose any UI
 * state - no panel visibility, no row positions, no toggle-all state, no
 * focus rectangles. Those live inside LayerUI and are reached via the event
 * bus, not through this interface.
 *
 * Any future read accessor added to this interface (visibility, role, folder,
 * …) must report the effective map state - registry membership, pane
 * membership, the map's own layer state - never the panel's stored UI intent.
 * getStyle is the one documented exception: it returns the declared / intent
 * values the panel holds, not a read-back of the current paint. The physical
 * style can be stale - a third party calling the Leaflet layer's setStyle /
 * setIcon / setOpacity directly is not observable (Leaflet emits no
 * style-change event) - and the map paint stays authoritative for what is
 * actually drawn; getPaint is the read that reports that drawn paint.
 */
/** One filter slot's public state: pure data, frozen, never a store handle.
 *  `declared` is the author declaration; `intentOwned` says the user took the
 *  slot; `value` is the committed intent-or-declaration value a surface draws
 *  (the same frozen AST reference, never a copied tree). */
interface LayerFilterSlot {
  readonly layerId: string;
  readonly source: string;
  readonly declared: LayerFilter | undefined;
  readonly intentOwned: boolean;
  readonly value: LayerFilter | undefined;
}

/** One component's filter-host capability for one of its layers. The
 *  registration carries the host-contract version it was written against;
 *  `capabilities.filter.hostContract` advertises the version core accepts. */
interface FilterHostRegistration {
  readonly layerId: string;
  /** FILTER_SOURCE member the host answers for. */
  readonly source: string;
  /** The component-owned host callbacks; the store only routes them. */
  readonly host: FilterSourceHost;
  /** Version of the host callback contract (currently 1). */
  readonly contractVersion: typeof FILTER_HOST_CONTRACT_VERSION;
}

/** One layer's export-facing facts as plain data: no Leaflet carrier, no
 *  canvas element, no DOM node, no function. ExportControl holds `map` and
 *  resolves the pane/canvas DOM by name from these facts. */
interface LayerExportFacts {
  readonly id: string;
  /** The runtime carrier kind (tile/vector/canvas/...), not the order kind. */
  readonly kind: LayerKind;
  /** Pane names this layer's content lives in - the same facts
   *  {@link LayerApi.getLayerPanes} answers. */
  readonly panes: readonly string[];
  /** Extra panes whose DOM the shadow pass draws into. */
  readonly shadowPanes?: readonly string[];
  /** The pane holding the layer-owned canvas face, or null when it has none. */
  readonly canvasPane?: string | null;
  /** Tile source facts for a raster carrier; absent for a non-tile layer. */
  readonly tile?: {
    readonly urlTemplate: string;
    readonly subdomains?: string;
    readonly tileSize?: number;
    readonly zoomOffset?: number;
    readonly opacity?: number;
    readonly minZoom?: number;
    readonly maxZoom?: number;
  };
}

/** One public style write through {@link LayerApi.setStyle}. Writes are
 *  grouped by the domain that owns them and every domain is optional: a call
 *  naming no domain writes nothing.
 *
 *  `label` is the label config patch (the same fields the panel's Label rows
 *  write). `border` is the stroke color / width patch.
 *
 *  Extension rule: a future label field (for example a label position) only
 *  extends {@link LabelConfig} - no new API method. A new style domain adds a
 *  key here plus one `publicPatch` row in the core dimension registry
 *  (`core/layer/command/dimensionRegistry.ts`), so the public surface and the
 *  owner routing stay one table. */
type LayerStylePatch = {
  label?: Partial<LabelConfig>;
  border?: Partial<{ color: string; weight: number }>;
};

/** The public style-write domain names, derived from the one patch shape. The
 *  dimension registry types its `publicPatch` rows with this union, so a row
 *  cannot name a domain the public contract does not carry. */
type StylePatchDomain = keyof LayerStylePatch;

interface LayerApi {
  /**
   * Null/undefined convention for the methods below that look a layer up
   * by id: `null` = the id is not registered (not found); `undefined` = the
   * id exists but the value is unset.
   */
  /** API shape capabilities: structural version plus unimplemented-bit flags.
   *  The stub and LayerController hand out the SAME frozen object by reference,
   *  so feature detection cannot depend on which implementation is mounted. */
  readonly capabilities: LayerApiCapabilities;
  /** True when the full LayerControl panel is mounted on this map, false while
   *  no LayerControl is mounted. Derived from the mounted implementation's owner
   *  table, not a self-reported diagnostic flag: use it instead of probing
   *  other slots to tell the two implementations apart. */
  readonly isLayerControlMounted: boolean;
  /** One visibility answer for `id`, or null when the id is not registered (or
   *  no panel can answer). `visible` is the effective verdict,
   *  `intentVisible` is the stored intent fact (user choice, else the author's
   *  declared default) - it never re-derives `visible` - and `reason` names the
   *  first failing factor of the effective verdict. Use `getLayer(id)` to tell
   *  an unknown id from a detached panel. */
  getVisibility: (
    layerId: string,
  ) => (VisibilityVerdict & { readonly intentVisible: boolean }) | null;
  /** Every registered layer id in registry order (transient layers included:
   *  a layer on the map stays out of the View by design but is still an id),
   *  frozen. One frozen array per registry revision: repeated reads within a
   *  revision return the same identity. */
  readonly layerIds: readonly string[];
  /** Unregister and remove a layer; returns true if removed. */
  unregisterLayer: (layerId: string) => boolean;
  /** Delete a layer and drop every persisted value the user set for it — the
   *  single path that erases stored state. Unregister alone never does,
   *  because a component that unregisters itself may simply be temporarily
   *  empty. */
  deleteLayer: (layerId: string) => boolean;
  /** Drop persisted user state for one id: `"order"` only its stored order
   *  slot (the layer stays registerable and lands by the next declaration),
   *  `"all"` every persisted value the user set (visibility, opacity, zoom
   *  range with provenance, plus the order slot) without unregistering it.
   *  `"all"` is reachable from an explicit user action only - the same
   *  permission the two old slots carry. The tags are compile-time
   *  discriminants: neither is persisted nor enters an event payload.
   *  @returns true when something was dropped. */
  clearPersisted: (layerId: string, scope: "order" | "all") => boolean;
  /** The single public style write: one patch grouped by style domain, one
   *  commit, one announcement. The same call serves an owned vector layer and
   *  a delegated component surface (Heatmap/Measure).
   *
   *  Semantics:
   *  - An empty patch, an unknown domain key, a domain carrying no accepted
   *    field, an unregistered id, a detached panel, or a surface with no
   *    capability for a named domain returns false and writes nothing.
   *  - A named domain whose accepted fields already equal the current value is
   *    a no-op: it is valid, writes nothing, and does not block another
   *    changed domain. A domain mixing accepted and rejected fields commits
   *    the accepted ones (the core seam drops the rest).
   *  - Every named domain is validated before any domain is written: a
   *    second invalid domain leaves the first unwritten.
   *  - When at least one domain actually changed, the changed domains are
   *    written, the call returns true, and exactly one LAYER_STYLE_CHANGED is
   *    published through the core style funnel. This public entry is
   *    PROGRAMMATIC/SELF; the panel's own rows use INTENT/PANEL. A patch whose
   *    domains are all no-ops returns false and publishes nothing.
   *  - An owner apply that throws propagates unchanged and publishes nothing.
   *    On the owned label+border pair the orchestrator reverts the label write
   *    when the border owner throws, so the failed call leaves no silent
   *    partial commit; the throwing owner's own partial write is its contract
   *    and no broader cross-owner rollback is promised.
   *
   *  Read back through {@link LayerApi.getStyle}; this is a write surface,
   *  never a read channel.
   *
   *  @returns true when at least one style field was written. */
  setStyle: (layerId: string, patch: LayerStylePatch) => boolean;
  /** One read-only projection derived from the same resolveOrderViewOf facade
   *  as the panel rows. Both implementations provide it; the lightweight stub
   *  returns an empty view, so a consumer never has to guard the slot. */
  view(): LayerView;
  /** Narrow layer lookup. `null` means the id is not registered; the
   *  lightweight stub owns no registry and also returns `null`. */
  getLayer(layerId: string): LayerDetail | null;
  /** The single public visibility write. Returns false for unknown ids,
   *  unsupported commands and pre-attach calls. A REVEAL command that repeats
   *  the stored visibility returns the reveal outcome instead (false when no
   *  panel is attached or the row cannot be shown). */
  dispatch(command: LayerCommand): LayerDispatchResult;

  createCanvas: (opts: CreateCanvasOpts) => CanvasHandle;
  createLayers: (opts: CreateLayersOpts) => LayersHandle;
  /** The one generic feature read: the callback receives one `LayerFeatureData`
   *  (geometry + normalized numeric properties), never a Leaflet object. */
  forEachFeature: (layerId: string, fn: (feature: LayerFeatureData) => void) => void;
  /** Pane names a registered layer's content lives in (the surface's
   *  synthesized panes included). Unknown id → empty list. */
  getLayerPanes: (layerId: string) => string[];
  /** One layer's export-facing facts as plain data, or null for an unknown
   *  id. The read never returns a Leaflet carrier, a canvas element, a DOM
   *  node or a function: a consumer resolves those from `map` by the reported
   *  pane names. */
  getExportFacts: (layerId: string) => LayerExportFacts | null;
  /** Register one filter host for (layerId, source). The source is a
   *  layer-level channel: a second, different host is refused with
   *  `filter.hostConflict` and the first stays active. Returns an idempotent
   *  disposer that removes only the registration it created. */
  registerFilterHost: (registration: FilterHostRegistration) => () => void;
  /** Write (or `undefined` to clear) the author declaration of one slot. */
  setFilterDeclaration: (
    layerId: string,
    source: string,
    filter: LayerFilter | undefined,
  ) => void;
  /** The committed filter for one slot. Three states: `null` = the layer id
   *  is not registered; `undefined` = the layer is registered but the source
   *  has no filter; a `LayerFilter` AST = the stored frozen reference
   *  (read-only, never a copy). */
  getFilterValue: (layerId: string, source: string) => LayerFilter | null | undefined;
  /** Pure-data snapshot of one slot, or null when the slot has no host,
   *  declaration or owned intent. */
  getFilterSlot: (layerId: string, source: string) => LayerFilterSlot | null;
  /** The frozen model a filter panel renders for one source, or null when no
   *  host answers the slot. Contains no callbacks. */
  getFilterModel: (layerId: string, source: string) => LayerFilterModel | null;
  /** Whether this layer has a filter entry in the panel — the SAME gate the
   *  ⋮ menu uses to show its Filter row, exposed so a consumer can tell a
   *  filterable row from one that would open an empty panel.
   *
   *  Not to be confused with `isFilterableValue`, which answers whether one
   *  *value* is a filterable value domain (a number/string/bool leaf), and not
   *  with the internal `hasFilterFields` probe, which only asks whether a
   *  layer's field window is non-empty. This slot is the panel-entry decision
   *  alone.
   *
   *  Pure read, one boolean, no side effect. The capability half is the row's
   *  own declaration (`filterProvider` + `filterSetter`), never inferred from
   *  style delegation: a component that only delegates style (Measure) is not
   *  filterable. The presence half is the committed value of the generic
   *  source — the author-declaration escape hatch, since a committed value
   *  targets a field the author knows exists — or an O(K) bounded field-window
   *  probe that never builds the full model. A registered host that answers a
   *  model (a component-owned source) is the remaining positive.
   *
   *  The lightweight stub owns no registry row: it answers from the runtime's
   *  registered state (a committed generic value or a host answering a model),
   *  so it never invents a verdict. */
  canFilter: (layerId: string) => boolean;
  /** Return the number of geometric features in a registered layer.
   *
   *  Boundary: one no-value state, never two.
   *  - Unregistered id or no countable provider → `null` (a BASE role, a
   *    Canvas without a provider, an unknown non-container). Callers show no
   *    count and use `getLayer(id)` to tell "not registered" from "registered
   *    but uncountable"; `null` never reads as zero features.
   *
   *  The lightweight stub has no registry to count from and answers `null`. */
  getFeatureCount: (layerId: string) => number | null;
  /** Mark a layer as locally updated: stamp its `updatedAt` to now for a
   *  runtime mutation that does not re-register. Publishes no event and moves
   *  no revision — `notifyDataChanged` is the funnel that does both. */
  markLayerUpdated: (layerId: string) => boolean;
  /** Move a registered layer: `"up"`/`"down"` one position within its role,
   *  `"front"` to the head of its role. Respects the role boundary and returns
   *  false when the layer is unknown, already at the requested edge, or a base
   *  layer cannot cross the overlay/base boundary. The direction tag is a
   *  compile-time discriminant: it is not persisted and never enters an event
   *  payload. */
  moveLayer: (layerId: string, to: "up" | "down" | "front") => boolean;
  /** Read one layer's current effective style. Aggregates every style
   *  dimension's `value()` reader — the single source of truth the
   *  panel already publishes, so a host page sees the same numbers.
   *
   *  Boundary:
   *  - Unregistered id → `null` (mirrors `setVisible`'s false /
   *    `getFeatureCount`'s null for an unknown id).
   *  - No-capability dimension → absent field +
   *    `provenance[dim]: "none"` (the surface cannot carry it).
   *  - Delegated layer (Heatmap/Measure declare `styleProvider`) →
   *    the provider's values are merged in so a host reads one shape
   *    regardless of who owns the paint.
   *
   *  Stale-physical caveat: the snapshot is the resolved declared / intent
   *  state, not a read-back of the map. An external mutation of the Leaflet
   *  layer (setStyle / setIcon / setOpacity by a host page or another plugin)
   *  cannot be observed - Leaflet emits no style-change event - so a returned
   *  value may differ from what is currently painted; the map paint is the
   *  authority for the physical value.
   *
   *  This is the ONLY public read API for a layer's effective style.
   *  `styleProvider` is an internal delegation hook (see
   *  {@link RegisterLayerOpts.styleProvider}), not a read surface — a host
   *  that reads it directly sees nothing for a GeoJson layer.
   *
   *  The lightweight stub returns `null`. */
  getStyle: (layerId: string) => LayerStyleSnapshot | null;
  /** The paint a registered layer actually draws, read from the live Leaflet
   *  options of every leaf: the primary color, the stroke color, the
   *  opacity paired with the primary color, the geometry face (or `mixed` /
   *  `none`), the distinct color set (sorted) and `multicolor`.
   *
   *  Boundary:
   *  - Unregistered id → `null` (the same unknown-id answer as
   *    `getStyle`); a registered id with no runtime carrier, or a carrier
   *    that paints no color (a tile or grid layer), → the empty paint
   *    `{ kind: "none", color: "", border: "", opacity: 1, multicolor: false,
   *    colors: [] }`, never null.
   *  - This is the ACTUAL paint, the counterpart of `getStyle`: a fill a
   *    stroke replaces when it is switched off or fully transparent, one
   *    color per leaf (so per-feature and value-based paint are reported as
   *    their real leaf colors), and a marker chassis read from the icon.
   *  - It reflects direct third-party writes (`setStyle` / `setIcon`), which
   *    `getStyle` cannot observe. A marker chassis alpha written by the panel
   *    rides the mounted icon element, not the icon options, so `getPaint`
   *    reports the icon-declared alpha; `getStyle` is the intent read.
   *  - A delegated component surface is read the same way: Heatmap paints on
   *    its own canvas, so with no readable leaf paint it answers the empty
   *    paint rather than a fabricated color; Measure draws ordinary Leaflet
   *    vectors, so its carrier reports their fill/stroke.
   *  - Visibility is not applied: a hidden or folded layer still reports its
   *    carrier paint; `getVisibility(id)` is the on-screen answer.
   *
   *  The lightweight stub has no registry to read and answers `null`. */
  getPaint: (layerId: string) => LayerPaint | null;
  /** The single write funnel for a layer's content change: bumps that layer's
   *  derived-state revision and publishes LAYER_CONTENT_CHANGED. Providers
   *  call this instead of bumping any cache or emitting a legacy count event.
   *  An empty or unregistered id is a no-op. */
  notifyDataChanged: (layerId: string) => void;
}

/** One feature of a registered layer as plain data: no Leaflet handle, no DOM
 *  node, no function. */
interface LayerFeatureData {
  /** `<layerId>:<index>`, transient within one walk - never persisted. */
  readonly id: string;
  readonly layerId: string;
  readonly geometry: LayerFeatureGeometry;
  /** Normalized numeric fields: `"value"` (marker value), `"options.value"`
   *  (Leaflet options), and GeoJSON numeric properties by their own name.
   *  An explicit contract field wins over a same-named GeoJSON property. */
  readonly properties: Readonly<Record<string, number>>;
}

/** Plain-number geometry; one reviewed member per shape. */
type LayerFeatureGeometry = {
  readonly type: "point";
  readonly lat: number;
  readonly lng: number;
};

/** A layer's current effective style, read once through
 *  {@link LayerApi.getStyle}. Aggregates the per-dimension `value()`
 *  readers — never a second source of truth, so a host page sees the
 *  same numbers the panel publishes. Each dimension's `provenance` is
 *  reported separately so a host can tell "the author wrote this" from
 *  "the user overrode it". The value is the EFFECTIVE paint: the user's
 *  stored override when one exists, else the author's declared value
 *  (the same value the map draws). It is `undefined` only when the layer
 *  does not carry that dimension (`provenance: "none"`) or the author
 *  declares nothing to paint.
 */
interface LayerStyleSnapshot {
  /** Layer id the snapshot was read for. */
  readonly id: string;
  /** Whole-layer opacity (0-1). */
  readonly opacity?: number;
  /** Zoom range in force (row endpoints resolved against map bounds). */
  readonly zoomRange?: { readonly min: number; readonly max: number };
  /** Per-dimension provenance. */
  readonly provenance: {
    readonly opacity?: StyleProvenance;
    readonly zoomRange?: StyleProvenance;
    readonly fill?: StyleProvenance;
    readonly border?: StyleProvenance;
    readonly size?: StyleProvenance;
    readonly icon?: StyleProvenance;
    readonly iconColor?: StyleProvenance;
    readonly markerColor?: StyleProvenance;
    readonly label?: StyleProvenance;
  };
  /** Fill paint in force. `mode` is the display mode the panel
   *  publishes (solid / value / original / followFill); for
   *  `mode: "value"` the classification lives on `value` (the
   *  same `ValueConfig` the fill row reads). `perFeature` is true when
   *  the author declared per-feature paint (a geopandas explore layer) —
   *  `color` is then `undefined` (each leaf carries its own) and
   *  `note` is a locale-resolved readout for host UIs. */
  readonly fill?: {
    readonly color?: string;
    readonly opacity?: number | null;
    readonly mode?: StyleMode;
    readonly value?: Readonly<ValueConfig>;
    readonly perFeature?: boolean;
    readonly note?: string;
  };
  /** Stroke paint. Same shape as fill, plus `weight`. */
  readonly border?: {
    readonly color?: string;
    readonly weight?: number;
    readonly mode?: StyleMode;
    readonly value?: Readonly<ValueConfig>;
    readonly perFeature?: boolean;
    readonly note?: string;
  };
  /** Marker radius (CircleMarker only). */
  readonly size?: { readonly radius?: number };
  /** Marker glyph + its color / markerColor overrides. */
  readonly icon?: {
    readonly glyph?: string;
    readonly color?: string;
    /** The effective icon-color opacity (0-100). A color inherited from the
     *  author declares no glyph opacity, so it falls back to the 100% the
     *  panel row shows. */
    readonly colorOpacity?: number;
    readonly markerColor?: string;
    /** The effective marker-chassis opacity (0-100); 100 when the author
     *  declares no chassis opacity. */
    readonly markerColorOpacity?: number;
  };
  /** Label config. Label is the content dimension of the Label role — it
   *  carries no capability gate and always reports the effective config
   *  (built-in default ⊕ author declaration ⊕ user intent), unlike the paint
   *  dimensions whose value comes from the style reader table. */
  readonly label?: {
    readonly show?: boolean;
    readonly field?: string;
    readonly color?: string;
    readonly size?: number;
    readonly format?: NumberStyle;
    readonly collide?: boolean;
  };
}

export type {
  LayerApi,
  LayerApiCapabilities,
  LayerCommand,
  LayerDispatchResult,
  LayerExportFacts,
  LayerReason,
  LayerView,
  LayerDetail,
  LayerViewRow,
  LayerFeatureData,
  LayerVisibilityCommand,
  StyleProvenance,
  LayerStyleSnapshot,
  LayerPaint,
  LayerStylePatch,
  StylePatchDomain,
  FilterHostRegistration,
  LayerFilterCommandUnion,
  LayerFilterSlot,
  VisibilityVerdict,
};

// Pure projection types owned by resolve/model: the tier barrel is the one
// type exit, so a plugin imports them here instead of a deep owner module.
// Type-only on purpose: no runtime value crosses this re-export.
export type { OrderView, ProjectedEntry } from "../resolve/view.js";
export type { LabelAwareLayer } from "../model/layer.js";
export type { SurfaceHandle } from "../runtime/type.js";
