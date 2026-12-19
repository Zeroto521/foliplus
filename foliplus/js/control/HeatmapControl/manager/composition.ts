// control/HeatmapControl/manager/composition — binds the mixin function tables to one host.
// The manager assembles these parts once and its explicit methods delegate here;
// bodies stay in render/*.ts, scan/*.ts and manager/state.ts so there is one
// source for each behavior. This module replaces the pre-split prototype table:
// every method is an explicit arrow over the host, never an Object.assign.
import { canvasMethods } from "../render/canvas.js";
import { initMethods } from "../render/init.js";
import { lifecycleMethods } from "../render/lifecycle.js";
import { extractMethods } from "../scan/extract.js";
import { filterMethods } from "../scan/filter.js";
import type {
  AggregatedData,
  HeatmapPoint,
  HexFeature,
  SavedConfig,
  SelectedPoint,
  StyleDefaults,
} from "../type.js";
import type { HeatmapManager } from "./core.js";
import { stateMethods } from "./state.js";
import type { FilterResetScope, HeatmapHost } from "./type.js";
import type { SettledOperation } from "#core/event/index.js";
import type { LayerFilter } from "#core/layer/index.js";
import type { ConfigHeatmap } from "#foliplus/config-schema.js";
import type { CanvasLabelStyle } from "#ui/index.js";

const createHeatmapInit = (host: HeatmapHost) => ({
  initCaches: () => initMethods.initCaches(host),
  initEventSubscriptions: () => initMethods.initEventSubscriptions(host),
  initFilterHost: () => initMethods.initFilterHost(host),
  initOverlay: (defaults: StyleDefaults) => initMethods.initOverlay(host, defaults),
  initPersistence: () => initMethods.initPersistence(host),
  initStyleDelegation: () => initMethods.initStyleDelegation(host),
});

const createHeatmapLifecycle = (host: HeatmapHost) => ({
  bindMapEvents: () => lifecycleMethods.bindMapEvents(host),
  onAfterExport: () => lifecycleMethods.onAfterExport(host),
  onBeforeExport: () => lifecycleMethods.onBeforeExport(host),
});

const createHeatmapCanvas = (host: HeatmapManager) => ({
  renderHexagons: (operation?: SettledOperation, contentChanged?: boolean) =>
    canvasMethods.renderHexagons(host, operation, contentChanged),
  redrawHeatmap: () => canvasMethods.redrawHeatmap(host),
  clearHeatmapCanvas: (operation?: SettledOperation, keepBins?: boolean) =>
    canvasMethods.clearHeatmapCanvas(host, operation, keepBins),
  aggregateData: (
    pts: SelectedPoint[],
    res: number,
    include?: Set<number>,
    precomputedBins?: Map<string, number[]>,
    onEmpty?: () => void,
  ) => canvasMethods.aggregateData(host, pts, res, include, precomputedBins, onEmpty),
  publishCount: (operation?: SettledOperation) =>
    canvasMethods.publishCount(host, operation),
  renderFeatures: (features: HexFeature[], operation?: SettledOperation) =>
    canvasMethods.renderFeatures(host, features, operation),
  resolveLabelStyle: () => canvasMethods.resolveLabelStyle(host),
  drawHexLabel: (
    ctx: CanvasRenderingContext2D,
    feat: HexFeature,
    style: CanvasLabelStyle,
  ) => canvasMethods.drawHexLabel(host, ctx, feat, style),
  drawHexagon: (ctx: CanvasRenderingContext2D, feat: HexFeature) =>
    canvasMethods.drawHexagon(host, ctx, feat),
  buildFeatures: (agg: AggregatedData) => canvasMethods.buildFeatures(host, agg),
});

const createHeatmapExtract = (host: HeatmapManager) => ({
  scanMapLayers: () => extractMethods.scanMapLayers(host),
  collectFields: (layers: Array<{ id: string }>) =>
    extractMethods.collectFields(host, layers),
  getSelectedPoints: () => extractMethods.getSelectedPoints(host),
  getPointValue: (feature: HeatmapPoint) => extractMethods.getPointValue(host, feature),
  computeBounds: () => extractMethods.computeBounds(host),
  resolveDeclaredLayer: () => extractMethods.resolveDeclaredLayer(host),
  resolveEffectiveField: (fields: readonly string[]) =>
    extractMethods.resolveEffectiveField(host, fields),
  effectiveField: () => extractMethods.effectiveField(host),
  setAvailableFields: (fields: readonly string[]) =>
    extractMethods.setAvailableFields(host, fields),
  invalidateEffectiveField: () => extractMethods.invalidateEffectiveField(host),
  warnDeclaration: (kind: "layer" | "field", name: string) =>
    extractMethods.warnDeclaration(host, kind, name),
});

const createHeatmapFilter = (host: HeatmapManager) => ({
  ensureFilterHost: (sourceId: string) =>
    filterMethods.ensureFilterHost(host, sourceId),
  unregisterFilterHosts: () => filterMethods.unregisterFilterHosts(host),
  syncFilterField: () => filterMethods.syncFilterField(host),
  getFilterModel: () => filterMethods.getFilterModel(host),
  setFilter: (filter: LayerFilter | undefined) => filterMethods.setFilter(host, filter),
  queueFilter: (filter: LayerFilter | undefined) =>
    filterMethods.queueFilter(host, filter),
  flushFilterFrame: () => filterMethods.flushFilterFrame(host),
  disposeFilterFrame: () => filterMethods.disposeFilterFrame(host),
  warnDeclaredFilter: (reason: string) =>
    filterMethods.warnDeclaredFilter(host, reason),
  seedDeclaredFilter: () => filterMethods.seedDeclaredFilter(host),
  revalidateFilter: () => filterMethods.revalidateFilter(host),
});

const createHeatmapState = (host: HeatmapManager) => ({
  resetState: (config: ConfigHeatmap, scope?: FilterResetScope) =>
    stateMethods.resetState(host, config, scope),
  loadSavedConfig: () => stateMethods.loadSavedConfig(host),
  saveConfig: () => stateMethods.saveConfig(host),
  flush: () => stateMethods.flush(host),
  clearSavedConfig: () => stateMethods.clearSavedConfig(host),
  disposePersistence: () => stateMethods.disposePersistence(host),
  clearLayerState: () => stateMethods.clearLayerState(host),
  syncSourceMeta: () => stateMethods.syncSourceMeta(host),
  applySavedConfig: (saved: SavedConfig) => stateMethods.applySavedConfig(host, saved),
});

export {
  createHeatmapCanvas,
  createHeatmapExtract,
  createHeatmapFilter,
  createHeatmapInit,
  createHeatmapLifecycle,
  createHeatmapState,
};
