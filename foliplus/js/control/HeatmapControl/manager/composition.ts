// control/HeatmapControl/manager/composition — binds the mixin function tables to one host.
// The manager assembles these parts once and its explicit methods delegate here;
// bodies stay in render/*.ts, scan/*.ts and manager/state.ts so there is one
// source for each behavior. This module replaces the pre-split prototype table:
// every method is an explicit arrow over the host, never an Object.assign.
import { CANVAS_METHODS } from "../render/canvas.js";
import { INIT_METHODS } from "../render/init.js";
import { LIFECYCLE_METHODS } from "../render/lifecycle.js";
import { EXTRACT_METHODS } from "../scan/extract.js";
import { FILTER_METHODS } from "../scan/filter.js";
import type {
  AggregatedData,
  HeatmapPoint,
  HexFeature,
  SavedConfig,
  SelectedPoint,
  StyleDefaults,
} from "../type.js";
import type { HeatmapManager } from "./core.js";
import { STATE_METHODS } from "./state.js";
import type { FilterResetScope, HeatmapHost } from "./type.js";
import type { SettledOperation } from "#core/event/index.js";
import type { LayerFilter } from "#core/layer/index.js";
import type { ConfigHeatmap } from "#foliplus/config-schema.js";
import type { CanvasLabelStyle } from "#ui/index.js";

const createHeatmapInit = (host: HeatmapHost) => ({
  initCaches: () => INIT_METHODS.initCaches(host),
  initEventSubscriptions: () => INIT_METHODS.initEventSubscriptions(host),
  initFilterHost: () => INIT_METHODS.initFilterHost(host),
  initOverlay: (defaults: StyleDefaults) => INIT_METHODS.initOverlay(host, defaults),
  initPersistence: () => INIT_METHODS.initPersistence(host),
  initStyleDelegation: () => INIT_METHODS.initStyleDelegation(host),
});

const createHeatmapLifecycle = (host: HeatmapHost) => ({
  bindMapEvents: () => LIFECYCLE_METHODS.bindMapEvents(host),
  onExportFinished: () => LIFECYCLE_METHODS.onExportFinished(host),
  onExportStarted: () => LIFECYCLE_METHODS.onExportStarted(host),
});

const createHeatmapCanvas = (host: HeatmapManager) => ({
  renderHexagons: (operation?: SettledOperation, contentChanged?: boolean) =>
    CANVAS_METHODS.renderHexagons(host, operation, contentChanged),
  redrawHeatmap: () => CANVAS_METHODS.redrawHeatmap(host),
  clearHeatmapCanvas: (operation?: SettledOperation, keepBins?: boolean) =>
    CANVAS_METHODS.clearHeatmapCanvas(host, operation, keepBins),
  aggregateData: (
    pts: SelectedPoint[],
    res: number,
    include?: Set<number>,
    precomputedBins?: Map<string, number[]>,
    onEmpty?: () => void,
  ) => CANVAS_METHODS.aggregateData(host, pts, res, include, precomputedBins, onEmpty),
  renderFeatures: (features: HexFeature[], operation?: SettledOperation) =>
    CANVAS_METHODS.renderFeatures(host, features, operation),
  resolveLabelStyle: () => CANVAS_METHODS.resolveLabelStyle(host),
  drawHexLabel: (
    ctx: CanvasRenderingContext2D,
    feat: HexFeature,
    style: CanvasLabelStyle,
    view: string,
  ) => CANVAS_METHODS.drawHexLabel(host, ctx, feat, style, view),
  drawHexagon: (ctx: CanvasRenderingContext2D, feat: HexFeature, view: string) =>
    CANVAS_METHODS.drawHexagon(host, ctx, feat, view),
  buildFeatures: (agg: AggregatedData) => CANVAS_METHODS.buildFeatures(host, agg),
});

const createHeatmapExtract = (host: HeatmapManager) => ({
  scanMapLayers: () => EXTRACT_METHODS.scanMapLayers(host),
  reconcileSelection: () => EXTRACT_METHODS.reconcileSelection(host),
  collectFields: (layers: Array<{ id: string }>) =>
    EXTRACT_METHODS.collectFields(host, layers),
  getSelectedPoints: () => EXTRACT_METHODS.getSelectedPoints(host),
  getPointValue: (feature: HeatmapPoint) =>
    EXTRACT_METHODS.getPointValue(host, feature),
  computeBounds: () => EXTRACT_METHODS.computeBounds(host),
  resolveDeclaredLayer: () => EXTRACT_METHODS.resolveDeclaredLayer(host),
  resolveEffectiveField: (fields: readonly string[]) =>
    EXTRACT_METHODS.resolveEffectiveField(host, fields),
  effectiveField: () => EXTRACT_METHODS.effectiveField(host),
  setAvailableFields: (fields: readonly string[]) =>
    EXTRACT_METHODS.setAvailableFields(host, fields),
  invalidateEffectiveField: () => EXTRACT_METHODS.invalidateEffectiveField(host),
  warnDeclaration: (kind: "layer" | "field", name: string) =>
    EXTRACT_METHODS.warnDeclaration(host, kind, name),
});

const createHeatmapFilter = (host: HeatmapManager) => ({
  ensureFilterHost: (sourceId: string) =>
    FILTER_METHODS.ensureFilterHost(host, sourceId),
  unregisterFilterHosts: () => FILTER_METHODS.unregisterFilterHosts(host),
  syncFilterField: () => FILTER_METHODS.syncFilterField(host),
  getFilterModel: () => FILTER_METHODS.getFilterModel(host),
  setFilter: (filter: LayerFilter | undefined) =>
    FILTER_METHODS.setFilter(host, filter),
  queueFilter: (filter: LayerFilter | undefined) =>
    FILTER_METHODS.queueFilter(host, filter),
  flushFilterFrame: () => FILTER_METHODS.flushFilterFrame(host),
  disposeFilterFrame: () => FILTER_METHODS.disposeFilterFrame(host),
  warnDeclaredFilter: (reason: string) =>
    FILTER_METHODS.warnDeclaredFilter(host, reason),
  seedDeclaredFilter: () => FILTER_METHODS.seedDeclaredFilter(host),
  revalidateFilter: () => FILTER_METHODS.revalidateFilter(host),
});

const createHeatmapState = (host: HeatmapManager) => ({
  resetState: (config: ConfigHeatmap, scope?: FilterResetScope) =>
    STATE_METHODS.resetState(host, config, scope),
  saveConfig: () => STATE_METHODS.saveConfig(host),
  disposePersistence: () => STATE_METHODS.disposePersistence(host),
  clearLayerState: () => STATE_METHODS.clearLayerState(host),
  syncSourceMeta: () => STATE_METHODS.syncSourceMeta(host),
  applySavedConfig: (saved: SavedConfig) => STATE_METHODS.applySavedConfig(host, saved),
});

export {
  createHeatmapCanvas,
  createHeatmapExtract,
  createHeatmapFilter,
  createHeatmapInit,
  createHeatmapLifecycle,
  createHeatmapState,
};
