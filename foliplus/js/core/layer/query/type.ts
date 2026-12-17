// core/layer/query/type — transient query type landing spot.
// Final ownership follows query/api; do not anchor new logic here.
import type { StyleProvenance, UI_INTENT } from "../const.js";
import type { LabelConfig, StyleMode, ValueConfig } from "../intent.js";
import type { LayerFilter } from "../model/filterAst.js";
import type { FilterSourceHost } from "../model/filterSource.js";
import type { LayerInfo, LayerKind } from "../model/layer.js";
import type { LayerRole } from "../role.js";
import type {
  CreateCanvasAPI,
  CreateCanvasOpts,
  CreateLayersAPI,
  CreateLayersOpts,
} from "../runtime/type.js";
import type { LayerSnapshot, SnapshotPoint } from "../snapshot.js";
import type { VisibilityQuery } from "../visibility.js";
import type { LAYER_API_CAPABILITIES, LAYER_REASON } from "./public.js";
import type { NumberStyle } from "#foliplus/config-schema.js";

/** One row of the public layer-view projection. `order` is the facade's
 *  view-order index; consumers use it as-is and never re-sort the rows. */
interface LayerViewRow {
  readonly key: string;
  readonly id?: string;
  readonly kind: "layer" | "folder" | "group";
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
interface LayerViewLayer {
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
  readonly kind: "visibility";
  readonly id: string;
  readonly visible?: boolean;
  readonly uiIntent?: UIIntent;
}

/** One UI-intent command: unfold and reveal a row without changing the
 *  layer's visibility or any layer document state. A separate arm from the
 *  visibility write on purpose - a presentation request is not a state value. */
interface LayerUIIntentCommand {
  readonly kind: "uiIntent";
  readonly id: string;
  readonly intent: UIIntent;
}

/** Every command the public dispatch funnel accepts. The union is the
 *  contract `capabilities.commands` is pinned to. */
type LayerCommand = LayerVisibilityCommand | LayerUIIntentCommand;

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
 *  without re-deriving the six factors (those stay internal to the composition). */
type VisibilityVerdict = Pick<VisibilityQuery, "visible"> & {
  readonly reason:
    (typeof LAYER_REASON.visibility)[keyof typeof LAYER_REASON.visibility] | null;
};

/** One public dispatch answer: the write was accepted, or the closed reason it
 *  was not. A boolean cannot carry the reason, so callers branch here instead
 *  of guessing from false. */
type LayerDispatchResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: LayerReason };

/** LayerControl public API, exposed on `map.foliplus.LayerAPI`.
 *
 * Two implementations must satisfy this contract:
 *   - LayerController (full: registry + sorting + panel integration)
 *   - ensureLayerAPI's lightweight default (createLayers/createCanvas only;
 *     registry/query methods are no-ops returning empty results)
 *
 * The members declared below are the surface - there is no second list here.
 * test/js/guard/layerapi-contract pins the interface, the tracked guide table
 * (doc/source/guide/layer-api.md) and the mounted facade keys to each other.
 *
 * **Read-only contract.** LayerAPI is the public surface other controls and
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
 * actually drawn.
 */
/** One component's filter-host capability for one of its layers. */
interface FilterHostRegistration {
  readonly layerId: string;
  /** FILTER_SOURCE member the host answers for. */
  readonly source: string;
  /** The component-owned host callbacks; the store only routes them. */
  readonly host: FilterSourceHost;
}

/** One layer's export-facing physical facts: the carrier Leaflet object, the
 *  layer-owned canvas face and the panes its content lives in. A snapshot, not
 *  a live handle - Export reads it once before its first await. */
interface LayerExportSnapshot {
  readonly id: string;
  readonly carrier: L.Layer | null;
  readonly canvas: HTMLCanvasElement | null;
  readonly panes: readonly string[];
}

/** One layer's export-facing facts as plain data: no Leaflet carrier, no
 *  canvas element, no DOM node, no function. ExportControl holds `map` and
 *  resolves the pane/canvas DOM by name from these facts. */
interface LayerExportFacts {
  readonly id: string;
  /** The runtime carrier kind (tile/vector/canvas/...), not the order kind. */
  readonly kind: LayerKind;
  /** Pane names this layer's content lives in - the same facts
   *  {@link LayerAPI.getLayerPanes} answers. */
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

interface LayerAPI {
  /**
   * Null/undefined convention for the methods below that look a layer up
   * by id: `null` = the id is not registered (not found); `undefined` = the
   * id exists but the value is unset. An optional slot reads `undefined`
   * when the feature is unimplemented — see each method's own note.
   */
  /** API shape capabilities: structural version plus unimplemented-bit flags.
   *  The stub and LayerController hand out the SAME frozen object by reference,
   *  so feature detection cannot depend on which implementation is mounted. */
  readonly capabilities: LayerApiCapabilities;
  /** Human-readable structural version: the same constant capabilities.version derives from. */
  readonly version: string;
  /** True when the full LayerControl panel is mounted on this map, false while
   *  no LayerControl is mounted. Derived from the mounted implementation's owner
   *  table, not a self-reported diagnostic flag: use it instead of probing
   *  `layers` or other slots to tell the two implementations apart. */
  readonly panelMounted: boolean;
  /** One effective visibility verdict for `id`: null when the id is not
   *  registered (or no panel can answer). `reason` names the first failing
   *  factor in the fixed order declared -> container -> zoom -> opacity ->
   *  filter -> ancestor; `visible` is true only when all six hold. The six
   *  factors stay internal - do not re-derive them from this projection. */
  visibilityOf: (id: string) => VisibilityVerdict | null;
  /** One visibility answer for `id`, or null when the id is not registered (or
   *  no panel can answer). `visible` is the six-factor effective verdict,
   *  `intentVisible` is the stored intent fact (user choice, else the author's
   *  declared default) - it never re-derives `visible` - and `reason` names the
   *  first failing factor of the effective verdict. Use `getLayer(id)` to tell
   *  an unknown id from a detached panel. */
  getVisibility: (
    id: string,
  ) => (VisibilityVerdict & { readonly intentVisible: boolean }) | null;
  /** Read-only live proxy over the registered layers (the lightweight stub
   *  returns a frozen empty array). Re-read it; do not cache across
   *  registrations. */
  layers: readonly LayerInfo[];
  /** Every registered layer id in registry order (transient layers included:
   *  a layer on the map stays out of the View by design but is still an id),
   *  frozen. One frozen array per registry revision: repeated reads within a
   *  revision return the same identity. */
  readonly layerIds: readonly string[];
  /** Unregister and remove a layer; returns true if removed. */
  unregisterLayer: (id: string) => boolean;
  /** Delete a layer and drop every persisted value the user set for it — the
   *  single path that erases stored state. Unregister alone never does,
   *  because a component that unregisters itself may simply be temporarily
   *  empty. */
  deleteLayer: (id: string) => boolean;
  /** Drop one id from the stored order so its next registration lands at the
   *  top of the overlay stack instead of returning to the slot the user
   *  arranged. The counterpart to deleteLayer's saved-order prune, but without
   *  the `removedIds` recording — the layer stays registerable. Called by
   *  component clear paths (Heatmap, Measure) after they unregister, so a
   *  clear-and-redraw cycle resets the position rather than preserving it.
   *
   *  Optional: an older `foliplus-common` runtime predates it; treat an
   *  absent slot as a no-op (`false`). */
  forgetSavedOrder?: (id: string) => boolean;
  /** Drop every persisted user value for one id — visibility, opacity, zoom
   *  range with their provenance markers, plus the stored order slot — so the
   *  next registration of that id starts from the author's defaults instead of
   *  inheriting the tuning the user arranged for the previous draw.
   *
   *  Unlike deleteLayer this does not unregister the layer, record it in
   *  `removedIds`, or destroy its label config: the id stays
   *  registerable, so a component that cleared its own data can draw again.
   *  Reachable from an explicit user action alone — the component clear paths
   *  (Heatmap's panel Clear button and LayerControl's overflow Clear Data) —
   *  which is what keeps the two entries erasing the same thing.
   *
   *  @returns true if persisted state was dropped, false when nothing was
   *   stored for this id.
   *
   *  Optional: an older `foliplus-common` runtime predates it; treat an
   *  absent slot as a no-op (`false`).
   */
  dropPersistedLayerState?: (id: string) => boolean;
  /** Drop persisted user state for one id: `"order"` only its stored order
   *  slot (the layer stays registerable and lands by the next declaration),
   *  `"all"` every persisted value the user set (visibility, opacity, zoom
   *  range with provenance, plus the order slot) without unregistering it.
   *  `"all"` is reachable from an explicit user action only - the same
   *  permission the two old slots carry. The tags are compile-time
   *  discriminants: neither is persisted nor enters an event payload.
   *  @returns true when something was dropped. */
  dropPersisted: (id: string, scope: "order" | "all") => boolean;
  /** Bring a registered overlay layer to the front. */
  bringLayerToFront: (id: string) => void;
  /**
   * Programmatically set a layer's visibility — the same transition the panel
   * checkbox performs: the Leaflet layer is added to or removed from the map
   * (`visibility: "native"`), the canvas/face `HIDDEN` class is toggled
   * (`visibility: "pane"`), the panel row's checkbox and toggle-all control
   * follow, and the persisted hidden set is updated so the choice survives a
   * reload.
   *
   * This closes the write side of the visibility contract. The intent
   * (persisted hidden set + `intentProvenance`) is the only stored source;
   * `LayerInfo` itself carries no visibility — so a host page that wanted to
   * hide layers by id never had to synthesize a DOM event against a row it
   * does not own.
   *
   * @returns true if the layer was found and its visibility was set.
   */
  setVisible: (id: string, visible: boolean) => boolean;
  /**
   * Programmatically set a layer's label config — the same write the panel's
   * Label rows perform: the patch is merged in the core label seam over the
   * layer's resolved value, stored as user intent, the labels are repainted
   * and the choice is persisted so it survives a reload. This closes the
   * write side of the label dimension: a host that wants labels on a layer
   * never has to synthesize a change event against a panel row it does not
   * own.
   *
   * Only an owned label surface accepts the write. An unregistered id, a
   * detached panel, a surface whose capability slot declares no label
   * dimension, and a patch naming no known field all return false. Delegated
   * delegated layer (Heatmap/Measure) hands the patch to its styleApply hook
   * instead of storing intent, so the caller sees the same boolean.
   *
   * @returns true if a label field was written.
   */
  setLabel: (id: string, patch: Partial<LabelConfig>) => boolean;
  /** The single public border write. Owned vector layers record intent and
   *  repaint through the border dimension; a delegated layer (Heatmap) hands
   *  the validated patch to its styleApply hook. Read back via getStyle(id).
   *
   *  Downstream-consumer rule: a write surface only — Heatmap/Measure keep reading View/labels;
   *  this never becomes a read channel.
   *
   * @returns true if a border field was written.
   */
  setBorder?: (
    id: string,
    patch: Partial<{ color: string; weight: number }>,
  ) => boolean;
  /** One read-only projection derived from the same resolveOrderViewOf facade
   *  as the panel rows. Both implementations provide it; the lightweight stub
   *  returns an empty view, so a consumer never has to guard the slot. */
  view(): LayerView;
  /** Narrow layer lookup. `null` means the id is not registered; the
   *  lightweight stub owns no registry and also returns `null`. */
  getLayer(id: string): LayerViewLayer | null;
  /** The single public visibility write. Returns false for unknown ids,
   *  unsupported commands and pre-attach calls. A REVEAL command that repeats
   *  the stored visibility returns the reveal outcome instead (false when no
   *  panel is attached or the row cannot be shown). */
  dispatch?(command: LayerCommand): LayerDispatchResult;
  /** Reveal a layer's panel row as a UI-only intent: unfold its role and
   *  ancestor folders, scroll its row into view and briefly highlight it.
   *  This never changes the layer's visibility or layer document state; the
   *  unfolded panel state is persisted like a manual unfold. Returns false for
   *  unknown ids, when no LayerControl panel is attached, and when the row
   *  cannot be shown. The lightweight stub also returns false. */
  reveal: (id: string) => boolean;
  /** The user's stored visibility choice (persisted intent) for a layer id,
   *  or the author's declared default when the user never touched it.
   *  This is the panel checkbox's fact, not the map's membership — a layer
   *  marked visible here may still be off the map because policy (focus,
   *  zoom range) is suppressing it. Callers that need "is it drawn right
   *  now" read the map directly; callers that need "did the user hide it"
   *  read this. Only LayerController implements this; the lightweight stub
   *  has no intent storage, so the slot is unimplemented there and a
   *  consumer sees `undefined`, falling back to `true`.
   */
  intentVisible?: (id: string) => boolean;

  createCanvas: (opts: CreateCanvasOpts) => CreateCanvasAPI;
  createLayers: (opts: CreateLayersOpts) => CreateLayersAPI;
  extractPoints: (
    id: string,
  ) => Array<{ lat: number; lng: number; marker: L.Marker | L.CircleMarker }>;
  /** Read-only traversal of a layer's point markers — the lazy twin of
   *  `extractPoints`: same marker filter, but no coordinate extraction and no
   *  per-point allocation, so a field scan over a 10k-leaf layer does not pay
   *  for objects it never reads. `extractPoints` keeps its contract.
   *
   *  Optional: a component bundle can pair with an older `foliplus-common`
   *  runtime that predates this method (the shared bundle is versioned
   *  independently), and the lightweight API stub may skip it. Callers fall
   *  back to `extractPoints` when it is absent. */
  forEachPoint?: (id: string, fn: (marker: L.Marker | L.CircleMarker) => void) => void;
  /** Plain-data twin of `forEachPoint`: the same marker filter, but the callback
   *  receives one `LayerFeatureData` (geometry + normalised numeric properties),
   *  never a Leaflet object. Optional for older common runtimes; callers fall
   *  back to `forEachPoint`/`extractPoints`. */
  forEachFeature?: (id: string, fn: (feature: LayerFeatureData) => void) => void;
  /** Pane names a registered layer's content lives in (the surface's
   *  synthesized panes included). Unknown id → empty list. */
  getLayerPanes: (id: string) => string[];
  /** Export-facing facts for one registered layer, or null for an unknown id.
   *  Optional: an older common runtime lacks it - consumers check
   *  capabilities.version >= 3 (or the slot) and degrade. */
  exportSnapshot?: (id: string) => LayerExportSnapshot | null;
  /** Ordered registered layer ids: the id source for an export walk.
   *  Deliberately NOT `view().rows` - a transient layer is on the map (it takes
   *  part in z and pane pricing) but stays out of the View by design (only the
   *  panel's layers are projected). */
  exportLayerIds?: () => readonly string[];
  /** One layer's export-facing facts as plain data, or null for an unknown
   *  id. The read never returns a Leaflet carrier, a canvas element, a DOM
   *  node or a function: a consumer resolves those from `map` by the reported
   *  pane names. */
  getExportFacts: (id: string) => LayerExportFacts | null;
  /** Register a component's filter host for one of its layers; returns the
   *  idempotent unregister, or null when no store answers or the layer is
   *  unknown. Optional for older runtimes. */
  registerHost?: (registration: FilterHostRegistration) => (() => void) | null;
  /** Write the author declaration of one (layer, source) slot. */
  setFilterDeclaration?: (
    layerId: string,
    source: string,
    declared: LayerFilter,
  ) => void;
  /** Return the number of geometric features in a registered layer.
   *
   *  Boundary:
   *  - Unregistered id → `null` (the caller treats the id as not found).
   *  - Registered id with no countable features → `undefined` (a BASE role,
   *    a Canvas without a provider, an unknown non-container).
   *
   *  Only LayerController implements this — the lightweight stub has no
   *  registry to count from. Optional so an older foliplus-common runtime
   *  paired with a newer component bundle keeps loading (the shared bundle is
   *  versioned independently). Callers show no count when the method is
   *  absent, so an absent slot never reads as "zero features". */
  getFeatureCount?: (id: string) => number | null | undefined;
  /** Stamp `updatedAt` to now for a runtime mutation that does not re-register.
   *
   *  Optional: an older `foliplus-common` runtime predates it; treat an
   *  absent slot as a no-op (`false`). */
  touchLayer?: (id: string) => boolean;
  /** Move a layer one position toward index 0, respecting role boundaries.
   *  False if already at the top, at a role boundary, or unknown.
   *
   *  Optional: only LayerController implements this — the lightweight stub
   *  has no registry to reorder, so the slot is omitted there and a consumer
   *  reads `undefined`, treating it as `false` (no reorder possible). */
  moveLayerUp?: (id: string) => boolean;
  /** Move a layer one position away from index 0, respecting role boundaries.
   *  False if already at the bottom of its role or unknown.
   *
   *  Optional: only LayerController implements this — the lightweight stub
   *  has no registry to reorder, so the slot is omitted there and a consumer
   *  reads `undefined`, treating it as `false` (no reorder possible). */
  moveLayerDown?: (id: string) => boolean;
  /** Move a registered layer: `"up"`/`"down"` one position within its role,
   *  `"front"` to the head of its role. Respects the role boundary and returns
   *  false when the layer is unknown, already at the requested edge, or a base
   *  layer cannot cross the overlay/base boundary. The direction tag is a
   *  compile-time discriminant: it is not persisted and never enters an event
   *  payload. */
  moveLayer: (id: string, to: "up" | "down" | "front") => boolean;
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
   *  Only LayerController implements this — the lightweight stub
   *  returns `null`. Optional so an older foliplus-common runtime
   *  paired with a newer component bundle keeps loading (the shared
   *  bundle is versioned independently). Callers fall back to the
   *  panel when the method is absent. */
  getStyle?: (id: string) => LayerStyleSnapshot | null;
  /** The single write funnel for a layer's content change: bumps that layer's
   *  derived-state revision and publishes LAYER_ITEM_CONTENT_CHANGE. Providers
   *  call this instead of bumping any cache or emitting a legacy count event. */
  dataChanged: (id: string) => void;
}

/** One feature of a registered layer as plain data: no Leaflet handle, no DOM
 *  node, no function. */
interface LayerFeatureData {
  /** `<layerId>:<index>`, transient within one walk - never persisted. */
  readonly id: string;
  readonly layerId: string;
  readonly geometry: LayerFeatureGeometry;
  /** Normalised numeric fields: `"value"` (marker value), `"options.value"`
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
 *  {@link LayerAPI.getStyle}. Aggregates the per-dimension `value()`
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
    /** The effective icon-colour opacity (0-100). A color inherited from the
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
  LayerAPI,
  LayerApiCapabilities,
  LayerCommand,
  LayerDispatchResult,
  LayerExportFacts,
  LayerReason,
  LayerView,
  LayerViewLayer,
  LayerViewRow,
  LayerFeatureData,
  LayerVisibilityCommand,
  StyleProvenance,
  LayerStyleSnapshot,
  FilterHostRegistration,
  LayerExportSnapshot,
  SnapshotPoint,
  LayerSnapshot,
  VisibilityVerdict,
};
