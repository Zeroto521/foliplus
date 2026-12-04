// control/HeatmapControl/manager/surface — Batch A migration debt — one prototype delegation table for the mixin methods.
import { canvasMethods } from "../render/canvas.js";
import { initMethods } from "../render/init.js";
import { lifecycleMethods } from "../render/lifecycle.js";
import { extractMethods } from "../scan/extract.js";
import { filterMethods } from "../scan/filter.js";
import {
  type AggregatedData,
  type HexFeature,
  type SavedConfig,
  type SelectedPoint,
  type StyleDefaults,
} from "../type.js";
import { HeatmapManager } from "./core.js";
import { stateMethods } from "./state.js";
import { type SettledOperation } from "#core/event/index.js";
import { type LayerFilter, type LayerFilterModel } from "#core/layer/index.js";
import { type ConfigHeatmap } from "#foliplus/config-schema.js";
import { type CanvasLabelStyle } from "#ui/index.js";

/** Method signatures merged into HeatmapManager; see core.ts. */
interface HeatmapManagerSurface {
  initPersistence(): void;
  initStyleDelegation(): StyleDefaults;
  initOverlay(defaults: StyleDefaults): void;
  initEventSubscriptions(): void;
  initCaches(): void;
  initFilterHost(): void;
  bindMapEvents(): void;
  onBeforeExport(): void;
  onAfterExport(): void;
  redrawHeatmap(): void;
  drawHexagon(ctx: CanvasRenderingContext2D, feat: HexFeature): void;
  resolveLabelStyle(): CanvasLabelStyle;
  drawHexLabel(
    ctx: CanvasRenderingContext2D,
    feat: HexFeature,
    style: CanvasLabelStyle,
  ): void;
  computeBounds(): L.LatLngBounds | null;
  scanMapLayers(): void;
  resolveDeclaredLayer(): string | null;
  resolveEffectiveField(fields: readonly string[]): string;
  effectiveField(): string;
  setAvailableFields(fields: readonly string[]): string;
  invalidateEffectiveField(): void;
  warnDeclaration(kind: "layer" | "field", name: string): void;
  collectFields(layers: Array<{ id: string }>): string[];
  getPointValue(marker: L.Marker | L.CircleMarker): number;
  getSelectedPoints(): SelectedPoint[];
  ensureFilterHost(sourceId: string): void;
  unregisterFilterHosts(): void;
  syncFilterField(): void;
  getFilterModel(): LayerFilterModel | null;
  setFilter(filter: LayerFilter | undefined): void;
  queueFilter(filter: LayerFilter | undefined): void;
  flushFilterFrame(): void;
  disposeFilterFrame(): void;
  warnDeclaredFilter(reason: string): void;
  seedDeclaredFilter(): void;
  revalidateFilter(): boolean;
  renderHexagons(operation?: SettledOperation, contentChanged?: boolean): void;
  aggregateData(
    pts: SelectedPoint[],
    res: number,
    include?: Set<number>,
    precomputedBins?: Map<string, number[]>,
    onEmpty?: () => void,
  ): AggregatedData | null;
  buildFeatures(agg: AggregatedData): HexFeature[];
  renderFeatures(features: HexFeature[], operation?: SettledOperation): void;
  clearHeatmapCanvas(operation?: SettledOperation, keepBins?: boolean): void;
  publishCount(operation?: SettledOperation): void;
  resetState(config: ConfigHeatmap): void;
  loadSavedConfig(): SavedConfig | null;
  saveConfig(): void;
  flush(): void;
  clearSavedConfig(): void;
  clearLayerState(): void;
  syncSourceMeta(): void;
  applySavedConfig(saved: SavedConfig): void;
}

/** Object.assign is retained ONLY as the pre-split runtime shape. Batch B replaces it with explicit composition. */
const surfaceMethods = {
  initPersistence(this: HeatmapManager): void {
    return initMethods.initPersistence(this);
  },
  initStyleDelegation(this: HeatmapManager): StyleDefaults {
    return initMethods.initStyleDelegation(this);
  },
  initOverlay(this: HeatmapManager, defaults: StyleDefaults): void {
    return initMethods.initOverlay(this, defaults);
  },
  initEventSubscriptions(this: HeatmapManager): void {
    return initMethods.initEventSubscriptions(this);
  },
  initCaches(this: HeatmapManager): void {
    return initMethods.initCaches(this);
  },
  initFilterHost(this: HeatmapManager): void {
    return initMethods.initFilterHost(this);
  },
  bindMapEvents(this: HeatmapManager): void {
    return lifecycleMethods.bindMapEvents(this);
  },
  onBeforeExport(this: HeatmapManager): void {
    return lifecycleMethods.onBeforeExport(this);
  },
  onAfterExport(this: HeatmapManager): void {
    return lifecycleMethods.onAfterExport(this);
  },
  redrawHeatmap(this: HeatmapManager): void {
    return canvasMethods.redrawHeatmap(this);
  },
  drawHexagon(
    this: HeatmapManager,
    ctx: CanvasRenderingContext2D,
    feat: HexFeature,
  ): void {
    return canvasMethods.drawHexagon(this, ctx, feat);
  },
  resolveLabelStyle(this: HeatmapManager): CanvasLabelStyle {
    return canvasMethods.resolveLabelStyle(this);
  },
  drawHexLabel(
    this: HeatmapManager,
    ctx: CanvasRenderingContext2D,
    feat: HexFeature,
    style: CanvasLabelStyle,
  ): void {
    return canvasMethods.drawHexLabel(this, ctx, feat, style);
  },
  computeBounds(this: HeatmapManager): L.LatLngBounds | null {
    return extractMethods.computeBounds(this);
  },
  scanMapLayers(this: HeatmapManager): void {
    return extractMethods.scanMapLayers(this);
  },
  resolveDeclaredLayer(this: HeatmapManager): string | null {
    return extractMethods.resolveDeclaredLayer(this);
  },
  resolveEffectiveField(this: HeatmapManager, fields: readonly string[]): string {
    return extractMethods.resolveEffectiveField(this, fields);
  },
  effectiveField(this: HeatmapManager): string {
    return extractMethods.effectiveField(this);
  },
  setAvailableFields(this: HeatmapManager, fields: readonly string[]): string {
    return extractMethods.setAvailableFields(this, fields);
  },
  invalidateEffectiveField(this: HeatmapManager): void {
    return extractMethods.invalidateEffectiveField(this);
  },
  warnDeclaration(this: HeatmapManager, kind: "layer" | "field", name: string): void {
    return extractMethods.warnDeclaration(this, kind, name);
  },
  collectFields(this: HeatmapManager, layers: Array<{ id: string }>): string[] {
    return extractMethods.collectFields(this, layers);
  },
  getPointValue(this: HeatmapManager, marker: L.Marker | L.CircleMarker): number {
    return extractMethods.getPointValue(this, marker);
  },
  getSelectedPoints(this: HeatmapManager): SelectedPoint[] {
    return extractMethods.getSelectedPoints(this);
  },
  ensureFilterHost(this: HeatmapManager, sourceId: string): void {
    return filterMethods.ensureFilterHost(this, sourceId);
  },
  unregisterFilterHosts(this: HeatmapManager): void {
    return filterMethods.unregisterFilterHosts(this);
  },
  syncFilterField(this: HeatmapManager): void {
    return filterMethods.syncFilterField(this);
  },
  getFilterModel(this: HeatmapManager): LayerFilterModel | null {
    return filterMethods.getFilterModel(this);
  },
  setFilter(this: HeatmapManager, filter: LayerFilter | undefined): void {
    return filterMethods.setFilter(this, filter);
  },
  queueFilter(this: HeatmapManager, filter: LayerFilter | undefined): void {
    return filterMethods.queueFilter(this, filter);
  },
  flushFilterFrame(this: HeatmapManager): void {
    return filterMethods.flushFilterFrame(this);
  },
  disposeFilterFrame(this: HeatmapManager): void {
    return filterMethods.disposeFilterFrame(this);
  },
  warnDeclaredFilter(this: HeatmapManager, reason: string): void {
    return filterMethods.warnDeclaredFilter(this, reason);
  },
  seedDeclaredFilter(this: HeatmapManager): void {
    return filterMethods.seedDeclaredFilter(this);
  },
  revalidateFilter(this: HeatmapManager): boolean {
    return filterMethods.revalidateFilter(this);
  },
  renderHexagons(
    this: HeatmapManager,
    operation?: SettledOperation,
    contentChanged?: boolean,
  ): void {
    return canvasMethods.renderHexagons(this, operation, contentChanged);
  },
  aggregateData(
    this: HeatmapManager,
    pts: SelectedPoint[],
    res: number,
    include?: Set<number>,
    precomputedBins?: Map<string, number[]>,
    onEmpty?: () => void,
  ): AggregatedData | null {
    return canvasMethods.aggregateData(
      this,
      pts,
      res,
      include,
      precomputedBins,
      onEmpty,
    );
  },
  buildFeatures(this: HeatmapManager, agg: AggregatedData): HexFeature[] {
    return canvasMethods.buildFeatures(this, agg);
  },
  renderFeatures(
    this: HeatmapManager,
    features: HexFeature[],
    operation?: SettledOperation,
  ): void {
    return canvasMethods.renderFeatures(this, features, operation);
  },
  clearHeatmapCanvas(
    this: HeatmapManager,
    operation?: SettledOperation,
    keepBins?: boolean,
  ): void {
    return canvasMethods.clearHeatmapCanvas(this, operation, keepBins);
  },
  publishCount(this: HeatmapManager, operation?: SettledOperation): void {
    return canvasMethods.publishCount(this, operation);
  },
  resetState(this: HeatmapManager, config: ConfigHeatmap): void {
    return stateMethods.resetState(this, config);
  },
  loadSavedConfig(this: HeatmapManager): SavedConfig | null {
    return stateMethods.loadSavedConfig(this);
  },
  saveConfig(this: HeatmapManager): void {
    return stateMethods.saveConfig(this);
  },
  flush(this: HeatmapManager): void {
    return stateMethods.flush(this);
  },
  clearSavedConfig(this: HeatmapManager): void {
    return stateMethods.clearSavedConfig(this);
  },
  clearLayerState(this: HeatmapManager): void {
    return stateMethods.clearLayerState(this);
  },
  syncSourceMeta(this: HeatmapManager): void {
    return stateMethods.syncSourceMeta(this);
  },
  applySavedConfig(this: HeatmapManager, saved: SavedConfig): void {
    return stateMethods.applySavedConfig(this, saved);
  },
};

Object.assign(HeatmapManager.prototype, surfaceMethods);

export type { HeatmapManagerSurface };
export { surfaceMethods };
