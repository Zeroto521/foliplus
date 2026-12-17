import * as CONST from "./const.js";
import { ControlStatePersistence } from "./controlState.js";
import { readDeclaredFilter } from "./declared/index.js";
import { createAttributionPart } from "./domain/attribution.js";
import { createCounts } from "./domain/count.js";
import { FilterCache } from "./domain/filterCache.js";
import {
  LayerIntentStore,
  LayerOrchestration,
  createFilterHost,
} from "./domain/index.js";
import { createLabelWritePart } from "./domain/labelWrite.js";
import { createOrderCommands } from "./domain/orderCommand.js";
import { createPresenceRegister } from "./domain/presence/register.js";
import { createPresenceRetire } from "./domain/presence/retire.js";
import { createQueryWalk } from "./domain/queryWalk.js";
import { createStyleQuery } from "./domain/styleQuery.js";
import { createVisibilityPart, reject } from "./domain/visibility.js";
import { type LayerControllerEnv, NO_OP_ENV } from "./env.js";
import type { FolderCreateResult, FolderRenameResult } from "./folderRefusal.js";
import { LabelManager } from "./label/index.js";
import { createPersistenceFilterDoc } from "./persistence/filterDoc.js";
import { LayerPersistence } from "./persistence/index.js";
import { createPersistenceOrderDoc } from "./persistence/orderDoc.js";
import { createPersistenceSavedOrder } from "./persistence/savedOrder.js";
import { type ProjectionBatch } from "./ui/apply.js";
import { type LayerUI } from "./ui/index.js";
import { createPanelHost } from "./ui/lifecycle.js";
import { revealLayer } from "./ui/reveal.js";
import {
  EVENTS,
  type EventBus,
  type EventOrigin,
  ORIGIN_KIND,
  PROGRAMMATIC_VIA,
  SYSTEM_VIA,
  SettledOperation,
  type ViewChangeHint,
  ensureEvents,
  publish,
} from "#core/event/index.js";
import {
  type BorderPatch,
  COMMAND_TYPES,
  type Command,
  type CommandOutcome,
  type CreateCanvasAPI,
  type CreateCanvasOpts,
  type CreateColorAPI,
  type CreateColorOpts,
  type CreateLayersAPI,
  type CreateLayersOpts,
  DIM,
  FILTER_SOURCE,
  type FilterHostRegistration,
  type FilterStore,
  type FolderView,
  HIDDEN_BIT,
  type HiddenBit,
  LAYER_API_CAPABILITIES,
  LAYER_API_VERSION,
  LAYER_REASON,
  type LabelConfig,
  type LayerAPI,
  type LayerApiCapabilities,
  type LayerCommand,
  type LayerDeclaration,
  type LayerDispatchResult,
  type LayerExportFacts,
  type LayerExportSnapshot,
  LayerFactory,
  type LayerFeatureData,
  type LayerFilter,
  type LayerFilterFeatures,
  type LayerFilterModel,
  LayerInfoRegistry,
  type LayerKind,
  type LayerRole,
  type LayerStyleSnapshot,
  type LayerSurface,
  type LayerView,
  type LayerViewLayer,
  type LayerViewRow,
  type LayerVisibilityCommand,
  type OrderDoc,
  type OrderView,
  PaneManager,
  ROLE,
  ROLE_ORDER,
  type RegisterLayerOpts,
  type StyleApply,
  SurfaceIndex,
  UI_INTENT,
  type VisibilityQuery,
  type VisibilityVerdict,
  applyLeafClass,
  borderPatch,
  buildFilterFeatures,
  createHiddenFilterQuery,
  createLeafElementCache,
  createLeafHiddenIndex,
  dispatchCommand,
  ensureFilterStore,
  findLayer,
  folderOf,
  forwardDispatch,
  hasLayerControl,
  layerIdOf,
  layerKeyOf,
  normalizeFolderName,
  visibleDomOf,
  walkLeaf,
} from "#core/layer/index.js";
import { registerIconReplay } from "#core/leaflet/index.js";
import { layerShadow, layerUrl } from "#core/leafletAdapter.js";
import type { ConfigLayer } from "#foliplus/config-schema.js";
import { type Debounced, debounce } from "#platform/debounce.js";
import {
  type FrameBatch,
  type FrameScheduler,
  createFrameBatch,
} from "#platform/frameBatch.js";
import type { Logger } from "#platform/type.js";
import { getDimension } from "#control/LayerControl/ui/style/registry.js";

// The public surface is LayerAPI (core/layer/query/type.ts); this class
// implements it and narrowLayerApi mounts the facade. The interface, the doc
// table and the mounted keys are pinned by test/js/guard/layerapi-contract -
// no boundary list is kept here.

/** What one ordering pass observed. `skipped` is the re-entrant case: another
 *  pass was already in flight, so this call priced nothing and `failed` is
 *  empty by construction — not the same answer as "everything priced". */
interface EnforceOrderResult {
  readonly failed: readonly string[];
  readonly skipped: boolean;
}

/** The generic enum filter truncates a large discrete domain for the panel.
 *  The truncation is a display-layer policy only: the matching semantics never
 *  change, so a value beyond the shown list still matches the committed filter.
 *  The panel shows the shared hint so the user knows the list is partial. */
/** Computed key for the captured author name: the single-write guard scans
 *  literal `authorName:` properties, so the public narrow projection writes
 *  it through this key without adding a second write point. */
const AUTHOR_NAME_KEY = "authorName" as const;

const ENUM_OPTION_LIMIT = 50;

/** The generic filter presence probe scans at most this many geometry leaves.
 *  Column-shaped GeoJSON means the first K leaves represent the field shape
 *  with near-certainty, so an O(K) bounded scan answers
 *  "does this layer expose any filterable field" without a full walk. The
 *  probe is conservative by design: a layer whose first PROBE_K (64)
 *  leaves carry no property value reads false even when a later leaf has
 *  one — the menu hides the Filter entry until the author declares a
 *  filter explicitly (a column-shaped GeoJSON whose first 64 rows are
 *  property-empty must declare its filterable field). */
const PROBE_K = 64;

const DISPATCH = LAYER_REASON.dispatch;

/** The one constructor of a public visibility command. The helper owns the
 *  `kind` tag, so a new command field is added here once instead of at every
 *  call site, and the production tree keeps exactly one construction point
 *  (pinned by test/js/guard/reveal-consumer). */
const visibilityCommand = (
  opts: Omit<LayerVisibilityCommand, "kind">,
): LayerVisibilityCommand => ({ ...opts, kind: "visibility" });

/** The LayerAPI surface mounted on the map: exactly the public contract.
 *
 *  `map.foliplus.LayerAPI` used to be the LayerController itself, so a runtime
 *  holder could reach the controller's internal ui/domain/label/orderDoc
 *  members even though the type hides them. Forwarding the contract members
 *  into one narrow object makes the type and the runtime the same boundary;
 *  `test/js/guard/layerapi-contract` pins the exposed key set against the
 *  interface. Getters stay getters: `layers` and `panelMounted` are reads, so the
 *  facade keeps its descriptor shape and cannot be mistaken for the
 *  lightweight stub's plain values. */
const narrowLayerApi = (ctrl: LayerController): LayerAPI => ({
  get capabilities() {
    return ctrl.capabilities;
  },
  get version() {
    return ctrl.version;
  },
  get panelMounted() {
    return ctrl.panelMounted;
  },
  get layers() {
    return ctrl.layers;
  },
  get layerIds() {
    return ctrl.layerIds;
  },
  visibilityOf: id => ctrl.visibilityOf(id),
  getVisibility: id => ctrl.getVisibility(id),
  unregisterLayer: id => ctrl.unregisterLayer(id),
  deleteLayer: id => ctrl.deleteLayer(id),
  forgetSavedOrder: id => ctrl.forgetSavedOrder(id),
  dropPersistedLayerState: id => ctrl.dropPersistedLayerState(id),
  dropPersisted: (id, scope) => ctrl.dropPersisted(id, scope),
  bringLayerToFront: id => ctrl.bringLayerToFront(id),
  setVisible: (id, visible) => ctrl.setVisible(id, visible),
  setLabel: (id, patch) => ctrl.setLabel(id, patch),
  setBorder: (id, patch) => ctrl.setBorder(id, patch),
  view: () => ctrl.view(),
  getLayer: id => ctrl.getLayer(id),
  dispatch: command => ctrl.dispatch(command),
  reveal: id => ctrl.reveal(id),
  intentVisible: id => ctrl.intentVisible(id),
  createCanvas: opts => ctrl.createCanvas(opts),
  createLayers: opts => ctrl.createLayers(opts),
  extractPoints: id => ctrl.extractPoints(id),
  forEachPoint: (id, fn) => ctrl.forEachPoint(id, fn),
  forEachFeature: (id, fn) => ctrl.forEachFeature(id, fn),
  getLayerPanes: id => ctrl.getLayerPanes(id),
  exportSnapshot: id => ctrl.exportSnapshot(id),
  exportLayerIds: () => ctrl.exportLayerIds(),
  getExportFacts: id => ctrl.getExportFacts(id),
  registerHost: registration => ctrl.registerHost(registration),
  setFilterDeclaration: (layerId, source, declared) =>
    ctrl.setFilterDeclaration(layerId, source, declared),
  getFeatureCount: id => ctrl.getFeatureCount(id),
  touchLayer: id => ctrl.touchLayer(id),
  moveLayerUp: id => ctrl.moveLayerUp(id),
  moveLayerDown: id => ctrl.moveLayerDown(id),
  moveLayer: (id, to) => ctrl.moveLayer(id, to),
  getStyle: id => ctrl.getStyle(id),
  dataChanged: id => ctrl.dataChanged(id),
});

class LayerController implements LayerAPI {
  /** Published API shape capabilities: the SAME frozen table the lightweight
   *  stub hands out, by reference, so feature detection is implementation-
   *  independent. */
  readonly capabilities: LayerApiCapabilities = LAYER_API_CAPABILITIES;
  /** Human-readable structural version: one constant, no second literal. */
  readonly version: string = LAYER_API_VERSION;
  /** True when a full LayerControl owns this map: the owner table is the one
   *  authority, so the value cannot be self-reported by an implementation. */
  get panelMounted(): boolean {
    return hasLayerControl(this.map);
  }
  /** The narrow facade mounted on the map (see narrowLayerApi). */
  private layerApi: LayerAPI | null = null;
  map: L.Map;
  /** Per-map event bus — bound once in the constructor (ensure-style getters
   *  return the cached instance, so hold it like the logger does). */
  events: EventBus;
  /** Public view snapshot: rebuilt once per applyCommand from the same facade
   *  result as rows/z/folderView, never from a second resolver call. */
  private publicView: LayerView = Object.freeze({
    rows: Object.freeze([]),
    version: 0,
  });
  /** Only the nextViewVersion apply port increments this counter. */
  private viewVersion = 0;
  /** One apply at a time: a reentrant call (an event handler or a port callback
   *  dispatching while an outer apply is still running) is queued and drained
   *  after the outer apply settles, never nested inside its effects. */
  private applyInFlight = false;
  private readonly applyQueue: Array<() => void> = [];
  /** The version most recently published on LAYER_VIEW_CHANGED. The one
   *  publication seam below never emits twice for a version, whether the
   *  version came from runEffects or from a panel-only bump. */
  private lastPublishedViewVersion = -1;
  /** Hints/origin/operation for a projection-only apply. The ABSENT command
   *  below changes no doc but still goes through the one apply funnel, so the
   *  view version has exactly one allocation site (runEffects). */
  private pendingViewHints: readonly ViewChangeHint[] | null = null;
  private pendingViewOperation: SettledOperation | null = null;
  private pendingViewOrigin: EventOrigin | null = null;
  /** Ids re-registered during an in-flight retirement fan-out. Registration
   *  marks this directly; the old row-event listeners are gone with the
   *  collapsed event table. */
  private retirementReplacements: Set<string> | null = null;
  private layerRowById = new Map<string, LayerViewRow>();
  declare layerRegistry: LayerInfoRegistry;
  declare pendingRegistrations: LayerInfo[];
  declare uiContainer: HTMLElement | null;
  declare isEnforcing: boolean;
  declare isDestroyed: boolean;
  declare panes: PaneManager;
  /** The rendering face of each registered layer, keyed by layer id. Created on
   *  registration (and materialized before the layer joins the map) and dropped
   *  on unregistration — it is the replacement for the stamp-keyed fallback
   *  pane map and the per-layer `options.paneSet` "already moved" flag. The two
   *  directions (id and layer stamp) are one `SurfaceIndex`; production writes
   *  go through it so the reverse edge cannot drift. */
  declare surfaceIndex: SurfaceIndex;
  /** Reverse ownership for leaves the write-point index cannot answer:
   *  nested groups and third-party trees. The value is the surface the leaf
   *  was last attributed to; a positive hit skips the all-surface tree walk
   *  on repeated add/remove events. The attribution path overwrites it on a
   *  move and deletes it on removal, so a stale entry cannot outlive its
   *  membership. WeakMap keys follow the layer object, not an `L.stamp` row.
   */
  private readonly attributedOwner = new WeakMap<L.Layer, LayerSurface>();
  /** Capability projection snapshot, keyed by layer id: what each surface
   *  advertised at the end of the last ordering pass. The next pass diffs
   *  against it and announces the ids whose projection moved, so a UI that
   *  rendered a capability at open time (the style panel) can re-render the
   *  rows the live tree now supports. Seeded on first sight, never persisted.
   */
  private capabilitySnapshot = new Map<string, string>();

  declare factory: LayerFactory;
  declare ui: LayerUI | null;
  declare debouncedEnforce: Debounced;
  persistence: LayerPersistence;
  controlState: ControlStatePersistence;
  /** The derived folder layout (folder identity, branch order and member
   *  assignment), projected from the order doc by the resolve facade. The doc is
   *  the single source; this mirror is re-derived on every applyCommand and is
   *  never persisted. Reads go through `folderView` / `folderOf`. */
  private folderViewValue!: FolderView;
  /** The single order source: the order document. The layout mirror and
   *  the registry array are DERIVED from it by resolveOrderView,
   *  so nothing can diverge from the doc by construction. Persisted as the
   *  bare record (no version); an unknown record is dropped and rebuilt as
   *  the default. */
  orderDoc!: OrderDoc;
  /** CONF.data declaration order (the default layout source). */
  private declarations: LayerDeclaration[] = [];
  /** The last derived OrderView (rows/entries/z). Set by every applyCommand + the boot;
   *  the panel reads this — the UI and the registry share ONE projection. */
  private lastView!: OrderView;
  declare label: LabelManager;
  declare domain: LayerOrchestration;
  /** Order/folder command part: this class keeps only the public forwarding. */
  private readonly orderCommand: ReturnType<typeof createOrderCommands>;
  /** Style-snapshot query part: controller keeps only the LayerAPI forwarding. */
  private readonly styleQuery: ReturnType<typeof createStyleQuery>;
  /** Label write part: controller keeps only the LayerAPI forwarding. */
  private readonly labelWrite: ReturnType<typeof createLabelWritePart>;
  /** Registration entry points: controller keeps only the LayerAPI forwarding. */
  private presenceRegister!: ReturnType<typeof createPresenceRegister>;
  /** Retirement/delete transaction: controller keeps only the LayerAPI forwarding. */
  private presenceRetire!: ReturnType<typeof createPresenceRetire>;
  /** Visibility part: controller keeps only the public forwarding. */
  private readonly visibility: ReturnType<typeof createVisibilityPart>;
  /** Surface-attribution core: which live surface owns a leaf and which
   *  capability projection moved. The index and maps it reads stay here. */
  private attribution!: ReturnType<typeof createAttributionPart>;
  /** Per-layer intent store — domain-owned, exposed on
   *  LayerUI as a read-only getter. Read via `this.intentStore` internally
   *  (register gate, deleteLayer) and via `ui.intentStore` externally. */
  declare intentStore: LayerIntentStore;
  /** The generic data-layer filter's committed filter per layer id. This
   *  controller is the filter's single owner for ordinary data layers; the
   *  LayerControl panel reads/writes through the injected filterProvider /
   *  filterSetter, and LAYER_FILTER_CHANGE is published after the state here
   *  is settled. Absent = no filter. Heatmap/Measure own their own filters. */
  /** The shared per-map filter store (single persistence / ownership home for
   *  every filter surface on the map). The generic surface writes through it;
   *  filter-unify design removes the map. */
  private readonly filterStore: FilterStore;
  /** The adapter this controller binds to the shared filter store; kept by
   *  identity so destroy releases exactly its own binding and never a second
   *  controller's. */
  private readonly filterAdapter: Parameters<FilterStore["setAdapter"]>[0] = {
    read: () => this.persistenceFilterDoc.readFilterDoc(),
    write: filters => this.persistenceFilterDoc.writeFilterDoc(filters),
  };
  /** Generic filter hosts already registered on the store, per layer id. */
  /** The generic filter's hidden-leaf set per layer id, kept so the label
   *  walk can skip hidden leaves without recomputing the filter, and so the
   *  class pass can diff old vs new. Set (not WeakSet) is iterable, hence a
   *  strong reference: 12k leaves ≈ 12k × ~16B ≈ 192KB while the layer is
   *  registered. Every retirement funnel (unregisterLayer, deleteLayer, the
   *  component-owned clear, and retireEntry itself) deletes this entry, so
   *  the set never outlives its layer's registry entry. */
  private readonly hiddenIndex = createLeafHiddenIndex();
  /** The sole read face of the hidden mask; all Filter-bit reads go here. */
  readonly hiddenFilterQuery = createHiddenFilterQuery(this.hiddenIndex);
  /** Leaf → element cache for class diffs. `visibleDomOf` runs on the first
   *  write for a leaf, on the matching layer add/remove event, and on an icon
   *  rebuild that swaps the element; cached arrays hold elements already
   *  owned by the leaves, so this adds no leaf retention. Group add/remove
   *  clears the whole cache; a single leaf only forgets itself. */
  private readonly leafClassCache = createLeafElementCache();
  /** Tier1 presence-probe cache: layerId -> {revision, has}. A menu row
   *  render must not re-scan the layer, so the probe answer is cached per
   *  (layerId, dataRevision) — a stale row (unbumped) is a cache hit. */
  private readonly filterProbe = new Map<string, { revision: number; has: boolean }>();
  /** Tier2 derived caches: the per-layer filter feature snapshot and the
   *  content revision it was built at. Shared by the filter host, the label
   *  cache and the panel model so one walk serves every reader. */
  readonly filterCache = new FilterCache();
  /** Filter writes are coalesced to one store commit per frame. */
  private readonly filterFrame: FrameBatch<string, LayerFilter | undefined>;
  /** Generic filter host: all stateful filter work is delegated here. */
  private filterHost!: ReturnType<typeof createFilterHost>;
  /** Order-document storage half: the doc itself stays on the controller and
   *  the part reads/writes it through docOf/setDoc ports. */
  private persistenceOrderDoc!: ReturnType<typeof createPersistenceOrderDoc>;
  /** The single filter-document write funnel. */
  private persistenceFilterDoc!: ReturnType<typeof createPersistenceFilterDoc>;
  /** Saved-order replay and stored-state replay. */
  private persistenceSavedOrder!: ReturnType<typeof createPersistenceSavedOrder>;
  /** Panel half of the lifecycle: map listeners, mount tail, attach, teardown. */
  private panelHost!: ReturnType<typeof createPanelHost>;
  /** G6 type/count cache and its one invalidation funnel, owned by the domain
   *  part; the orchestrator keeps the derived-state barrier call sites. */
  private readonly counts: ReturnType<typeof createCounts>;
  /** G7 read-only traversals over the resolved leaf tree. */
  private readonly queryWalk: ReturnType<typeof createQueryWalk>;
  /** The icon-replay handler registered on the shared markerIcon module. A
   *  marker icon rebuild swaps the element but not the leaf; this re-applies
   *  the filter hidden class so the DOM class and the leaf-keyed hidden set
   *  stay in agreement. Registered idempotently, unregistered on destroy. */
  private readonly onIconReplay: (leaf: L.Layer) => void = (leaf: L.Layer): void => {
    const id = this.layerIdOfLeaf(leaf);
    if (id === null) return;
    if (!this.hiddenFilterQuery.hasBit(id, leaf)) return;
    this.hiddenIndex.noteElementReplay(id, leaf);
    // The icon rebuild swapped the leaf's element: read the fresh DOM once
    // and write the class directly. No temporary Sets on this hot path.
    this.leafClassCache.forget(leaf);
    applyLeafClass(visibleDomOf(leaf), true, CONST.CLASSES.FILTER_HIDDEN);
  };

  declare onLayerAdd: (event: L.LeafletEvent) => void;
  declare onLayerRemove: (event: L.LeafletEvent) => void;
  declare layerPanesOf: (layer: L.Layer) => string[];

  /** Pane names a registered layer's content lives in (public, id-based). */
  getLayerPanes(id: string): string[] {
    // O(1) by key: the registry owns the id index, so a public read must not
    // scan the ordered list (one linear find per id is O(n^2) over an export).
    const layer = this.layerRegistry.get(id)?.layer;
    return layer ? this.layerPanesOf(layer) : [];
  }

  /** The export read: one snapshot per layer, never the registry record. */
  exportSnapshot(id: string): LayerExportSnapshot | null {
    const info = this.layerRegistry.get(id);
    if (!info) return null;
    return Object.freeze({
      id,
      carrier: info.layer ?? null,
      canvas: info.canvas ?? null,
      panes: Object.freeze(this.getLayerPanes(id)),
    });
  }

  /** The pure export facts: pane names and the canvas pane, with no carrier or
   *  canvas element. ExportControl resolves the DOM from `map` by name. */
  getExportFacts(id: string): LayerExportFacts | null {
    const info = this.layerRegistry.get(id);
    if (!info) return null;
    const layer = info.layer ?? null;
    const shadowPanes = layer ? this.shadowPanesOf(layer) : [];
    const tile = layer ? this.tileFactsOf(layer) : undefined;
    return Object.freeze({
      id,
      kind: info.kind,
      panes: Object.freeze(this.getLayerPanes(id)),
      canvasPane: info.canvas ? info.paneName : null,
      ...(tile ? { tile } : {}),
      ...(shadowPanes.length ? { shadowPanes } : {}),
    });
  }

  /** Pane names this layer's marker shadows ride in. Facts, not admission:
   *  ExportControl still applies `isAdmittedRoot` per element and dedupes by
   *  element, so this set may be a superset without overdrawing. Pane
   *  resolution mirrors Export's `paneNameOf` until the shared-owner move
   *  (P3 ledger) lands. */
  private shadowPanesOf(layer: L.Layer): readonly string[] {
    const panes = this.map.getPanes() as Record<string, HTMLElement | undefined>;
    const names = new Set<string>();
    walkLeaf(layer, leaf => {
      const shadow = layerShadow(leaf);
      if (!shadow || window.getComputedStyle(shadow).display === "none") return;
      for (let node = shadow.parentElement; node; node = node.parentElement) {
        const name = Object.keys(panes).find(key => panes[key] === node);
        if (name) {
          names.add(name);
          break;
        }
      }
    });
    return Object.freeze([...names].sort());
  }

  /** Tile source facts for a raster carrier; absent for everything else. The
   *  shape is the one `renderer/tile.ts` reads today, so the migration is a
   *  source swap, not a second interpretation. */
  private tileFactsOf(layer: L.Layer): LayerExportFacts["tile"] {
    if (!(layer instanceof L.TileLayer)) return undefined;
    const urlTemplate = layerUrl(layer);
    if (!urlTemplate) return undefined;
    const opts = layer.options;
    // An array subdomain list is only ever indexed at 0 by the tile pass.
    const subdomains = Array.isArray(opts.subdomains)
      ? opts.subdomains[0]
      : opts.subdomains;
    return Object.freeze({
      urlTemplate,
      ...(subdomains !== undefined ? { subdomains } : {}),
      ...(typeof opts.tileSize === "number" ? { tileSize: opts.tileSize } : {}),
      ...(typeof opts.zoomOffset === "number" ? { zoomOffset: opts.zoomOffset } : {}),
      ...(typeof opts.opacity === "number" ? { opacity: opts.opacity } : {}),
      ...(typeof opts.minZoom === "number" ? { minZoom: opts.minZoom } : {}),
      ...(typeof opts.maxZoom === "number" ? { maxZoom: opts.maxZoom } : {}),
    });
  }

  /** The ordered id list an export walks: registry order, not the panel
   *  projection (a transient layer is on the map but stays out of the View). */
  exportLayerIds(): readonly string[] {
    return Object.freeze(this.layerRegistry.layers.map(info => info.id));
  }

  /** Register a component's filter host for one of its layers; the returned
   *  disposer is idempotent. Null when this controller has no store. */
  registerHost(registration: FilterHostRegistration): (() => void) | null {
    const store = this.filterStore;
    if (!store) return null;
    const { layerId, source, host } = registration;
    store.registerHost(layerId, source, host);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      store.unregisterHost(layerId, source);
    };
  }

  /** Write the author declaration of one (layer, source) slot. */
  setFilterDeclaration(layerId: string, source: string, declared: LayerFilter): void {
    this.filterStore?.setDeclaration(layerId, source, declared);
  }
  private readonly T: (key: string) => string;
  private readonly log: Logger;
  /** Component config from the control env — injected into domain managers.
   *  Held here because init() runs from the constructor and cannot see its
   *  env parameter directly. */
  private readonly configRef: ConfigLayer;

  constructor(
    mapInstance: L.Map,
    data: LayerInfo[],
    env: LayerControllerEnv = NO_OP_ENV,
    filterFrame?: FrameScheduler,
  ) {
    this.map = mapInstance;
    this.T = env.T;
    this.log = env.log;
    this.orderCommand = createOrderCommands({
      docOf: () => this.orderDoc,
      registryOf: () => this.layerRegistry,
      folderViewOf: () => this.folderViewValue,
      uiOf: () => this.ui,
      uiContainerOf: () => this.uiContainer,
      apply: cmd => this.applyCommand(cmd),
      enforceOrder: () => this.enforceOrder(),
      saveOrder: () => this.saveOrder(),
      beginOperation: () => this.beginOperation(),
      emitLayerChange: (id, kind, operation) =>
        this.emitLayerChange(id, kind, operation),
      isRetired: (id, item) => this.isRetired(id, item),
      canReorderBetween: (from, to) => this.canReorderBetween(from, to),
      warn: (message, ...args) => this.log.warn(message, ...args),
    });
    this.styleQuery = createStyleQuery({
      uiOf: () => this.ui,
      registryOf: () => this.layerRegistry,
      labelOf: () => this.label,
      warn: (message, ...args) => this.log.warn(message, ...args),
    });
    this.labelWrite = createLabelWritePart({
      uiOf: () => this.ui,
      registryOf: () => this.layerRegistry,
      labelOf: () => this.label,
      warn: (message, ...args) => this.log.warn(message, ...args),
    });
    this.visibility = createVisibilityPart({
      uiOf: () => this.ui,
      registryOf: () => this.layerRegistry,
      mapOf: () => this.map,
      resolveLayer: info => this.resolveLayer(info),
      ensureFilterFeatures: id => this.ensureFilterFeatures(id),
      filterStoreOf: () => this.filterStore,
      warn: (message, ...args) => this.log.warn(message, ...args),
    });
    this.attribution = createAttributionPart({
      surfaceIndexOf: () => this.surfaceIndex,
      childOwnerOf: layer => this.panes.childOwnerOf(layer),
      attributedOwnerOf: () => this.attributedOwner,
      capabilitySnapshotOf: () => this.capabilitySnapshot,
      setCapabilitySnapshot: next => {
        this.capabilitySnapshot = next;
      },
      beginOperation: () => this.beginOperation(),
      announceViewChange: (hints, operation, origin) =>
        this.announceViewChange(hints, operation, origin),
    });
    this.configRef = env.config;
    this.events = ensureEvents(this.map);
    this.queryWalk = createQueryWalk({
      resolveLayer: idOrInfo => this.domain.findLayer(idOrInfo),
    });
    this.counts = createCounts({
      eventsOf: () => this.events,
      registryOf: () => this.layerRegistry,
      surfaceOf: id => this.surfaceIndex.get(id),
      layerOf: info => this.queryWalk.findLayer(info),
      error: (message, ...args) => this.log.error(message, ...args),
      isDestroyedOf: () => this.isDestroyed,
      scheduleEnforce: () => this.debouncedEnforce(),
    });
    this.filterStore = ensureFilterStore(this.map, this.filterAdapter);
    this.filterFrame = createFrameBatch(
      (id, filter) => this.setLayerFilter(id, filter),
      filterFrame,
    );
    this.persistence = new LayerPersistence();
    this.controlState = new ControlStatePersistence();
    this.persistenceOrderDoc = createPersistenceOrderDoc({
      mapOf: () => this.map,
      docOf: () => this.orderDoc,
      setDoc: doc => this.setOrderDoc(doc),
      declarationsOf: () => this.declarations,
    });
    this.persistenceFilterDoc = createPersistenceFilterDoc({
      persistence: this.persistence,
    });
    this.persistenceSavedOrder = createPersistenceSavedOrder({
      docOf: () => this.orderDoc,
      apply: cmd => this.applyCommand(cmd),
      uiOf: () => this.ui,
      filterHostOf: () => this.filterHost,
      registryOf: () => this.layerRegistry,
    });
    this.panelHost = createPanelHost({
      mapOf: () => this.map,
      uiOf: () => this.ui,
      uiContainerOf: () => this.uiContainer,
      clearUi: () => {
        this.ui = null;
      },
      clearUiContainer: () => {
        this.uiContainer = null;
      },
      markDestroyed: () => {
        this.isDestroyed = true;
      },
      isDestroyedOf: () => this.isDestroyed,
      isEnforcingOf: () => this.isEnforcing,
      debouncedEnforceOf: () => this.debouncedEnforce,
      leafClassCacheOf: () => this.leafClassCache,
      registryOf: () => this.layerRegistry,
      panesOf: () => this.panes,
      countsOf: () => this.counts,
      labelOf: () => this.label,
      filterFrameOf: () => this.filterFrame,
      persistenceOf: () => this.persistence,
      controlStateOf: () => this.controlState,
      eventsOf: () => this.events,
      logOf: () => this.log,
      layerApiOf: () => (this.layerApi ??= narrowLayerApi(this)),
      onIconReplayOf: () => this.onIconReplay,
      markOwningSurfaceDirty: (layer, opts) => this.markOwningSurfaceDirty(layer, opts),
      hasUnresolvedLayers: () => this.hasUnresolvedLayers(),
      beginOperation: () => this.beginOperation(),
      emitLayerChange: (id, kind, operation) =>
        this.emitLayerChange(id, kind, operation),
      replayStoredState: id => this.replayStoredState(id),
      installGetLayerPanes: () => {
        this.layerPanesOf = layer => this.domain.resolveLayerPanes(layer);
      },
      loadSavedOrder: () => this.loadSavedOrder(),
      applyCommand: cmd => this.applyCommand(cmd),
      orderDocOf: () => this.orderDoc,
      enforceOrder: () => this.enforceOrder(),
      clearRegistry: () => this.layerRegistry.clear(),
      resetPendingRegistrations: () => {
        this.pendingRegistrations = [];
      },
      clearSurfaceIndex: () => this.surfaceIndex.clear(),
      clearCapabilitySnapshot: () => this.capabilitySnapshot.clear(),
    });
    this.onLayerAdd = this.panelHost.onLayerAdd;
    this.onLayerRemove = this.panelHost.onLayerRemove;
    // Delegates to `init` so storage recovery, factory assembly, application
    // tail, and LayerAPI mounting live in a separate phase (mirrors
    // MeasureManager). Constructor return completes with init done; external
    // callers never see an intermediate state.
    registerIconReplay(this.onIconReplay);
    this.init(data);
  }

  /** Second phase: storage recovery, registry/factory/domain assembly,
   *  application tail (loadSavedOrder / normalizeGroups / enforceOrder /
   *  BEFORE_EXPORT listener), and LayerAPI mounting. Called synchronously
   *  from the constructor so the external API is never observed in an
   *  intermediate state — the phase split is semantic (deps wiring vs state
   *  assembly), not temporal.
   *
   *  @param data - Initial layer seed. The registry is built from this list
   *   (minus removed ids) here rather than being captured on the constructor
   *   as a field, so the init phase reads it directly. */
  init(data: LayerInfo[]) {
    this.declarations = data.map(l => ({ id: l.id, role: l.role, folder: l.folder }));
    // The single order source is read FIRST (before the registry build) so a
    // user-deleted layer (doc node tombstone:true) is excluded from the registry
    // at construction — the old `saved.removed` set is superseded by the doc.
    this.persistenceOrderDoc.restoreOrderDoc();
    // A deleted id must leave the panel *and* the map: folium emits `addTo(map)`
    // for every layer at page load, so gating the registry alone would drop the
    // row while the map kept painting it across a reload. One pass does both.
    this.layerRegistry = new LayerInfoRegistry(
      data.filter(layerInfo => {
        if (!this.orderDoc.nodes[layerKeyOf(layerInfo.id)]?.tombstone) return true;
        // Late-binding fallback (folium script-stream order) — same single
        // point as `findLayer` / ExportControl's `resolveLayer`.
        const layer = this.resolveLayer(layerInfo);
        if (layer && this.map.hasLayer(layer)) this.map.removeLayer(layer);
        return false;
      }),
      this.map,
    );

    this.filterHost = createFilterHost({
      layerRegistry: this.layerRegistry,
      filterStore: this.filterStore,
      events: this.events,
      getUI: () => this.ui ?? undefined,
      getLayer: id => this.layerRegistry.get(id)?.layer ?? undefined,
      getFeatures: id => this.ensureFilterFeatures(id),
      cache: this.filterCache,
      hiddenIndex: this.hiddenIndex,
      leafClassCache: this.leafClassCache,
      probeCache: this.filterProbe,
      frame: this.filterFrame,
      filterClass: CONST.CLASSES.FILTER_HIDDEN,
      probeK: PROBE_K,
      enumOptionLimit: ENUM_OPTION_LIMIT,
    });

    // The derived folder layout is projected from the order doc on boot and
    // re-derived on every applyCommand (see applyCommand); no seed or per-map manager
    // is needed. The default doc already materialises every declared folder.
    this.pendingRegistrations = [];
    this.uiContainer = null;

    // Bind method context: every layer-scoped method a component or the
    // factory may call detached. Collapse the repeated .bind(this) lines
    // into one loop (same effect); layerPanesOf = resolveLayerPanes.bind
    // below is a renamed binding, not part of this list.
    const boundMethods = [
      "registerLayer",
      "unregisterLayer",
      "bringLayerToFront",
      "touchLayer",
      "setVisible",
      "getLayerType",
      "getLayersByType",
      "findLayer",
      "forEachLeaf",
      "extractPoints",
    ] as const;
    for (const name of boundMethods) {
      const method = this[name];
      Object.assign(this, { [name]: method.bind(this) });
    }
    this.isEnforcing = false;
    this.isDestroyed = false;

    this.panes = new PaneManager(this.map);
    this.surfaceIndex = new SurfaceIndex();
    this.intentStore = new LayerIntentStore();

    // Hidden-state index is instance-owned; the compatibility Set view is
    // derived, never a second mutable truth.

    // Seed each layer's author-declared filter as its initial committed filter.
    // The per-layer `foliplus={"filter": ...}` declaration is normalised in
    // Python into CONF data[].filter (carried on the layer record); a layer
    // with no declared filter keeps no committed filter. A re-init / persisted
    // committed filter is never overwritten — the declared default is only the
    // starting state, user intent wins. `setLayerFilter` is the single
    // write-through (committed slot + hidden class + event); at this point the
    // filter cache has no feature snapshot, so the class pass is a no-op until
    // the feature-build slice lands.
    for (const layerInfo of this.layerRegistry.items) {
      const declared = readDeclaredFilter(layerInfo);
      if (
        declared !== undefined &&
        !this.filterStore.isOwned(layerInfo.id, FILTER_SOURCE.GENERIC) &&
        this.filterStore.getFilter(layerInfo.id, FILTER_SOURCE.GENERIC) === undefined
      ) {
        // The Python declaration is a construction-time constant, not a user
        // write: capture it on the store's declaration channel (in-memory,
        // never persisted, never marks the slot owned) so a reload keeps the
        // user's own committed value when they took the slot. The committed
        // mirror on the registry row is deliberately not seeded here:
        // filterHost.commit is its single write funnel, and a read with no
        // intent already falls back to this declaration.
        this.filterHost.ensureHost(layerInfo.id);
        this.filterStore.setDeclaration(layerInfo.id, FILTER_SOURCE.GENERIC, declared);
        this.filterHost.applyClass(layerInfo.id, declared);
        publish(
          this.events,
          EVENTS.LAYER_FILTER_CHANGE,
          { id: layerInfo.id },
          { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.INIT },
        );
      }
    }

    // The constructor seed registers through LayerInfoRegistry directly (not
    // registerLayer), so the generic filter capability must be injected here
    // too — otherwise constructor-registered ordinary layers show no Filter
    // entry in the ⋮ menu while runtime-registered ones do. One gate serves
    // both paths.
    for (const layerInfo of this.layerRegistry.items) {
      this.injectGenericFilterCapability(layerInfo, layerInfo.id);
    }

    this.factory = new LayerFactory({
      map: this.map,
      panes: this.panes,
      registerLayer: this.registerLayer,
      unregisterLayer: this.unregisterLayer,
      bringLayerToFront: this.bringLayerToFront,
      registry: () => this.layerRegistry,
      invalidateType: id => this.invalidateType(id),
      // A canvas or color surface mounts its pane inside register() and needs
      // its slot's z at birth — no provisional bottom step the ordering pass
      // rewrites later. Index and size are stable by the time registerLayer
      // has inserted, so the lookup is exact.
      slotOf: id => {
        const layerInfo = this.layerRegistry.get(id);
        return layerInfo ? this.domain.slotOf(layerInfo) : null;
      },
      // Runtime content changes (createLayers add/remove/clear) refresh the
      // count column live. No-op until a UI row subscribes.
      onDataChange: id => this.refreshCount(id),
    });

    this.ui = null;

    this.debouncedEnforce = debounce(() => {
      if (this.isDestroyed || !this.map?.getContainer()) return;
      this.enforceOrder();
    }, CONST.ENFORCE_ORDER_DEBOUNCE_MS);

    // The derived-state barrier: every registry mutation that changes row
    // structure (register / unregister / delete) calls invalidateDerived()
    // synchronously, so the role-count notification is delivered through the
    // settled operation before the announce (the pinned emitSettled contract).
    // Attach and reorder deliberately do NOT go through here (attach is a
    // one-time full scan, reorder only moves rows without changing any count).

    this.panelHost.bindMapEvents();

    // The label manager plans each layer's labels on that layer's own
    // label pane — which is a declared `role: "label"` PaneSpec of the
    // layer's surface (see `withLabelSpec`), created and z-priced with
    // the rest of the face. The manager only mounts canvases into it; there
    // is no pane hook and no stored-intent replay to wire — the pane exists
    // before any intent can, so the executor's registration-pass write
    // already landed on it.
    this.label = new LabelManager({
      map: this.map,
      layerFind: this.findLayer,
      config: this.configRef,
    });
    this.label.setHiddenCheck((id, leaf) => this.hiddenFilterQuery.hasBit(id, leaf));
    this.domain = new LayerOrchestration({
      map: this.map,
      layerRegistry: this.layerRegistry,
      panes: this.panes,
      factory: this.factory,
      persistence: this.persistence,
      label: this.label,
      surfaceIndex: this.surfaceIndex,
      getIntentStore: () => this.intentStore,
    });
    this.presenceRegister = createPresenceRegister({
      factory: this.factory,
      log: this.log,
      T: this.T,
      domain: this.domain,
      registryOf: () => this.layerRegistry,
      uiOf: () => this.ui,
      mapOf: () => this.map,
      uiContainerOf: () => this.uiContainer,
      pendingRegistrationsOf: () => this.pendingRegistrations,
      filterCache: this.filterCache,
      injectGenericFilterCapability: (target, id) =>
        this.injectGenericFilterCapability(target, id),
      debouncedEnforce: this.debouncedEnforce,
      beginOperation: () => this.beginOperation(),
      markRetirementReplacement: id => this.markRetirementReplacement(id),
      announceViewChange: (hints, operation, origin) =>
        this.announceViewChange(hints, operation, origin),
      stopOnFailure: operation => this.stopOnFailure(operation),
      replayStoredState: id => this.replayStoredState(id),
      invalidateDerived: () => this.invalidateDerived(),
      emitLayerChange: (id, kind, operation) =>
        this.emitLayerChange(id, kind, operation),
      apply: command => this.applyCommand(command),
      isRetired: (id, entry) => this.isRetired(id, entry),
    });
    this.presenceRetire = createPresenceRetire({
      log: this.log,
      domain: this.domain,
      registryOf: () => this.layerRegistry,
      uiOf: () => this.ui,
      mapOf: () => this.map,
      uiContainerOf: () => this.uiContainer,
      folderViewOf: () => this.folderViewValue,
      orderDocOf: () => this.orderDoc,
      retirementReplacementsOf: () => this.retirementReplacements,
      retirementReplacementsSet: next => (this.retirementReplacements = next),
      hiddenIndex: this.hiddenIndex,
      leafClassCache: this.leafClassCache,
      filterProbe: this.filterProbe,
      filterCache: this.filterCache,
      filterStore: this.filterStore,
      counts: this.counts,
      persistence: this.persistence,
      label: this.label,
      apply: command => this.applyCommand(command),
      beginOperation: () => this.beginOperation(),
      announceViewChange: (hints, operation, origin) =>
        this.announceViewChange(hints, operation, origin),
      emitLayerChange: (id, kind, operation) =>
        this.emitLayerChange(id, kind, operation),
      invalidateDerived: () => this.invalidateDerived(),
      dropOrderSlot: id => this.dropOrderSlot(id),
      clearAllLayers: layer => this.clearAllLayers(layer),
    });
    this.panelHost.runApplicationTail();
  }

  /** Mark every live surface whose tree owns `layer`; the attribution part owns
   *  the signals and the fallback order. */
  private markOwningSurfaceDirty(
    layer: L.Layer,
    opts: { includeSelf?: boolean } = {},
  ): boolean {
    return this.attribution.markOwningSurfaceDirty(layer, opts);
  }

  /** The id → surface direction as a read-only view — the controller's legacy
   *  `surfaces` field, kept for the tests and the capability reads that walk
   *  it. Every write goes through `surfaceIndex` (register / delete / clear),
   *  so the layer-stamp reverse edge is updated in the same step; mutating
   *  this view directly would desynchronise the pair. */
  get surfaces(): ReadonlyMap<string, LayerSurface> {
    return this.surfaceIndex.byId;
  }

  /** Ordered layers (read-only view; always reflects the registry). */
  get layers(): readonly LayerInfo[] {
    return this.layerRegistry.layers;
  }
  /** Registered ids in registry order, frozen (transient layers included: a
   *  layer on the map stays out of the View by design but is still an id).
   *  The registry owns the one cached projection per revision. */
  get layerIds(): readonly string[] {
    return this.layerRegistry.layerIds;
  }
  /** The folder layout read view (read-only; derived from the order doc). */
  get folderView(): FolderView {
    return this.folderViewValue;
  }
  /** The one write port for the order document: the persistence parts never
   *  hold the doc itself, they read it through docOf and replace it here.
   *  Only the boot storage seed may call this, before the panel exists; it is
   *  not a general doc-write path and must not be reused as one. */
  private setOrderDoc(doc: OrderDoc): void {
    this.orderDoc = doc;
  }

  /** The single resolve: rows/entries/z from one resolveView call (design note: rows, entries and z come from one single resolveView call
   *  single-source). The UI + the registry read from it; the layout mirror is
   *  only for the legacy folder-metadata reads. */
  /** The panel's view of the order: the LAST derived projection (rows/entries/z).
   *  Never recomputed here — applyCommand owns the projection, so a reader cannot
   *  see a stale row next to a fresh z. */
  orderView(): OrderView {
    return this.lastView;
  }

  /** Dispatch one command and return its outcome; applyOrder, the intent
   *  stamp, the rejection and the single order-doc write live in
   *  command/dispatch.ts. Public only as query/api.ts's forwardDispatch target:
   *  the one write funnel stays here, so callers cannot bypass validation or
   *  add a second apply path. */
  applyCommand(cmd: Command): CommandOutcome {
    if (this.applyInFlight) {
      // A dispatch from inside an apply's own effects (an event handler or a
      // persistence adapter write) cannot nest: queue it and report that no
      // synchronous outcome exists. The drain below still runs it exactly
      // once, so a caller must not retry on this rejection.
      this.applyQueue.push(() => this.applyCommand(cmd));
      return { ok: false, reason: LAYER_REASON.commandRejection.REENTRANT };
    }
    this.applyInFlight = true;
    try {
      const apply = (next: Command): CommandOutcome => {
        return dispatchCommand(next, {
          current: this.orderDoc,
          layers: this.layerRegistry.layers,
          assign: doc => {
            this.orderDoc = doc;
          },
          commit: view => {
            this.lastView = view;
            this.folderViewValue = view.folderView;
            // The doc apply is the single order/layout write funnel: any successful
            // apply changes the entries the role aggregates fold over, so bump once
            // here instead of asking every caller to remember it.
            this.ui?.bumpPanelVersion();
          },
          normalizeGroups: z => this.layerRegistry.normalizeGroups(z),
          persist: () => this.persistenceOrderDoc.persistOrderDoc(),
          nextViewVersion: () => ++this.viewVersion,
          hasViewChangedListeners: () =>
            this.events.hasListeners(EVENTS.LAYER_VIEW_CHANGED),
          rebuild: version => this.rebuildPublicView(version),
          publish: (version, hints) => {
            void version;
            this.publishViewChange(this.pendingViewHints ?? hints);
          },
          repair: ({
            effect,
            error,
            view,
          }: {
            effect: string;
            error: unknown;
            view: OrderView;
          }) => {
            try {
              this.lastView = view;
              this.folderViewValue = this.lastView.folderView;
              this.ui?.bumpPanelVersion();
              this.log.warn(
                `order effect "${effect}" failed; the panel was re-derived`,
                error,
              );
            } catch (repairError) {
              this.log.warn(
                `order effect "${effect}" failed and the repair failed`,
                repairError,
              );
            }
          },
        });
      };
      return forwardDispatch(cmd, { applyCommand: apply });
    } finally {
      this.applyInFlight = false;
      this.drainApplyQueue();
    }
  }

  /** Run every queued apply in FIFO order, each as its own apply (own version
   *  and operation). One queued command failing must not drop the rest. */
  private drainApplyQueue(): void {
    while (this.applyQueue.length > 0) {
      const next = this.applyQueue.shift()!;
      try {
        next();
      } catch (err) {
        this.log.warn("queued apply failed:", err);
      }
    }
  }

  private markRetirementReplacement(id: string): void {
    this.retirementReplacements?.add(id);
  }

  /** The single LAYER_VIEW_CHANGED publication seam. Doc writes arrive here
   *  with a version already allocated by runEffects; the version is never
   *  published twice. Hints stay advisory — subscribers read LayerAPI.view()
   *  and the registry for authoritative state. */
  private publishViewChange(
    hints: readonly ViewChangeHint[],
    operation?: SettledOperation,
    origin?: EventOrigin,
  ): void {
    if (this.lastPublishedViewVersion === this.viewVersion) return;
    this.lastPublishedViewVersion = this.viewVersion;
    if (!this.events.hasListeners(EVENTS.LAYER_VIEW_CHANGED)) return;
    const payload = { version: this.viewVersion, changes: hints };
    const target = operation ?? this.pendingViewOperation ?? undefined;
    const source = origin ??
      this.pendingViewOrigin ?? {
        kind: ORIGIN_KIND.PROGRAMMATIC,
        via: PROGRAMMATIC_VIA.SELF,
      };
    if (target) target.emit(EVENTS.LAYER_VIEW_CHANGED, payload, source);
    else publish(this.events, EVENTS.LAYER_VIEW_CHANGED, payload, source);
  }

  /** Announce a projection with no doc write behind it (row insert/refresh,
   *  capability recovery, delete/basemap hints). A forced ABSENT command runs
   *  the normal apply funnel with an unchanged doc: runEffects allocates the
   *  one view version, rebuilds the public projection and publishes through
   *  the single view channel. No second bump site exists. */
  private announceViewChange(
    hints: readonly ViewChangeHint[],
    operation: SettledOperation,
    origin: EventOrigin,
  ): void {
    const priorHints = this.pendingViewHints;
    const priorOperation = this.pendingViewOperation;
    const priorOrigin = this.pendingViewOrigin;
    this.pendingViewHints = hints;
    this.pendingViewOperation = operation;
    this.pendingViewOrigin = origin;
    try {
      this.applyCommand({
        type: COMMAND_TYPES.ABSENT,
        opts: { persist: false, force: true },
      });
    } finally {
      this.pendingViewHints = priorHints;
      this.pendingViewOperation = priorOperation;
      this.pendingViewOrigin = priorOrigin;
    }
  }

  /** Build the one public projection from the facade result already stored in
   *  `lastView`. No resolve call, no DOM, no second row order: `order` is the
   *  facade's own index and `path` walks the doc parent chain through names
   *  taken from that same result. */
  private rebuildPublicView(version: number): void {
    const roles: readonly LayerRole[] = ROLE_ORDER;
    const nameByKey = new Map<string, string>();
    for (const role of roles) {
      for (const row of this.lastView.rows[role]) {
        const id = layerIdOf(row.key) ?? undefined;
        const info = id === undefined ? undefined : this.layerRegistry.get(id);
        nameByKey.set(row.key, info?.name ?? row.name ?? "");
      }
    }
    const rows: LayerViewRow[] = [];
    const byId = new Map<string, LayerViewRow>();
    let order = 0;
    for (const role of roles) {
      for (const row of this.lastView.rows[role]) {
        const id = layerIdOf(row.key) ?? undefined;
        const info = id === undefined ? undefined : this.layerRegistry.get(id);
        const parentKey = this.orderDoc.nodes[row.key]?.parent ?? null;
        const path: string[] = [];
        const seen = new Set<string>([row.key]);
        let cursor = parentKey;
        while (cursor !== null && !seen.has(cursor)) {
          seen.add(cursor);
          const name = nameByKey.get(cursor);
          if (name !== undefined) path.unshift(name);
          cursor = this.orderDoc.nodes[cursor]?.parent ?? null;
        }
        // Freeze the row object itself, not only its path array: the cached
        // projection and the getLayer lookup share it, so an external cast
        // must not be able to replace a field in place.
        const projected: LayerViewRow = Object.freeze({
          key: row.key,
          ...(id === undefined ? {} : { id }),
          kind: row.kind,
          name: nameByKey.get(row.key) ?? "",
          role,
          parentKey,
          // The declared type is readonly, so enforce it at runtime: the row
          // (and the lookup that shares it) must not hand out a mutable array.
          path: Object.freeze(path),
          order: order++,
          ...(info === undefined ? {} : { authorName: info.authorName }),
        });
        rows.push(projected);
        if (id !== undefined) byId.set(id, projected);
      }
    }
    this.layerRowById = byId;
    this.publicView = Object.freeze({ rows: Object.freeze(rows), version });
  }

  /** The public read-only view snapshot. Same object until the next applyCommand. */
  view(): LayerView {
    return this.publicView;
  }

  /** Narrow lookup by id; null when the id is not registered. */
  getLayer(id: string): LayerViewLayer | null {
    const info = this.layerRegistry.get(id);
    if (!info) return null;
    const row = this.layerRowById.get(id);
    return Object.freeze({
      id: info.id,
      kind: info.kind,
      name: info.name,
      role: info.role,
      [AUTHOR_NAME_KEY]: info.authorName,
      parentKey: row?.parentKey ?? null,
      path: row?.path ?? [],
      label: this.label.resolveConfig(id),
    });
  }

  /** The single public visibility write: omitted `visible` toggles the stored intent. */
  dispatch(command: LayerCommand): LayerDispatchResult {
    if (command.kind === "uiIntent") {
      if (!this.layerRegistry.get(command.id)) return reject(DISPATCH.UNKNOWN_ID);
      if (command.intent !== UI_INTENT.REVEAL) return reject(DISPATCH.UNSUPPORTED);
      return this.reveal(command.id) ? { ok: true } : reject(DISPATCH.NOT_ATTACHED);
    }
    // Runtime value may still be outside the union (a JS caller, a stale
    // bundle): the visibility arm is the only remaining accepted kind.
    if (command.kind !== "visibility") return reject(DISPATCH.UNSUPPORTED);
    if (!this.layerRegistry.get(command.id)) return reject(DISPATCH.UNKNOWN_ID);
    if (command.uiIntent === UI_INTENT.REVEAL) {
      const revealed = this.ui ? revealLayer(this.ui, command.id) : false;
      // A reveal repeats the stored visibility, so its visibility half is a
      // provable no-op: answer with the UI outcome instead of a write.
      if (command.visible === this.intentVisible(command.id)) {
        return revealed ? { ok: true } : reject(DISPATCH.NOT_ATTACHED);
      }
    }
    const visible = command.visible ?? !this.intentVisible(command.id);
    return this.visibility.setVisibleCore(command.id, visible)
      ? { ok: true }
      : reject(DISPATCH.NOT_ATTACHED);
  }

  /** The public UI-only reveal: keep the stored visibility exactly as it is. */
  reveal(id: string): boolean {
    return this.dispatch(
      visibilityCommand({
        id,
        visible: this.intentVisible(id),
        uiIntent: UI_INTENT.REVEAL,
      }),
    ).ok;
  }

  /** The display name of the folder a layer currently belongs to (from the
   *  layout's member assignment), or null when the layer is at role root. */
  folderNameOf(layerId: string): string | null {
    const layerInfo = this.layerRegistry.get(layerId);
    if (!layerInfo) return null;
    const folder = folderOf(this.folderViewValue, layerInfo);
    if (!folder) return null;
    const key = normalizeFolderName(folder);
    return this.folderViewValue.folders.find(f => f.key === key)?.name ?? folder;
  }

  /** The stable key of the folder a layer belongs to, or null at root. Every
   *  move takes a key, never a display name: after a rename the two diverge and
   *  a name-keyed move would materialise a second folder under the new name. */
  folderKeyOf(layerId: string): string | null {
    const layerInfo = this.layerRegistry.get(layerId);
    if (!layerInfo) return null;
    const folder = folderOf(this.folderViewValue, layerInfo);
    return folder ? normalizeFolderName(folder) : null;
  }

  // LayerAPI contract: createLayers / createCanvas delegate to the factory.
  createLayers(opts: CreateLayersOpts): CreateLayersAPI {
    return this.presenceRegister.createLayers(opts);
  }

  createCanvas(opts: CreateCanvasOpts): CreateCanvasAPI {
    return this.presenceRegister.createCanvas(opts);
  }

  createColor(opts: CreateColorOpts): CreateColorAPI {
    return this.presenceRegister.createColor(opts);
  }

  /** True while any registered layer that *declares a Leaflet carrier* is
   *  still unresolved (`layer === null`).
   *
   *  Explicit no-carrier entries — `kind` canvas / solid / custom — are not
   *  "unresolved": they never had a layer to find. Narrowing this predicate
   *  stops those rows from keeping the folium-script-phase enforceOrder loop
   *  alive forever.
   *
   *  During the initial folium script phase any layeradd may make a registered
   *  layer resolvable, so unrelated adds must keep triggering enforceOrder. */
  private hasUnresolvedLayers(): boolean {
    return this.domain.hasUnresolvedLayers();
  }

  // Order-domain forward: re-apply the persisted order document so the
  // registry follows the persisted ranks.
  loadSavedOrder() {
    this.persistenceSavedOrder.loadSavedOrder();
  }

  saveOrder() {
    this.persistenceSavedOrder.saveOrder();
  }

  replaySavedOrder() {
    this.persistenceSavedOrder.replaySavedOrder();
  }

  /** The single replay entry for every stored dimension of one layer.
   *  Both registration paths — construction-seeded (A) and layeradd /
   *  registerLayer (B) — route through here, so a new dimension has exactly
   *  one replay site and neither path can drift (replay convergence). Fixed order:
   *  projection (visible/opacity/zoomRange) → name → order → style dims →
   *  filter, because filter's hidden class depends on the DOM the style pass
   *  paints and order depends on the registry entry existing. Idempotent:
   *  the attach sequence and a repeat layeradd may run this more than once.
   *  The projection batch is returned (not published) so the caller can
   *  settle its own rows/counts before announcing — same contract as
   *  applyIntentState. */
  replayStoredState(id: string): ProjectionBatch {
    return this.persistenceSavedOrder.replayStoredState(id);
  }

  /** Replay every registered layer's stored state — the A-path (attach) sweep.
   *  Construction-seeded layers never pass through registerLayer or layeradd,
   *  so the initial registry is routed through this once. Keeps the full-sweep
   *  semantics of applyIntentState() (projection-all, name over the intent store,
   *  full order replay, declared fill/border replay) and adds the per-layer
   *  filter replay that would otherwise only reach seed layers via a separate
   *  pass. Returns the combined projection batch for the caller's notify. */
  replayStoredStateAll(): ProjectionBatch {
    return this.persistenceSavedOrder.replayStoredStateAll();
  }

  // ==================== Public API Methods ====================

  /** Get the geometry type of a registered layer.
   *  @param {string} id - Layer ID set when calling registerLayer().
   *  @returns {string|null} "point" | "line" | "polygon" | "base" | null
   *
   *  Snapshot contract: `layerInfo.type` is a snapshot of the surface's
   *  probe result and the counts domain part is its single writer. The controller never
   *  calls `getGeometryType` directly — that probe lives on the surface. */
  getLayerType(id: string): string | null {
    return this.counts.getLayerType(id);
  }

  /** Drop a registered layer's cached geometry type. Both the surface's
   *  internal cache and the controller's snapshot are cleared; the next
   *  `getLayerType` re-probes through the surface. Unknown ids are no-ops. */
  invalidateType(id: string): void {
    this.counts.invalidateType(id);
  }

  /**
   * Get all registered layers of a given geometry type.
   */
  getLayersByType(
    type: string,
  ): Array<{ id: string; name: string; layer: L.Layer | null }> {
    return this.counts.getLayersByType(type);
  }

  /** Return the number of geometric features in a registered layer.
   *  Third-party provider wins (Canvas layers need this). Fallback uses walkLeaf.
   *  `null` when the id is not registered; `undefined` when the layer exists
   *  but cannot be meaningfully counted (Canvas without provider, base tile
   *  layers, or unknown non-container layers).
   *  @param {string} id - Layer id.
   *  @returns {number|null|undefined} Feature count, `null` = id not found,
   *   `undefined` = id exists but has no countable features. */
  getFeatureCount(id: string): number | null {
    // One no-value state on the public face: the registry's "no countable
    // provider" answers null like an unknown id, and getLayer tells them apart.
    return this.counts.getFeatureCount(id) ?? null;
  }

  /** Content half of the data-change boundary: invalidate the derived filter
   *  snapshot and replay the committed filter classes. Count is a separate
   *  fact and never flows back here. */
  contentChanged(id: string): void {
    this.filterHost.contentChanged(id);
  }

  /** Count half: bump the layer's content revision and publish the terminal
   *  `LAYER_ITEM_CONTENT_CHANGE`. Never re-enters the content funnel. */
  countChanged(id: string): void {
    this.counts.dataChanged(id);
  }

  /** The one composite content-change boundary, in this fixed order:
   *  1. `contentChanged` - the content fact (filter snapshot + replay);
   *  2. `countChanged` - the count fact, derived from (1).
   *  The direction is one-way: a count change never re-enters the content
   *  funnel (no COUNT_CHANGE -> contentChanged edge). Style changes never call
   *  this. LayerAPI.dataChanged stays the public composite; there is no second
   *  public write point for either half. */
  dataChanged(id: string): void {
    this.contentChanged(id);
    this.countChanged(id);
  }

  /** Notify subscribers that a layer's feature count may have changed.
   *  Public API for third-party providers (e.g. Canvas layers whose data
   *  updates independently of LayerController) to trigger an incremental
   *  panel refresh without a full re-render.  Publishes
   *  EVENTS.LAYER_ITEM_CONTENT_CHANGE; LayerControl subscribes to it and
   *  refreshes the single affected row via onLayerItemCountChange.
   *  Base layers are suppressed (their counts are null anyway). Unknown ids
   *  are emitted defensively so the bus contract stays uniform; the
   *  subscriber simply finds no row to update and becomes a no-op.
   *
   *  Emit-only: geometry-type invalidation is the content-change path's job
   *  (LayerFactory invalidates on add/remove/clear). A caller that mutates
   *  geometry without going through the factory must invalidateType itself
   *  before emitting; the factory path stays single-invalidation.
   *  @param {string} id - Layer id. */
  refreshCount(id: string) {
    this.counts.refreshCount(id);
  }

  /** Re-derive every DOM-structure dimension of the panel from the registry.
   *
   *  The derived state (role tri-state / role count, folder row counts, tree
   *  connectors) is written once at attach or at render time and then left
   *  alone, while the registry can mutate at runtime (a late registration, a
   *  delete). This is the single invalidation point that re-reads the
   *  registry for every such dimension. It is deliberately full-panel (the
   *  cost is the same order as the derive phase of rebuildList, and it skips
   *  the DOM rebuild) — a per-role or per-row optimization is a later step.
   *
   *  The order matters: counts and connectors read the same folder layout,
   *  and the caller's membership view announcement follows this barrier, so
   *  a subscriber that re-reads the panel always sees current numbers.
   */
  invalidateDerived(): void {
    if (this.isDestroyed || !this.map?.getContainer()) return;
    const ui = this.ui;
    if (!ui) return;
    // 1. Role headers: tri-state checkbox + count column + folder rows.
    ui.syncToggleAll(ROLE.OVERLAY);
    ui.syncToggleAll(ROLE.BASE);
    // 2. Every layer row's count column (a layer count may have shifted).
    ui.repaintRowContent();
    // 3. The tree connectors: a member may have become / stopped being the
    //    last of its branch.
    ui.refreshTreeConnectors();
    // 4. The role summary is already consistent here. Callers announce the
    //    membership change on the one view channel; no per-role event twins it.
  }

  findLayer(idOrInfo: string | LayerInfo): L.Layer | null {
    return this.queryWalk.findLayer(idOrInfo);
  }

  forEachLeaf(id: string, fn: (layer: L.Layer) => void) {
    this.queryWalk.forEachLeaf(id, fn);
  }

  /**
   * Read-only traversal of a registered layer's point markers — the lazy twin
   * of {@link extractPoints}: same filter (label-aware leaves skipped, markers
   * and circle markers carrying a feature only, de-duplicated by Leaflet
   * stamp), but no per-point `{lat, lng, marker}` allocation and no
   * `getLatLng` call. Callers that only need the marker (field scans, snapshot
   * probes) use this; `extractPoints` stays for callers that need coordinates.
   * @param {string} id - Layer ID.
   * @param {(marker: L.Marker | L.CircleMarker) => void} fn - Per-marker callback.
   */
  forEachPoint(id: string, fn: (marker: L.Marker | L.CircleMarker) => void): void {
    this.queryWalk.forEachPoint(id, fn);
  }

  /**
   * Extract all point markers from a registered layer by id.
   * @param {string} id - Layer ID.
   */
  extractPoints(
    id: string,
  ): Array<{ lat: number; lng: number; marker: L.Marker | L.CircleMarker }> {
    return this.queryWalk.extractPoints(id);
  }

  /** Plain-data twin of {@link forEachPoint}: the callback never sees a
   *  Leaflet marker, only serializable fields. */
  forEachFeature(id: string, fn: (feature: LayerFeatureData) => void): void {
    this.queryWalk.forEachFeature(id, fn);
  }

  /** Host-visible LayerAPI read surface; the query itself lives in domain/styleQuery.
   *  @public */
  getStyle(id: string): LayerStyleSnapshot | null {
    return this.styleQuery.snapshot(id);
  }

  /** Broadcast a layer's registry / map-membership change with the id and kind
   *  stamped from the registry entry — LayerController's single emit site, so
   *  every subscriber can filter on the payload instead of re-walking the
   *  registry. Covers register / unregister / reorder / visibility toggle /
   *  late re-attachment: those are all "the map now shows a different set of
   *  layers", which is what the label manager repaints on.
   *
   *  Always routed through the caller's operation: this event has the same
   *  settled fan-out whichever lifecycle entry produced it, so a consumer
   *  cannot truncate the rest of a register/unregister/reorder by throwing. */
  private emitLayerChange(
    id: string,
    kind: LayerKind,
    operation: SettledOperation,
  ): void {
    operation.emitSuperseding(
      EVENTS.LAYER_CHANGE,
      id,
      { id, kind },
      { kind: ORIGIN_KIND.SYSTEM, via: SYSTEM_VIA.TEARDOWN },
    );
  }

  /** Start one settled fan-out for a lifecycle operation. Queue every event the
   *  operation owes, keep local mutations outside the queue, and raise the
   *  first consumer failure once the whole operation has been attempted. */
  private beginOperation(): SettledOperation {
    return new SettledOperation(this.events);
  }

  /** Stop a registration that has already recorded a consumer failure.
   *
   *  The row insert/update event is the registration's first fan-out; once a
   *  consumer has thrown there, the transaction is heading for the factory's
   *  rollback, and no later event may announce it. Without this gate the
   *  projection CHANGE (absorbed from `applyIntentState`) and the registration
   *  CHANGE still went out after the failing notify, so every consumer that
   *  re-reads the registry saw the layer appear and then vanish — the ghost
   *  announcement the rollback exists to prevent. Raising here lets the
   *  factory's catch drop the committed entry and unmount the face. */
  private stopOnFailure(operation: SettledOperation): void {
    // One boolean read on the healthy path; `throwIfFailed` only when doomed.
    if (operation.hasFailure()) operation.throwIfFailed();
  }

  /** Inject the generic filter capability for an ordinary data layer. The
   *  caller-explicit capability (Heatmap/Measure register their own
   *  filterProvider/filterSetter) always wins — registerLayer semantics is
   *  caller-explicit wins. Canvas layers (own rendering/count model) and base
   *  layers are excluded. The closures reference `this` (and the shared filter
   *  cache through `this.filterCache`), never a captured ui instance, so an
   *  injection before attach still resolves. Both the bulk seed (constructor data) and the
   *  runtime registerLayer path must reach this one gate, or the ⋮ menu
   *  (isFilterCapable) and the filter panel disagree about a row that
   *  constructor-registered layers can filter.
   *
   *  @param target - The registration target being prepared (raw opts on the
   *    registerLayer path, a LayerInfo on the bulk-seed path). Both carry the
   *    same capability fields, so one duck-typed gate serves both.
   *  @param id - Layer id, captured by the closures.
   */
  private injectGenericFilterCapability(
    target: {
      filterProvider?: (() => LayerFilterModel | null) | null;
      filterSetter?: ((filter: LayerFilter | undefined) => void) | null;
      canvas?: HTMLCanvasElement | null;
      styleApply?: StyleApply | null;
      role?: LayerRole;
    },
    id: string,
  ): void {
    if (
      !target.filterProvider &&
      !target.filterSetter &&
      !target.canvas &&
      !target.styleApply &&
      target.role !== ROLE.BASE
    ) {
      target.filterProvider = () => this.genericFilterModel(id);
      target.filterSetter = (filter: LayerFilter | undefined) =>
        this.queueLayerFilter(id, filter);
      // Eager host registration: the menu must be able to probe presence
      // without opening the panel, so the host exists before first render.
      // The registration itself is a pure map write — no leaf walk, no
      // field scan (lead constraint: eager = zero traversal).
      this.filterHost.ensureHost(id);
    }
  }
  registerLayer(opts: RegisterLayerOpts): HTMLElement | null {
    return this.presenceRegister.registerLayer(opts);
  }

  /** Whether the entry a notify was announcing for is gone: the control was
   *  destroyed, the layer was unregistered, or the id now maps to a
   *  replacement. Every entry that keeps working after its own notify asks
   *  this one question, in one place. */
  private isRetired(id: string, entry: LayerInfo): boolean {
    return this.isDestroyed || this.layerRegistry.get(id) !== entry;
  }

  /** Public reorders — see domain/orderCommand.ts. */
  bringLayerToFront(id: string): void {
    this.orderCommand.bringLayerToFront(id);
  }

  reorderLayer(id: string, targetId: string): boolean {
    return this.orderCommand.reorderLayer(id, targetId);
  }

  /** Stamp `updatedAt` to now — call after a runtime mutation that does not
   *  re-register (heatmap field change, measure add/edit/remove). */
  touchLayer(id: string): boolean {
    return this.layerRegistry.touch(id);
  }

  /**
   * Set a layer's visibility from outside the panel — the same transition the
   * checkbox performs, including the persisted hidden set, so the choice
   * survives a reload the way a user toggle does.
   *
   * Base layers behave like overlays here: folium paints them as direct map
   * children (`Layer.render` emits `addTo(map)`, with no per-base group
   * wrapper), so hiding one removes it from the map. Neither this path nor the
   * checkbox applies the "only one base at a time" rule — that is decided by
   * the map's base-layer control, not by LayerControl.
   *
   * @param {string} id - Layer ID previously passed to registerLayer().
   * @param {boolean} visible - Show the layer, or hide it.
   * @returns {boolean} true if the layer was found and its visibility was set.
   */
  setVisible(id: string, visible: boolean): boolean {
    return this.dispatch(visibilityCommand({ id, visible, uiIntent: UI_INTENT.NONE }))
      .ok;
  }

  /**
   * Programmatically set a layer's label config — the same write the panel's
   * Label rows perform: the patch is merged in the core label seam over the
   * layer's resolved value, stored as user intent, the labels are repainted
   * and the preference is persisted, so it survives a reload. This is the one
   * write entry for the label dimension; a host that wants labels on a layer
   * never has to synthesize a change event against a panel row it does not
   * own.
   *
   * Two owners are served behind this one entry. An owned label surface
   * merges the patch, stores it as intent, repaints and persists. A delegated
   * layer (Heatmap/Measure) hands the validated patch to its single
   * styleApply hook, which owns the value, the repaint and its own storage;
   * the read side still reports the component's value through getStyle.
   * An unregistered id, a detached panel, a surface whose capability slot
   * declares no label dimension, and a patch naming no known field all
   * return false.
   *
   * @param {string} id - Layer id previously passed to registerLayer().
   * @param {object} patch - Partial label config (show / field / color / size /
   *   format / collide); unknown or wrong-typed keys are dropped.
   * @returns {boolean} true if a label field was written.
   */
  setLabel(id: string, patch: Partial<LabelConfig>): boolean {
    return this.labelWrite.setLabel(id, patch);
  }

  /**
   * Programmatically set a layer's border (stroke) — the public write entry
   * for the border dimension, and the delegated counterpart of the vector
   * border row. The patch is validated by the core border seam; an owned
   * vector layer records it as intent and repaints through the border
   * dimension, while a delegated layer (HeatmapControl) hands it to the
   * component's styleApply hook so the canvas repaint and the component's own
   * persistence stay in one place.
   *
   * An unregistered id, a detached panel (owned path only), a surface whose
   * capability slot declares no stroke dimension, and a patch naming no known
   * field all return false.
   *
   * Downstream-consumer note: this is a write surface for host pages, not a read channel —
   * the read contract stays LayerAPI.getStyle(id), which merges the same
   * provider. Heatmap/Measure keep reading View/labels only.
   *
   * @param {string} id - Layer id previously passed to registerLayer().
   * @param {object} patch - Partial border (color / weight); unknown or
   *   wrong-typed keys are dropped.
   * @returns {boolean} true if a border field was written.
   */
  setBorder(id: string, patch: BorderPatch): boolean {
    const layerInfo = this.layerRegistry.get(id);
    if (!layerInfo) return false;
    const next = borderPatch({}, patch);
    if (!next.changed) return false;
    const apply = layerInfo.styleApply;
    if (typeof apply === "function") {
      apply({ border: next.value });
      return true;
    }
    if (!this.ui) {
      this.log.warn("setBorder called before the panel is attached; no-op");
      return false;
    }
    const dim = getDimension(DIM.BORDER);
    if (!dim?.write || !dim.gate(this.ui, id)) return false;
    dim.write(this.ui, id, next.value);
    return true;
  }

  /**
   * The user's stored visibility choice for a layer id: the persisted intent
   * when the user has set it, else the author's declared default.
   *
   * The panel checkbox reads this; the map reflects the projection's
   * `effectiveShown` (intent ∧ policy), which a policy may suppress below
   * what the intent allows. Callers that want "is it drawn right now" ask
   * the map directly — `map.hasLayer`, `LayerAPI.getLayersByType`, etc.
   *
   * Returns `true` for an unknown id or a pre-attach call — the author's
   * declared default stands until someone records a choice — so a caller
   * that only wants the boolean doesn't have to branch on null.
   */
  intentVisible(id: string): boolean {
    return this.visibility.intentVisible(id);
  }

  /** Single-source answer to "is this layer visible right now?": the AND of
   *  the six independent factors, each gathered from its own single source,
   *  with the first false one named as the reason. Null for an unregistered id.
   *
   *  The six factors and their single sources:
   *
   *  - declared - the effective declared default (intent when set, else the
   *    author's), from `intentVisible(id)`. The panel checkbox's fact, NOT membership.
   *  - container - the effective container face: on the map AND not carrying
   *    the HIDDEN class (the canvas-only carrier). This is the rendered truth.
   *  - zoom - inside the layer's own min/max zoom, from `paintsAtZoom`.
   *  - opacity - the resolved paint opacity is > 0, from `resolvePaintOpacity`.
   *  - filter - not hidden by the layer's current feature filter, from the
   *    shared `filterLeafSet` cache (never a second walk).
   *  - ancestor - every ancestor group in the chain is expanded (not carrying
   *    the FOLDED class), walked via the parent chain.
   *
   *  `visible` is true only when all six hold; `reason` names the first false
   *  factor in the fixed order declared > container > zoom > opacity > filter >
   *  ancestor (see core/layer/visibility.ts). A feature-level filter hides
   *  individual leaves, so a partially filtered layer is still `visible` here -
   *  the factor is "can any leaf show", not "are all leaves showing".
   *
   *  @internal - LayerControl-private; not on the public LayerAPI.
   */
  visibilityQueryOf(id: string): VisibilityQuery | null {
    return this.visibility.visibilityQueryOf(id);
  }

  /** Public projection of visibilityQueryOf: `visible` plus the first failing
   *  reason, with the six factors kept internal. Null when the id is not
   *  registered or no panel can answer - the same null convention as the other
   *  id lookups, and exactly what the lightweight stub returns for every id. */
  visibilityOf(id: string): VisibilityVerdict | null {
    return this.visibility.visibilityOf(id);
  }

  /** The merged visibility read: effective verdict plus the stored intent
   *  fact. Null follows visibilityOf's convention (unknown id or no panel). */
  getVisibility(
    id: string,
  ): (VisibilityVerdict & { readonly intentVisible: boolean }) | null {
    // Unknown id: no factor gather at all (the null is the lookup answer).
    if (!this.layerRegistry.has(id)) return null;
    // One gather: the six-factor query already reads the intent as its declared
    // factor, so a second intentVisible(id) lookup would repeat the same work.
    const query = this.visibilityQueryOf(id);
    if (!query) return null;
    return Object.freeze({
      visible: query.visible,
      reason: query.reason,
      intentVisible: query.factors.declared,
    });
  }

  /**
   * Unregister and remove a layer from the map and panel.
   *
   * Generic teardown only — it never touches persisted user state. A layer
   * unregistering itself may simply be temporarily empty: HeatmapControl
   * unregisters its canvas when the data goes empty, and nothing about that
   * says the user's stored opacity, zoom range, or hidden state is wanted
   * back at the author default. Erasing stored state is an explicit user
   * action, and it has its own entry point: {@link deleteLayer}.
   *
   * @param {string} id - The layer ID previously passed to registerLayer().
   * @returns {boolean} true if layer was found and removed, false otherwise.
   */
  unregisterLayer(id: string): boolean {
    return this.presenceRetire.unregisterLayer(id);
  }

  /**
   * Delete a layer: two semantics, dispatched by layer ownership.
   *
   * Component-owned layers (Measure, Heatmap) clear their data — no id is
   * retired, so the component can re-register after redraw. The event bus
   * carries the notification; the component owns the wipe.
   *
   * User-added layers are deleted for good: the order-doc node is marked
   * hidden (orderSuppress), so the registry refuses the id again, and the
   * per-layer stores that key by layer id — the rename, the label config,
   * the intent row — are pruned. Only a user who pointed at a row and chose
   * "delete" knows the layer is gone for good; per-dimension resets drop one
   * provenance marker instead, which is the same guarantee at the dimension
   * level. Deletion is one level deeper still — nothing about generic
   * teardown can say the id is retired.
   *
   * @param {string} id - The layer ID previously passed to registerLayer().
   * @returns {boolean} true if the layer existed, false otherwise.
   */
  /** Freeze a role's entry order when a folder is about to lose its
   *  LAST member. Called from the delete path with the
   *  PRE-removal registry snapshot, so the emptied folder's own branch is part
   *  of the materialised order. Returns true when a freeze was written to
   *  the folder layout (the caller persists it). */

  deleteLayer(id: string): boolean {
    return this.presenceRetire.deleteLayer(id);
  }
  /** Folder and row commands — see domain/orderCommand.ts. */
  createFolder(
    role: LayerRole,
    name: string,
    opts?: { persist?: boolean },
  ): FolderCreateResult {
    return this.orderCommand.createFolder(role, name, opts);
  }

  reorderFolder(
    role: LayerRole,
    key: string,
    targetKey: string,
    after: boolean,
  ): boolean {
    return this.orderCommand.reorderFolder(role, key, targetKey, after);
  }

  moveLayerToFolder(layerId: string, folderKey: string): boolean {
    return this.orderCommand.moveLayerToFolder(layerId, folderKey);
  }

  moveLayerToRootAt(layerId: string, beforeEntry: string | null): boolean {
    return this.orderCommand.moveLayerToRootAt(layerId, beforeEntry);
  }

  renameFolder(
    role: LayerRole,
    key: string,
    newName: string,
    opts?: { persist?: boolean },
  ): FolderRenameResult {
    return this.orderCommand.renameFolder(role, key, newName, opts);
  }

  deleteFolder(role: LayerRole, key: string, opts?: { persist?: boolean }): boolean {
    return this.orderCommand.deleteFolder(role, key, opts);
  }

  cleanEmptyFolders(role: LayerRole): number {
    return this.orderCommand.cleanEmptyFolders(role);
  }

  private dropOrderSlot(id: string): boolean {
    return this.orderCommand.dropOrderSlot(id);
  }

  forgetSavedOrder(id: string): boolean {
    // The tree is the single order source: dropping the persisted slot means
    // dropping the node, so a re-register has no stored rank and lands by the
    // caller's baseInsert (prepend for the default "top"). A fresh page has
    // only the default doc, not a saved slot — return false (nothing to forget).
    return this.dropOrderSlot(id);
  }

  /**
   * Drop every persisted user value for one id — the intent row (visibility,
   * opacity, zoom range) with its provenance, plus the stored order slot —
   * without retiring the layer. The id stays registerable, and the registry
   * entry and label config are left alone.
   *
   * `deleteLayer` composes the same two prunes for the layers it does retire,
   * and the component-owned branch of `deleteLayer` calls this straight, so
   * the panel Clear button and the overflow Clear Data erase the same thing:
   * a component that clears its own data must not hand the next draw the
   * tuning the user arranged for the previous one.
   *
   * Deliberately no `flushAll` and no `label.destroyLayer` — the caller
   * owns persistence timing, and the id is stable across draws, so the
   * label config and any user rename still describe the same thing.
   *
   * @param id - The layer ID whose persisted state is being dropped.
   * @returns true if persisted state was dropped, false when nothing was
   *   stored for this id (nothing to erase is not an error).
   */
  dropPersistedLayerState(id: string): boolean {
    const orderDropped = this.dropOrderSlot(id);
    const intentDropped = this.ui ? this.ui.dropPersistedLayerState(id) : false;
    if (this.ui && (orderDropped || intentDropped)) {
      // The two funnels each bump exactly when they write: applyCommand for the
      // order slot, the UI row-drop funnel for the visibility intent. No
      // caller-side extra bump — a double bump would just force an extra
      // aggregate rebuild when both paths land in one operation.
      this.ui.saveState();
    }
    return orderDropped || intentDropped;
  }

  /** One persisted-state drop with an explicit scope. The two arms keep the
   *  exact permissions of the named methods they front: `"order"` only the
   *  stored order slot, `"all"` the full user state, which only an explicit
   *  user action reaches. */
  dropPersisted(id: string, scope: "order" | "all"): boolean {
    return scope === "order"
      ? this.forgetSavedOrder(id)
      : this.dropPersistedLayerState(id);
  }

  /** Recursively clear every child of a layer. Kept as a hand-written recursion
   *  (not `walkLeaf` + per-leaf teardown) because `LayerGroup.clearLayers()`
   *  is Leaflet's atomic teardown — it unregisters map targets, detaches event
   *  listeners, and fires `remove` events — while `walkLeaf` is a pure
   *  enumeration that has no teardown semantics. Delegating the fast path to
   *  `clearLayers()` and only recursing through `eachLayer` for exotic
   *  containers keeps the two semantics distinct. */
  clearAllLayers(layer: L.Layer | null) {
    if (!layer) return;
    if (
      "clearLayers" in layer &&
      typeof (layer as L.LayerGroup).clearLayers === "function"
    ) {
      (layer as L.LayerGroup).clearLayers();
    } else if (
      "eachLayer" in layer &&
      typeof (layer as L.LayerGroup).eachLayer === "function"
    ) {
      (layer as L.LayerGroup).eachLayer(c => this.clearAllLayers(c));
    }
  }

  /** Thin forwarder only — gathers the args and hands the z arithmetic to
   *  `core/layer/z.zFor`. There is no second z-semantics here: the z-space
   *  is defined in `z.ts`, not in this file. Since production code calls
   *  `zFor` directly, but this wrapper stays because LayerController is the
   *  LayerAPI entry point — removing it would break the contract. Tests and
   *  probes may still call it. Do not grow this into real logic. */
  computeZIndex(i: number, role: LayerRole): number {
    return this.domain.zForSlot(i, role);
  }

  /** The surface for a registry entry, built on first use. Registration builds
   *  it explicitly (see registerLayer); this lazy path is for the entries that
   *  never go through `registerLayer` — folium adds its own layers, so the
   *  registry knows them only as unresolved ids and the ordering pass is where
   *  they first get a rendering face. */
  surfaceFor(layerInfo: LayerInfo): LayerSurface {
    return this.domain.surfaceFor(layerInfo);
  }

  /** Give every layer a surface and reprice its z.
   *
   *  Re-ordering only. The pass lives on the domain; the controller keeps the
   *  re-entry guard and the debounce cancellation around it.
   *
   *  The pass is also the only place capability projections are re-derived, so
   *  its tail diffs them and announces the ids that moved (see
   *  `notifyCapabilityChanges`) — a recovery must reach a panel that is
   *  already open, not wait for a reopen.
   *
   *  @returns `failed`: the ids that could not be priced, in registry order —
   *    empty on a clean pass. A throwing layer no longer aborts the rest of the
   *    stack; the ids let the caller tell "ordered" from "attempted".
   *    `skipped`: true when a pass was already in flight. The running pass owns
   *    the result, so this call priced nothing and the caller must not read a
   *    second, partial one.
   */
  enforceOrder(): EnforceOrderResult {
    if (this.isEnforcing) return { failed: [], skipped: true };
    this.debouncedEnforce?.cancel();
    this.isEnforcing = true;
    try {
      const failed = this.domain.enforceOrder();
      this.syncAttribution();
      this.notifyCapabilityChanges();
      return { failed, skipped: false };
    } finally {
      this.isEnforcing = false;
    }
  }

  /** Diff every surface's capability projection against what the previous
   *  pass recorded and announce the ids whose projection moved.
   *
   *  A capability is a projection of the live tree, but a UI that rendered it
   *  at open time (the style panel gates its opacity / fill / border / size
   *  rows on it) has no reason to re-read it. A recovery therefore has to be
   *  announced: the open panel re-renders itself from the fresh projection
   *  instead of waiting for the user to close and reopen it.
   *
   *  Cost: a handful of field reads per surface per pass; the event goes out
   *  only for ids whose projection actually moved. The first observation of an
   *  id seeds the snapshot silently — a new surface is not a change. The
   *  event is notification-policy (see EVENT_POLICY), so a broken subscriber
   *  cannot take an ordering pass down.
   */
  /** Build the filter panel's model for an ordinary data layer: one range
   *  dimension per numeric field, the committed filter, and the kept/total
   *  readout over the geometry-leaf count. Returns null when the layer has no
   *  filterable numeric field (the ⋮ Filter entry opens to an empty state).
   *  Reads the shared filter cache through `this.filterCache` — the provider is
   *  injected lazily so a registration before attach still resolves. */
  genericFilterModel(id: string): LayerFilterModel | null {
    // Single producer: the host owns dimensions/counts (Tier2, cached);
    // filterStore.filterModel routes the read through the host. The host
    // was registered eagerly (injectGenericFilterCapability) so this read
    // never falls back to a missing-host empty model.
    this.filterHost.ensureHost(id);
    const model = this.filterStore.filterModel(id, FILTER_SOURCE.GENERIC);
    // No dimension = no filterable field (empty state), not a null host.
    if (model.dimensions.length === 0) return null;
    // The host's dimensions/counts pass already built (and cached) the
    // filterFeatures row, so the field picker reads the same cached
    // snapshot — never a second walk.
    // Defensive read: the snapshot is normally a cache hit (dimensions >
    // 0 implies the host's dimensions() pass built it), but a missing host
    // or an unbuilt row falls back to the empty state rather than throwing
    // on a non-null assertion.
    const features = this.filterCache.getFeatures(id);
    // dimensions.length > 0 (checked above) implies the host's dimensions()
    // pass already built the row; this arm covers a host whose cached row was
    // cleared between the two reads (a teardown racing the panel open).
    if (!features) return null;
    const fields = [
      ...features.numericFields.map(field => ({
        value: field,
        label: field,
        numeric: true,
      })),
      ...features.enumFields.map(field => ({
        value: field,
        label: field,
        numeric: false,
      })),
    ];
    return {
      ...model,
      fields,
      onField: () => this.queueLayerFilter(id, undefined),
    };
  }

  /** Register (or re-register) the generic filter host on the shared per-map


  /** The layer object for a registry entry, falling back to the map's own
   *  membership: a constructor-seeded layer's `layer` field stays unset until
   *  its late binding (folium script-stream order), so the map is the only
   *  reach until then. One resolution point — the attach-time removal pass
   *  and the filter snapshot builder share it, so a CONFIG layer can build
   *  its snapshot before its registry row resolves. */
  private resolveLayer(
    info: { id: string; layer?: L.Layer | null } | undefined,
  ): L.Layer | null {
    if (!info) return null;
    return info.layer ?? findLayer(this.map, info.id);
  }

  /** Tier2: build (or return the cached) filterFeatures for a layer,
   *  rebuilt when dataRevision moved. The cache is shared with
   *  genericFilterModel and the field picker, so a menu probe never walks
   *  the full tree and a model build reuses the same snapshot. */
  private ensureFilterFeatures(id: string): LayerFilterFeatures | null {
    const layer = this.resolveLayer(this.layerRegistry.get(id));
    const cached = this.filterCache.getFeatures(id);
    // A cached row at this revision is authoritative (Tier2 already built it).
    const fresh = this.filterCache.getFresh(id);
    if (fresh) return fresh;
    // No walkable layer: keep a pre-seeded row (external owner / test fixture
    // seeded the snapshot directly) rather than dropping it. Without this, a
    // layer whose geometry is not reachable at probe time loses its model.
    if (!layer) return cached ?? null;
    const features = buildFilterFeatures(layer);
    // An empty build means the layer exposed no walkable geometry leaf. A
    // pre-seeded row (external owner / test fixture seeded the snapshot
    // directly) is the source of truth and must not be replaced by an empty
    // snapshot — the same preservation as the no-layer guard above. A
    // genuinely field-less layer still stores its empty snapshot (no cached
    // row), so an active filter hides nothing on it.
    if (features.features.length === 0 && cached) return cached;
    this.filterCache.setFeatures(id, features);
    return features;
  }

  /** Public presence probe for the menu: does this layer expose at least
   *  one filterable field? Never opens the panel / never builds the full
   *  model — an O(K) bounded scan, first hit stops. The author-declaration
   *  escape hatch: a declared filter makes the row usable even when the
   *  probe reads false (the author knows a field exists beyond the probe's
   *  window). */
  hasFilterableFields(id: string): boolean {
    const li = this.layerRegistry.get(id);
    if (!li) return false;
    // Escape hatch: author declaration (or a user value) implies a
    // filterable field — a declared filter targets a field the author
    // knows exists, even when the probe's bounded window missed it.
    const declared = this.filterStore.getFilter(id, FILTER_SOURCE.GENERIC);
    if (declared !== undefined) return true;
    return this.filterHost.hasFields(id);
  }

  /** The generic filter's write-through: store the filter, compute the hidden
   *  set, toggle the hidden class on every geometry leaf's element (path /
   *  icon / shadow — one class write instead of a per-leaf style loop),
   *  and announce LAYER_FILTER_CHANGE. The label walk reads the
   *  same hidden set via the label manager — never walkLeaf/walkFillLeaves
   *  (the ramp/legend domain must not follow the filter). */
  /** Queue a panel-originated write. Panel sliders can land many times in
   *  one frame; only the last value is committed. The public setLayerFilter
   *  path below stays synchronous so a caller can read the result on return. */
  private queueLayerFilter(id: string, filter: LayerFilter | undefined): void {
    this.filterFrame.add(id, filter);
  }

  /** Public, synchronous write: flush any queued frame value, then commit
   *  through the host's single filterStore funnel. */
  setLayerFilter(id: string, filter: LayerFilter | undefined): void {
    this.filterFrame.flushNow();
    this.filterHost.commit(id, filter);
  }

  /** Compute the filter's hidden set and toggle the hidden class on every
   *  geometry leaf's element (path / icon / shadow — one class write
   *  instead of a per-leaf style loop). The label walk reads the
   *  same hidden set via the label manager — never walkLeaf/walkFillLeaves
   *  (the ramp/legend domain must not follow the filter). No event is
   *  published: a caller that also announces the change publishes separately. */
  /** Toggle the filter hidden class on every visible element of one leaf. */
  /** Map a leaf back to the layer id that owns it, or null when the leaf is
   *  not owned by a registered layer. A marker-icon rebuild only carries the
   *  leaf, so the replay handler needs the reverse lookup to reach the
   *  layer-keyed hidden set. */
  private layerIdOfLeaf(leaf: L.Layer): string | null {
    for (const li of this.layerRegistry) {
      let found = false;
      walkLeaf(li.layer, child => {
        if (child === leaf) found = true;
      });
      if (found) return li.id;
    }
    return null;
  }

  /** Record one hidden fact for one leaf. The class projection never happens
   *  here: visibility/fold facts have no leaf DOM carrier and only Filter is
   *  projected, through the same applier on the filter path. */
  setHiddenFact(id: string, bit: HiddenBit, on: boolean): void {
    this.hiddenIndex.stateOf(id);
    if (bit === HIDDEN_BIT.Visibility) {
      // Visibility is per-layer: mark every leaf owned by this layer from the
      // registry. The fact is for read-side consumers (label/export); the
      // map membership + canvas container remain the visible projection.
      for (const leaf of this.leavesOf(id)) this.hiddenIndex.setBit(id, leaf, bit, on);
    }
  }
  /** Record a scope-wide fact (fold): the bit lives on every leaf of the
   *  affected role/folder so a later reader can answer one question per leaf.
   *  No DOM write, no panelVersion bump. */
  setScopeHiddenFact(bit: HiddenBit, _: string, on: boolean): void {
    if (bit !== HIDDEN_BIT.Fold) return;
    for (const id of this.layerRegistry.layers.map(l => l.id)) {
      for (const leaf of this.leavesOf(id)) this.hiddenIndex.setBit(id, leaf, bit, on);
    }
  }
  private leavesOf(id: string): L.Layer[] {
    const li = this.layerRegistry.get(id);
    if (!li) return [];
    const out: L.Layer[] = [];
    walkLeaf(li.layer, leaf => out.push(leaf));
    return out;
  }

  private notifyCapabilityChanges(): void {
    this.attribution.notifyCapabilityChanges();
  }

  desiredAttribution(): string {
    return this.domain.desiredAttribution();
  }

  syncAttribution() {
    this.domain.syncAttribution();
  }

  attachUI(containerDiv: HTMLElement) {
    this.panelHost.attach(containerDiv);
  }

  canReorderBetween(fromIdx: number, toIdx: number): boolean {
    return this.domain.canReorderBetween(fromIdx, toIdx);
  }

  /** Row-step commands — see domain/orderCommand.ts. */
  moveRow(rowKey: string, up: boolean): boolean {
    return this.orderCommand.moveRow(rowKey, up);
  }

  moveLayerUp(id: string): boolean {
    return this.orderCommand.moveLayerUp(id);
  }

  moveLayerDown(id: string): boolean {
    return this.orderCommand.moveLayerDown(id);
  }

  /** One move entry for the three directions; the role boundary and the
   *  already-at-the-edge answer stay with the per-direction commands. */
  moveLayer(id: string, to: "up" | "down" | "front"): boolean {
    if (to === "up") return this.moveLayerUp(id);
    if (to === "down") return this.moveLayerDown(id);
    return this.orderCommand.bringLayerToFront(id);
  }

  destroy() {
    this.panelHost.teardown();
    // After the teardown transaction, not before: its last filter flushes must
    // still reach the layer document. From here the store keeps its writes in
    // memory, so a control that outlives this one cannot write through it.
    this.filterStore.releaseAdapter(this.filterAdapter);
  }
}

export { LayerController };
