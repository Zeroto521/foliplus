// core/layer/query/type — transient query type landing spot.
// Final ownership follows query/api; do not anchor new logic here.
import type { LAYER_API_CAPABILITIES, STYLE_PROVENANCE, UI_INTENT } from "../const.js";
import type { LabelConfig, StyleMode, ValueConfig } from "../intent.js";
import type { LayerInfo, LayerKind } from "../model/layer.js";
import type { LayerRole } from "../role.js";
import type {
  CreateCanvasAPI,
  CreateCanvasOpts,
  CreateLayersAPI,
  CreateLayersOpts,
  RegisterLayerOpts,
} from "../runtime/type.js";
import type { VisibilityQuery, VisibilityReason } from "../visibility.js";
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

/** One read-only view snapshot. `version` moves once per successful applyDoc. */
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
  readonly source?: string;
}

/** The published API capability table, derived from LAYER_API_CAPABILITIES
 *  (const.ts) so the advertised shape and the runtime value cannot drift. */
type LayerApiCapabilities = typeof LAYER_API_CAPABILITIES;

/** The published visibility answer: the effective verdict plus the first
 *  failing factor's name. `visible` stays tied to VisibilityQuery; `reason`
 *  names the VisibilityReason union so callers can branch on it without
 *  re-deriving the six factors (those stay internal to the composition). */
type VisibilityVerdict = Pick<VisibilityQuery, "visible"> & {
  readonly reason: VisibilityReason | null;
};

/** LayerControl public API, exposed on `map.foliplus.LayerAPI`.
 *
 * Two implementations must satisfy this contract:
 *   - LayerController (full: registry + sorting + panel integration)
 *   - ensureLayerAPI's lightweight default (createLayers/createCanvas only;
 *     registry/query methods are no-ops returning empty results)
 *
 * **Read-only contract.** LayerAPI is the public surface other controls and
 * third-party code interact with. It exposes registry queries (layers,
 * intentVisible, getLayerPanes, getLayersByType, extractPoints), layer
 * mutation (registerLayer, unregisterLayer, deleteLayer, setVisible,
 * setLabel, bringLayerToFront, moveLayerUp/Down), and content creation
 * (createLayers, createCanvas). It deliberately does not expose any UI
 * state — no panel visibility, no row positions, no toggle-all state, no
 * focus rectangles. Those live inside LayerUI and are reached via the
 * event bus, not through this interface.
 *
 * Any future read accessor added to this interface (visibility, role,
 * folder, …) must report the effective map state — registry membership,
 * pane membership, the map's own layer state — never the panel's stored
 * UI intent. getStyle sets the precedent: it reports what the map paints,
 * not what a panel happens to have stored.
 */
interface LayerAPI {
  /**
   * Null/undefined convention for the methods below that look a layer up
   * by id: `null` = the id is not registered (not found); `undefined` = the
   * id exists but the value is unset. An optional slot reads `undefined`
   * when the feature is unimplemented — see each method's own note.
   */
  /** Diagnostic marker (true = LayerController, false = lightweight stub).
   * Not authoritative for dependency checks — use isRealLayerControl, which
   * asserts the registry-delegating `layers` getter that only LayerController
   * has.  Kept for ad-hoc logging / debugging convenience.
   */
  isLayerControl: boolean;
  /** API shape capabilities: structural version plus unimplemented-bit flags.
   *  The stub and LayerController hand out the SAME frozen object by reference,
   *  so feature detection cannot depend on which implementation is mounted. */
  readonly capabilities: LayerApiCapabilities;
  /** One effective visibility verdict for `id`: null when the id is not
   *  registered (or no panel can answer). `reason` names the first failing
   *  factor in the fixed order declared -> container -> zoom -> opacity ->
   *  filter -> ancestor; `visible` is true only when all six hold. The six
   *  factors stay internal - do not re-derive them from this projection. */
  visibilityOf: (id: string) => VisibilityVerdict | null;
  /** Ordered array of layers (frozen read-only snapshot of the registry). */
  layers: readonly LayerInfo[];
  /** Register a layer; returns its row element (or null on failure). */
  registerLayer: (opts: RegisterLayerOpts) => HTMLElement | null;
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
  dispatch?(command: LayerVisibilityCommand): boolean;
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
  getLayerPanes: (layer: L.Layer) => string[];
  getLayersByType: (
    type: string,
  ) => Array<{ id: string; name: string; layer: L.Layer | null }>;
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

/** One dimension's provenance in a style snapshot — who owns the effective
 *  value right now. `"intent"` — a stored user override; `"author"` —
 *  declared default still in force; `"declared"` — Python CONFIG seeded a
 *  declared value (the author wrote an entry, so it is not just the
 *  built-in default); `"none"` — the gate rejects the layer for this
 *  dimension (the surface cannot carry it), so the read is absent. */
type StyleProvenance = (typeof STYLE_PROVENANCE)[keyof typeof STYLE_PROVENANCE];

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
  id: string;
  /** Whole-layer opacity (0-1). */
  opacity?: number;
  /** Zoom range in force (row endpoints resolved against map bounds). */
  zoomRange?: { min: number; max: number };
  /** Per-dimension provenance. */
  provenance: {
    opacity?: StyleProvenance;
    zoomRange?: StyleProvenance;
    fill?: StyleProvenance;
    border?: StyleProvenance;
    size?: StyleProvenance;
    icon?: StyleProvenance;
    iconColor?: StyleProvenance;
    markerColor?: StyleProvenance;
    label?: StyleProvenance;
  };
  /** Fill paint in force. `mode` is the display mode the panel
   *  publishes (solid / value / original / followFill); for
   *  `mode: "value"` the classification lives on `value` (the
   *  same `ValueConfig` the fill row reads). `perFeature` is true when
   *  the author declared per-feature paint (a geopandas explore layer) —
   *  `color` is then `undefined` (each leaf carries its own) and
   *  `note` is a locale-resolved readout for host UIs. */
  fill?: {
    color?: string;
    opacity?: number | null;
    mode?: StyleMode;
    value?: ValueConfig;
    perFeature?: boolean;
    note?: string;
  };
  /** Stroke paint. Same shape as fill, plus `weight`. */
  border?: {
    color?: string;
    weight?: number;
    mode?: StyleMode;
    value?: ValueConfig;
    perFeature?: boolean;
    note?: string;
  };
  /** Marker radius (CircleMarker only). */
  size?: { radius?: number };
  /** Marker glyph + its color / markerColor overrides. */
  icon?: {
    glyph?: string;
    color?: string;
    /** The effective icon-colour opacity (0-100). A color inherited from the
     *  author declares no glyph opacity, so it falls back to the 100% the
     *  panel row shows. */
    colorOpacity?: number;
    markerColor?: string;
    /** The effective marker-chassis opacity (0-100); 100 when the author
     *  declares no chassis opacity. */
    markerColorOpacity?: number;
  };
  /** Label config. Label is the content dimension of the Label role — it
   *  carries no capability gate and always reports the effective config
   *  (built-in default ⊕ author declaration ⊕ user intent), unlike the paint
   *  dimensions whose value comes from the style reader table. */
  label?: {
    show?: boolean;
    field?: string;
    color?: string;
    size?: number;
    format?: NumberStyle;
    collide?: boolean;
  };
}

/** One point leaf of a layer, with its normalised numeric fields.
 *
 *  A marker carries a value in three shapes today — `value` (folium's
 *  documented contract), `options.value` (the same contract via the
 *  Leaflet options bag), and a bare `feature.properties.<key>` (GeoJSON's
 *  standard container). `fields` collapses them to one flat record so
 *  downstream consumers (aggregation, filtering) never re-branch the
 *  three cases. When the same key appears in both an explicit contract
 *  and `feature.properties`, the explicit contract wins; the collision
 *  is not silent (see `buildLayerSnapshot`).
 */
interface SnapshotPoint {
  readonly lat: number;
  readonly lng: number;
  /** The marker, for consumers that need to reuse Leaflet identity. */
  readonly marker: L.Marker | L.CircleMarker;
  /** Normalised numeric fields, key → value. Only `typeof v === "number" &&
   *  Number.isFinite(v)` — NaN / ±Infinity / numeric strings are excluded,
   *  so a predicate that reads the record never sees a sentinel value. */
  readonly fields: Readonly<Record<string, number>>;
}

/** A layer's point leaves, read once and cached alongside the runtime row.
 *
 *  Geometry (`points`) and value summaries (`numericFields`, `ranges`)
 *  are computed in one pass over `walkLeaf`; binning depends on the
 *  coordinates, filtering only on field values, and every reader of the
 *  snapshot shares the same single source instead of walking the layer
 *  again. Consumers that need a per-cell geometric grouping (the
 *  Heatmap's H3 resolution) bin the snapshot themselves and cache that
 *  derived view separately.
 */
interface LayerSnapshot {
  /** Every point leaf, deduped by `L.stamp`, in walk order. */
  readonly points: ReadonlyArray<SnapshotPoint>;
  /** Numeric field names, first-seen order — the picker's contents. */
  readonly numericFields: ReadonlyArray<string>;
  /** Field name → [min, max] over finite values, for slider bounds. */
  readonly ranges: Readonly<Record<string, readonly [number, number]>>;
}

export type {
  LayerAPI,
  LayerApiCapabilities,
  LayerView,
  LayerViewLayer,
  LayerViewRow,
  LayerVisibilityCommand,
  StyleProvenance,
  LayerStyleSnapshot,
  SnapshotPoint,
  LayerSnapshot,
  VisibilityVerdict,
};
