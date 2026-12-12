// control/HeatmapControl/manager/core — class skeleton; extract/state/filter/canvas/lifecycle/init
import * as CONST from "../const.js";
import { commitFilter } from "../scan/filter.js";
import {
  type AggregatedData,
  type HexFeature,
  type SavedConfig,
  type SelectedPoint,
  type StyleDefaults,
} from "../type.js";
import { type HeatmapControlUI } from "../ui/index.js";
import {
  createHeatmapCanvas,
  createHeatmapExtract,
  createHeatmapFilter,
  createHeatmapInit,
  createHeatmapLifecycle,
  createHeatmapState,
} from "./composition.js";
import { type HeatmapSharedState } from "./host.js";
import { resolveClassifyMethod } from "./persistence.js";
import {
  type FilterResetScope,
  type HeatmapManagerEnv,
  NO_OP_ENV,
  type PointLayerInfo,
} from "./type.js";
import { type EventBus, type SettledOperation } from "#core/event/index.js";
import {
  type DelegatedStylePatch,
  type FilterSourceHost,
  type FilterStore,
  type LayerFilter,
  type LayerFilterModel,
  type LayerSnapshot,
  parsePersistedFilter,
} from "#core/layer/index.js";
import { generateId } from "#core/lifecycle/index.js";
import { type ClassifyMethod } from "#core/value/index.js";
import { type ConfigHeatmap, type NumberStyle } from "#foliplus/config-schema.js";
import { normalizeHexColor } from "#platform/color.js";
import { type Debounced } from "#platform/debounce.js";
import { createFrameBatch } from "#platform/frameBatch.js";
import { type Persisted } from "#platform/storage.js";
import { type Logger } from "#platform/type.js";
import { type CanvasLabelStyle, clampLabelSize } from "#ui/index.js";

// Bodies live in their own modules as arrow functions taking the manager; the
// part factories in composition.ts bind the host once and the explicit class
// methods below delegate to them. One source per behavior, no prototype table.
//
// Fields marked internal below are read by the mixin modules in this directory;
// they are not part of the control public surface.

class HeatmapManager {
  map: L.Map;
  /** Translator handed in via env, assigned once in the constructor — same
   *  shape as MeasureControl / ExportControl managers. */
  T: (key: string) => string;
  /** Internal: read by the mixin modules in this directory. */
  readonly log: Logger;
  /** The component's CONFIG, narrowed to its schema once by the entry. */
  readonly config: ConfigHeatmap;
  /** Per-map event bus — bound once in the constructor (ensure-style getters
   *  return the cached instance, so hold it like the logger does). */
  declare events: EventBus;
  selectedLayerId: string | null;
  pointLayers: PointLayerInfo[];
  /** Python-declared starting layer name (`HeatmapControl(layer=...)`). A
   *  starting selection only: a persisted record consumed the `hasScanned`
   *  guard before the first rebuild, so a user's earlier choice wins. */
  declare declaredLayer: string | null;
  /** Python-declared starting aggregation field (`HeatmapControl(field=...)`).
   *  A read-time default, not a record: it applies whenever the user has no
   *  stored field of their own (see {@link effectiveField}), so a declaration
   *  can never be persisted as if the user had chosen it. */
  declare declaredField: string | null;
  /** Declaration names already warned about — one warning per missing name,
   *  not one per rebuild on the way to the first render. */
  declare declarationWarned: Set<string>;
  agg: string;
  /** The aggregation field the USER picked — empty means "nothing picked".
   *  Never holds a guess or a Python declaration: those are resolved at read
   *  time by {@link effectiveField}, so a data-derived default can never be
   *  persisted as if the user had chosen it. A stored pick the current data no
   *  longer offers stays here untouched — it is the user's intent, and it
   *  comes back when the data does. */
  field: string;
  /** Numeric fields the current scan offers, in first-seen order. Published by
   *  the panel's field row through {@link setAvailableFields}. */
  availableFields: string[];
  /** Memoised {@link effectiveField} result. `null` = recompute. Invalidated
   *  by a new field list, a persistence write (the user's pick just moved) and
   *  Reset — and nowhere else, so the per-feature read path never re-resolves. */
  effectiveFieldCache: string | null;
  scheme: string;
  method: ClassifyMethod;
  numClasses: number;
  borderWeight: number;
  borderColor: string;
  labelShow: boolean;
  /** Runtime label color/size — heatmap panel and layer drawer both write these. */
  labelColor: string;
  labelSize: number;
  /** Runtime label number format — heatmap panel and layer drawer both write
   *  this; Python CONFIG only seeds the initial value. */
  labelFormat: NumberStyle;
  /** Style provider — shared by the layer drawer and the heatmap panel's
   *  label controls (ui/labelControl). Reads live state; the drawer refreshes on
   *  LAYER_STYLE_CHANGE. */
  declare styleProvider: () => Record<string, unknown>;
  /** The one delegated-style write — LayerAPI.setLabel/setBorder validate the
   *  patch and hand it here. It updates state, renders, persists, and emits
   *  LAYER_STYLE_CHANGE once so the other panel's refresh fires. */
  declare styleApply: (patch: DelegatedStylePatch) => void;
  valueFallbackWarned: boolean;
  declare overlay: CreateCanvasAPI;
  /**
   * Mutable metadata published to LayerControl's attributes panel (source
   * layer name + aggregation field). Created once and handed to createCanvas
   * so later in-place updates ride the same object the registry holds.
   */
  sourceMeta: Record<string, string | number>;
  /**
   * This manager viewed as a `HeatmapControlUI`: the UI helpers take the
   * manager and read/write sibling fields through that shape, so it is typed
   * here as the partial it actually holds (only `ctrl` at construction) rather
   * than cast to `HeatmapControlUI` at every use site.
   */
  declare ui: HeatmapControlUI | null;
  declare cachedPoints: { key: string; pts: SelectedPoint[] } | null;
  declare cachedFeatures: HexFeature[] | null;
  /** Cache of the bin map (h3 cell → point-index list) keyed by the source
   *  layer + resolution. Independent of the filter: `binPoints` is the only
   *  h3 call, so a filter change reuses the bins and only reruns the pure
   *  `aggregateBins` arithmetic. Invalidation: `onLayerChange` /
   *  `clearHeatmapCanvas`. */
  declare cachedBins: { key: string; bins: Map<string, number[]> } | null;
  declare cachedAgg: { key: string; data: AggregatedData } | null;
  declare cachedLabelStyle: CanvasLabelStyle | null;
  /** Snapshot cache — built once per source layer, reused across filter
   *  changes. `snapshotFromPoints` normalises the extracted points; the
   *  filter evaluator (`matches`) reads `fields` directly.
   *  Invalidation: `onLayerChange` / `clearHeatmapCanvas`. */
  declare cachedSnapshot: LayerSnapshot | null;
  declare cachedSnapshotLayerId: string | null;
  /** The shared filter store — one per-map singleton, this manager is the
   *  Heatmap's single filter owner. Keyed by (this.layerId, source id), so a
   *  source switch keeps each source's filter attributed correctly (A → B →
   *  A restores A's filter) and the render path reads
   *  `getFilter(this.layerId, selectedLayerId)`. Absent = no filter. The
   *  LayerControl panel writes through the `filterSetter` capability;
   *  LAYER_FILTER_CHANGE is published *after* the state here is settled. */
  declare filterStore: FilterStore;
  /** The public host registration face; null on an older runtime. */
  declare filterHostApi: LayerAPI | null;
  /** One idempotent unregister per registered source, keyed by source id. */
  declare filterHostDisposers: Map<string, () => void>;
  /** The shared host object registered under every source's (layerId,
   *  sourceId) key — its normalize/apply read the current selection at
   *  call time, so one instance serves every source. */
  declare filterHost: FilterSourceHost;
  /** One pending filter per source, flushed once per frame. */
  readonly filterFrame: ReturnType<
    typeof createFrameBatch<string, LayerFilter | undefined>
  >;
  /** The Python-declared starting filter (CONFIG.filter), parsed once through
   *  the same tolerant AST reader a persisted record uses. Undefined means
   *  "not declared" — or a declaration the reader could not understand, in
   *  which case {@link declaredFilterInvalid} is true and the seed reports it
   *  once. */
  /** Shared UI-local state. This round owns only the declared filter pair; the
   *  holder widens as the remaining groups migrate. */
  readonly state = { declaredFilterInvalid: false } as Pick<
    HeatmapSharedState,
    "declaredFilter" | "declaredFilterInvalid"
  >;
  declare renderAll: boolean;
  /**
   * One-shot guard for the single-layer auto-select in buildLayerListItems.
   * Set to true in initScan after the first successful rebuild (or the
   * terminal no-layer hint), and also true in applySavedConfig when a
   * persisted record is loaded — a record means the user already spoke in a
   * previous session (picked a layer, or explicitly cleared it), and neither
   * that choice nor the clear should be overridden by auto-select on reload.
   * Only the absence of any record keeps the guard open, so a genuinely first
   * open still auto-selects when there is exactly one point layer. Reset
   * (Clear) never reopens it: Clear is the user's decision and must not be
   * undone by the starting selection in the same session. Deleting the record
   * means the NEXT fresh session (a reload with no record) may apply the
   * declaration again.
   */
  declare hasScanned: boolean;
  declare mapCleanup: () => void;
  declare onZoomEnd: Debounced;
  declare onLayerChange: Debounced;
  /** Coalesces the per-feature content signals (`createLayers` add/remove)
   *  into one re-render. The cache drop happens synchronously on the signal
   *  itself, so a panel read between the signal and the repaint already sees
   *  the fresh snapshot. */
  declare onSourceContentChange: Debounced;
  declare removeLayerChangeListener: () => void;
  declare viewVersion: number | null;
  declare removeViewChangeListener: () => void;
  declare removeLayerDeletedListener: () => void;
  declare removeContentChangeListener: () => void;
  declare removeExportListener: () => void;

  /** The layer id used to register this manager's heatmap canvas. */
  layerId: string;

  /** Persisted-config binding — write-through (no debounce window). Owns the
   *  save entry point so teardown flush is idempotent. The flat inline-version
   *  record stays as-is (no envelope), matching the pre-existing shape. */
  /** Internal: read by the mixin modules in this directory. */
  declare persist: Persisted;

  /** Explicit collaborators, assembled once in the constructor. */
  readonly parts: {
    canvas: ReturnType<typeof createHeatmapCanvas>;
    extract: ReturnType<typeof createHeatmapExtract>;
    filter: ReturnType<typeof createHeatmapFilter>;
    init: ReturnType<typeof createHeatmapInit>;
    lifecycle: ReturnType<typeof createHeatmapLifecycle>;
    state: ReturnType<typeof createHeatmapState>;
  };
  initPersistence(): void {
    return this.parts.init.initPersistence();
  }
  initStyleDelegation(): StyleDefaults {
    return this.parts.init.initStyleDelegation();
  }
  initOverlay(defaults: StyleDefaults): void {
    return this.parts.init.initOverlay(defaults);
  }
  initEventSubscriptions(): void {
    return this.parts.init.initEventSubscriptions();
  }
  initCaches(): void {
    return this.parts.init.initCaches();
  }
  initFilterHost(): void {
    return this.parts.init.initFilterHost();
  }
  bindMapEvents(): void {
    return this.parts.lifecycle.bindMapEvents();
  }
  onBeforeExport(): void {
    return this.parts.lifecycle.onBeforeExport();
  }
  onAfterExport(): void {
    return this.parts.lifecycle.onAfterExport();
  }
  redrawHeatmap(): void {
    return this.parts.canvas.redrawHeatmap();
  }
  drawHexagon(ctx: CanvasRenderingContext2D, feat: HexFeature): void {
    return this.parts.canvas.drawHexagon(ctx, feat);
  }
  resolveLabelStyle(): CanvasLabelStyle {
    return this.parts.canvas.resolveLabelStyle();
  }
  drawHexLabel(
    ctx: CanvasRenderingContext2D,
    feat: HexFeature,
    style: CanvasLabelStyle,
  ): void {
    return this.parts.canvas.drawHexLabel(ctx, feat, style);
  }
  computeBounds(): L.LatLngBounds | null {
    return this.parts.extract.computeBounds();
  }
  scanMapLayers(): void {
    return this.parts.extract.scanMapLayers();
  }
  resolveDeclaredLayer(): string | null {
    return this.parts.extract.resolveDeclaredLayer();
  }
  resolveEffectiveField(fields: readonly string[]): string {
    return this.parts.extract.resolveEffectiveField(fields);
  }
  effectiveField(): string {
    return this.parts.extract.effectiveField();
  }
  setAvailableFields(fields: readonly string[]): string {
    return this.parts.extract.setAvailableFields(fields);
  }
  invalidateEffectiveField(): void {
    return this.parts.extract.invalidateEffectiveField();
  }
  warnDeclaration(kind: "layer" | "field", name: string): void {
    return this.parts.extract.warnDeclaration(kind, name);
  }
  collectFields(layers: Array<{ id: string }>): string[] {
    return this.parts.extract.collectFields(layers);
  }
  getPointValue(marker: L.Marker | L.CircleMarker): number {
    return this.parts.extract.getPointValue(marker);
  }
  getSelectedPoints(): SelectedPoint[] {
    return this.parts.extract.getSelectedPoints();
  }
  ensureFilterHost(sourceId: string): void {
    return this.parts.filter.ensureFilterHost(sourceId);
  }
  unregisterFilterHosts(): void {
    return this.parts.filter.unregisterFilterHosts();
  }
  syncFilterField(): void {
    return this.parts.filter.syncFilterField();
  }
  getFilterModel(): LayerFilterModel | null {
    return this.parts.filter.getFilterModel();
  }
  setFilter(filter: LayerFilter | undefined): void {
    return this.parts.filter.setFilter(filter);
  }
  warnDeclaredFilter(reason: string): void {
    return this.parts.filter.warnDeclaredFilter(reason);
  }
  seedDeclaredFilter(): void {
    return this.parts.filter.seedDeclaredFilter();
  }
  revalidateFilter(): boolean {
    return this.parts.filter.revalidateFilter();
  }
  queueFilter(filter: LayerFilter | undefined): void {
    return this.parts.filter.queueFilter(filter);
  }
  flushFilterFrame(): void {
    return this.parts.filter.flushFilterFrame();
  }
  disposeFilterFrame(): void {
    return this.parts.filter.disposeFilterFrame();
  }
  renderHexagons(operation?: SettledOperation, contentChanged?: boolean): void {
    return this.parts.canvas.renderHexagons(operation, contentChanged);
  }
  aggregateData(
    pts: SelectedPoint[],
    res: number,
    include?: Set<number>,
    precomputedBins?: Map<string, number[]>,
    onEmpty?: () => void,
  ): AggregatedData | null {
    return this.parts.canvas.aggregateData(pts, res, include, precomputedBins, onEmpty);
  }
  buildFeatures(agg: AggregatedData): HexFeature[] {
    return this.parts.canvas.buildFeatures(agg);
  }
  renderFeatures(features: HexFeature[], operation?: SettledOperation): void {
    return this.parts.canvas.renderFeatures(features, operation);
  }
  clearHeatmapCanvas(operation?: SettledOperation, keepBins?: boolean): void {
    return this.parts.canvas.clearHeatmapCanvas(operation, keepBins);
  }
  publishCount(operation?: SettledOperation): void {
    return this.parts.canvas.publishCount(operation);
  }
  resetState(config: ConfigHeatmap, scope?: FilterResetScope): void {
    return this.parts.state.resetState(config, scope);
  }
  loadSavedConfig(): SavedConfig | null {
    return this.parts.state.loadSavedConfig();
  }
  saveConfig(): void {
    return this.parts.state.saveConfig();
  }
  flush(): void {
    return this.parts.state.flush();
  }
  clearSavedConfig(): void {
    return this.parts.state.clearSavedConfig();
  }
  clearLayerState(): void {
    return this.parts.state.clearLayerState();
  }
  syncSourceMeta(): void {
    return this.parts.state.syncSourceMeta();
  }
  applySavedConfig(saved: SavedConfig): void {
    return this.parts.state.applySavedConfig(saved);
  }

  /**
   * @param mapInstance - Leaflet map instance.
   * @param env - Manager environment (translator + logger). Defaults to
   *   NO_OP_ENV when omitted.
   * @param opts - Optional configuration.
   * @param opts.id - Optional namespace for the layer ID. When provided,
   *   the canvas is registered as "{ID}_{id}" to support multi-instance maps.
   */
  constructor(
    mapInstance: L.Map,
    env: HeatmapManagerEnv = NO_OP_ENV,
    opts?: { id?: string },
  ) {
    this.map = mapInstance;
    this.T = env.T;
    this.log = env.log;
    // Boundary cast: a manager built without an env (unit tests) keeps reading
    // the IIFE global; the entry hands the narrowed config in explicitly.
    this.config = env.config ?? (CONFIG as ConfigHeatmap);
    this.layerId = generateId(CONST.ID, opts?.id);

    // State management
    this.selectedLayerId = null;
    this.pointLayers = [];
    this.agg = this.config.agg;
    this.field = "";
    this.availableFields = [];
    this.effectiveFieldCache = null;
    // Python declarations: starting selections only. `applySavedConfig`
    // consumes the hasScanned guard when a persisted record exists, so the
    // user's earlier choice (or the filter row's Clear) always wins over these.
    this.declaredLayer =
      typeof this.config.layer === "string" && this.config.layer
        ? this.config.layer
        : null;
    this.declaredField =
      typeof this.config.field === "string" && this.config.field
        ? this.config.field
        : null;
    // Declared filter: a starting condition, never user intent. Parsed here so
    // the seed can report an unreadable payload once instead of per rebuild.
    const rawDeclaredFilter: unknown = this.config.filter;
    this.state.declaredFilter = parsePersistedFilter(rawDeclaredFilter);
    this.state.declaredFilterInvalid =
      rawDeclaredFilter != null && !this.state.declaredFilter;
    this.declarationWarned = new Set();
    this.scheme = this.config.color_scheme;
    this.method = resolveClassifyMethod(this.config.method);
    this.numClasses = this.config.num_classes;
    this.borderColor = this.config.border_color;
    this.borderWeight = this.config.border_weight;
    // Python default is True; only an explicit false turns labels off — same
    // `!== false` rule MeasureControl uses for label_show / label_collide.
    this.labelShow = this.config.label_show !== false;
    // Color inputs require #rrggbb — normalize the short #fff Python default.
    this.labelColor = normalizeHexColor(this.config.label_color);
    this.labelSize = clampLabelSize(this.config.label_size);
    this.labelFormat = this.config.label_format;
    this.valueFallbackWarned = false;
    this.sourceMeta = {};
    this.filterFrame = createFrameBatch(
      (sourceId, filter) => commitFilter(this, sourceId, filter),
      env.filterFrame,
    );
    this.parts = {
      canvas: createHeatmapCanvas(this),
      extract: createHeatmapExtract(this),
      filter: createHeatmapFilter(this),
      init: createHeatmapInit(this),
      lifecycle: createHeatmapLifecycle(this),
      state: createHeatmapState(this),
    };
  }

  init() {
    // Write-through binding: config is durable the moment a UI change lands,
    // so there is nothing to coalesce. Flush on teardown stays idempotent.
    this.initPersistence();
    // Snapshot the Python CONFIG style defaults before any runtime toggle so
    // Reset restores exactly what construction started from (never localStorage).
    const defaults = this.initStyleDelegation();
    // Style delegation for the layer style drawer. The drawer mirrors every
    // presentation style (labels + hexagon border); aggregation field stays
    // data config on the heatmap panel. Stored on the manager so the drawer
    // dispatches changes through the same setters and refreshes from the same
    // provider.
    this.initOverlay(defaults);
    // ExportControl publishes BEFORE/AFTER_EXPORT to request a full-resolution
    // capture pass: un-clip the render (renderAll) so out-of-bounds hexes
    // recompute, then clip again afterwards.  Named methods rather than
    // arrow literals so the two unsubs stay bound to stable identities and
    // removeExportListener below can release both as one pair.
    this.initEventSubscriptions();
    this.initCaches();
    this.initFilterHost();
    this.renderAll = false;
    this.hasScanned = false;

    this.bindMapEvents();
  }
}

export { HeatmapManager };
