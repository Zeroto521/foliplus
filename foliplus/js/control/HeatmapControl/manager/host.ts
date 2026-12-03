// control/HeatmapControl/manager/host — narrow collaborator host for explicit method composition.
// Batch B replaces the prototype delegation table with explicit parts. A collaborator
// factory receives this structural view of the manager — never the HeatmapManager class —
// so factories cannot reach back into the class and create an import cycle.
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
  type FilterSourceHost,
  type FilterStore,
  type LayerFilter,
  type LayerFilterModel,
  type LayerSnapshot,
} from "#core/layer/index.js";
import { type ClassifyMethod } from "#core/value/index.js";
import { type ConfigHeatmap, type NumberStyle } from "#foliplus/config-schema.js";
import { type Debounced } from "#platform/debounce.js";
import { type Persisted } from "#platform/storage.js";
import { type Logger } from "#platform/type.js";
import { type CanvasLabelStyle } from "#ui/index.js";

/** The canvas API each manager owns (global alias from type/global.d.ts). */
type CanvasAPI = CreateCanvasAPI;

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
    layer: L.Layer | null;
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
  styleSetters: Record<string, (v: unknown) => void>;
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
  declaredFilter: LayerFilter;
  declaredFilterInvalid: boolean;
  renderAll: boolean;
  hasScanned: boolean;
  mapCleanup: () => void;
  onZoomEnd: Debounced;
  onLayerChange: Debounced;
  onSourceContentChange: Debounced;
  removeLayerChangeListener: () => void;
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
  computeBounds(): L.LatLngBounds | null;
  redrawHeatmap(): void;
  saveConfig(): void;
  scanMapLayers(): void;
  clearHeatmapCanvas(operation?: SettledOperation, keepBins?: boolean): void;
  renderHexagons(operation?: SettledOperation, contentChanged?: boolean): void;
  resetState(config: ConfigHeatmap): void;
  syncSourceMeta(): void;
  effectiveField(): string;
  getSelectedPoints(): SelectedPoint[];
  flush(): void;
  loadSavedConfig(): SavedConfig | null;
}

export type { HeatmapHost };
