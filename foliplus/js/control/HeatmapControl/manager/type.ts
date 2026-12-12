// control/HeatmapControl/manager/type — manager construction types, the no-op env, and the narrow collaborator host.
import {
  type AggregatedData,
  type HexFeature,
  type SavedConfig,
  type SelectedPoint,
  type StyleDefaults,
} from "../type.js";
import type { HeatmapControlUI } from "../ui/index.js";
import { type EventBus, type SettledOperation } from "#core/event/index.js";
import {
  type DelegatedStylePatch,
  type FilterSourceHost,
  type FilterStore,
  type LayerAPI,
  type LayerFilter,
  type LayerFilterModel,
  type LayerSnapshot,
} from "#core/layer/index.js";
import { type ClassifyMethod } from "#core/value/index.js";
import { type ConfigHeatmap, type NumberStyle } from "#foliplus/config-schema.js";
import { type Debounced } from "#platform/debounce.js";
import type { FrameScheduler } from "#platform/frameBatch.js";
import { createLogger } from "#platform/log.js";
import { type Persisted } from "#platform/storage.js";
import { type Logger } from "#platform/type.js";
import { type CanvasLabelStyle } from "#ui/index.js";

/** A point layer collected from LayerControl. */
interface PointLayerInfo {
  id: string;
  name: string;
  /** Source extent read as coordinates through LayerAPI, never a Leaflet handle. */
  extent: Array<{ lat: number; lng: number }>;
  count: number;
}

type HeatmapManagerEnv = {
  readonly T: (key: string) => string;
  readonly log: Logger;
  /** The control's narrowed CONFIG. Optional so unit tests can build a manager
   *  without one (they fall back to the IIFE global, as before). */
  readonly config?: ConfigHeatmap;
  /** Injectable frame scheduler for capability filter writes; tests drive the
   *  queue deterministically. Production uses the default rAF schedule. */
  readonly filterFrame?: FrameScheduler;
};

const NO_OP_ENV: HeatmapManagerEnv = {
  T: key => `HeatmapControl.${key}`,
  log: createLogger("HeatmapControl"),
};
export { NO_OP_ENV };

/** The canvas API each manager owns (global alias from type/global.d.ts). */
type CanvasAPI = CreateCanvasAPI;

/** Which filter intents a reset clears: the selected source only (the panel's
 *  Clear button) or every source on the layer (a layer delete). */
type FilterResetScope = "source" | "all";

/** Structural slice of HeatmapManager shared by the explicit collaborators. */
interface HeatmapHost {
  map: L.Map;
  T: (key: string) => string;
  readonly log: Logger;
  readonly config: ConfigHeatmap;
  events: EventBus;
  layerId: string;
  selectedLayerId: string | null;
  pointLayers: Array<{
    id: string;
    name: string;
    /** Point coordinates read through the public API — the source extent, not a Leaflet handle. */
    extent: Array<{ lat: number; lng: number }>;
    count: number;
  }>;
  declaredLayer: string | null;
  declaredField: string | null;
  declarationWarned: Set<string>;
  agg: string;
  field: string;
  availableFields: string[];
  effectiveFieldCache: string | null;
  scheme: string;
  method: ClassifyMethod;
  numClasses: number;
  borderWeight: number;
  borderColor: string;
  labelShow: boolean;
  labelColor: string;
  labelSize: number;
  labelFormat: NumberStyle;
  styleProvider: () => Record<string, unknown>;
  styleApply: (patch: DelegatedStylePatch) => void;
  valueFallbackWarned: boolean;
  overlay: CanvasAPI;
  sourceMeta: Record<string, string | number>;
  ui: HeatmapControlUI | null;
  cachedPoints: { key: string; pts: SelectedPoint[] } | null;
  cachedFeatures: HexFeature[] | null;
  cachedBins: { key: string; bins: Map<string, number[]> } | null;
  cachedAgg: { key: string; data: AggregatedData } | null;
  cachedLabelStyle: CanvasLabelStyle | null;
  cachedSnapshot: LayerSnapshot | null;
  cachedSnapshotLayerId: string | null;
  filterStore: FilterStore;
  filterHost: FilterSourceHost;
  /** The public host registration face; null on an older runtime. */
  filterHostApi: LayerAPI | null;
  /** One idempotent unregister per registered source, keyed by source id. */
  filterHostDisposers: Map<string, () => void>;
  state: {
    declaredFilter: LayerFilter;
    declaredFilterInvalid: boolean;
  };
  renderAll: boolean;
  hasScanned: boolean;
  mapCleanup: () => void;
  onZoomEnd: Debounced;
  onLayerChange: Debounced;
  onSourceContentChange: Debounced;
  removeLayerChangeListener: () => void;
  /** Version of the last consumed public View; view-only changes are deduped against it. */
  viewVersion: number | null;
  removeViewChangeListener: () => void;
  removeLayerDeletedListener: () => void;
  removeContentChangeListener: () => void;
  removeExportListener: () => void;
  persist: Persisted;
  // cross-part methods — called via the host so prototype spies still intercept
  initPersistence(): void;
  initStyleDelegation(): StyleDefaults;
  initOverlay(defaults: StyleDefaults): void;
  initEventSubscriptions(): void;
  initCaches(): void;
  initFilterHost(): void;
  bindMapEvents(): void;
  onBeforeExport(): void;
  onAfterExport(): void;
  getFilterModel(): LayerFilterModel | null;
  setFilter(filter: LayerFilter | undefined): void;
  queueFilter(filter: LayerFilter | undefined): void;
  flushFilterFrame(): void;
  disposeFilterFrame(): void;
  computeBounds(): L.LatLngBounds | null;
  redrawHeatmap(): void;
  saveConfig(): void;
  scanMapLayers(): void;
  clearHeatmapCanvas(operation?: SettledOperation, keepBins?: boolean): void;
  renderHexagons(operation?: SettledOperation, contentChanged?: boolean): void;
  resetState(config: ConfigHeatmap, scope?: FilterResetScope): void;
  syncSourceMeta(): void;
  effectiveField(): string;
  getSelectedPoints(): SelectedPoint[];
  flush(): void;
  loadSavedConfig(): SavedConfig | null;
}

export type { FilterResetScope, HeatmapHost, HeatmapManagerEnv, PointLayerInfo };
