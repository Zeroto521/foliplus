// control/HeatmapControl/render/canvas — arrow functions that take the manager as their first argument.
import { RENDER_SCOPE } from "../const.js";
import type { HeatmapManager } from "../manager/index.js";
import {
  aggregateData as aggregateDataFn,
  binPoints as binPointsFn,
  buildFeatures as buildFeaturesFn,
  getH3Res,
} from "../scan/data.js";
import type { AggregatedData, HexFeature, SelectedPoint } from "../type.js";
import {
  drawHexLabel as drawHexLabelFn,
  drawHexagon as drawHexagonFn,
  projectionKey,
  resolveLabelStyle as resolveLabelStyleFn,
} from "./draw.js";
import { EVENTS, EVENT_ORIGIN, SettledOperation } from "#core/event/index.js";
import {
  filterKey,
  getLayerAlpha,
  selectIndices,
  setLayerAlpha,
} from "#core/layer/index.js";
import type { CanvasLabelStyle } from "#ui/index.js";

// HeatmapManager's prototype methods delegate to them, so instance spies stay interceptable.

/** Render the selected source into hexagons.
 *
 *  `operation` is supplied by a wider write (the filter setter, a content
 *  invalidation) that owes a LAYER_FILTER_CHANGED *after* this render. When
 *  given, this method only queues the terminal count signal on it and lets
 *  the caller raise failures once the whole fan-out is done — so a throwing
 *  count consumer cannot interrupt before the filter notification. Without
 *  one, a local operation is created and settled here, preserving the
 *  existing raise-at-the-end-of-render contract.
 *
 */
const renderHexagons = (
  m: HeatmapManager,
  operation?: SettledOperation,
  contentChanged = false,
) => {
  if (!m.map || !m.overlay) return;
  const op = operation ?? new SettledOperation(m.events);
  if (!m.selectedLayerId) {
    m.clearHeatmapCanvas(op);
    if (!operation) op.throwIfFailed();
    return;
  }
  const allPts = m.getSelectedPoints();
  // Content or identity may have moved under the stored filter (source
  // switch, data update) — align it with the fresh snapshot before the
  // include set is computed, and publish once the render has settled.
  const filterRevalidated = m.revalidateFilter();
  const zoom = m.map.getZoom();
  const res = getH3Res(zoom);
  const sourceId = m.selectedLayerId;
  const activeFilter = m.layerApi.getFilterValue(m.layerId, sourceId!) ?? undefined;
  const fKey = filterKey(activeFilter);
  const includeSet = selectIndices(m.cache.snapshot, activeFilter, allPts.length);
  // Bins cache: geometry only, independent of the filter. A filter
  // change reuses the bins and only reruns aggregateBins.
  const binsKey = `${m.selectedLayerId}|${res}`;
  let bins: Map<string, number[]> | undefined;
  if (m.cache.bins?.key === binsKey) {
    bins = m.cache.bins.binMap;
  } else {
    bins = binPointsFn(allPts, res, m.log);
    m.cache.bins = { key: binsKey, binMap: bins };
  }
  // Agg cache: includes the filter key. A filter change invalidates
  // this, but the bins cache above still hits — zero h3 calls.
  const aggKey = `${binsKey}|${m.agg}|${m.effectiveField()}|${m.method}|${m.scheme}|${m.numClasses}|${fKey}`;
  let aggregated: AggregatedData | undefined;
  if (m.cache.agg?.key === aggKey) {
    aggregated = m.cache.agg.data;
  } else {
    aggregated =
      m.aggregateData(allPts, res, includeSet, bins, () =>
        // An empty aggregate (the committed filter kept no cell) clears the
        // canvas but must keep the geometry: the model total is the
        // unfiltered cell count, so the result readout still reads
        // "0 of N". The bins are keyed to the current points, and any
        // content/identity change drops them through
        // onSourceContentChange/onLayerChange.
        m.clearHeatmapCanvas(op, true),
      ) ?? undefined;
    if (aggregated) m.cache.agg = { key: aggKey, data: aggregated };
  }
  if (!aggregated) {
    if (contentChanged && !filterRevalidated) {
      op.emit(EVENTS.LAYER_FILTER_CHANGED, { id: m.layerId }, EVENT_ORIGIN.PANEL);
    }
    if (!operation) op.throwIfFailed();
    return;
  }
  const features = m.buildFeatures(aggregated);
  m.renderFeatures(features, op);
  if (contentChanged && !filterRevalidated) {
    op.emit(EVENTS.LAYER_FILTER_CHANGED, { id: m.layerId }, EVENT_ORIGIN.PANEL);
  }
  if (!operation) op.throwIfFailed();
};

/** Redraw the heatmap canvas from cached features. */
const redrawHeatmap = (m: HeatmapManager) => {
  if (!m.overlay.canvas || !m.cache.features) return;
  // R11 dual-path handoff. Two cases:
  //
  //  1. CSS empty (default, or cleared by `onOpacity`): bake layerAlpha
  //     into the pixel draws — the normal repaint path.
  //
  //  2. CSS set AND layerAlpha ≠ 1: an external writer (LayerControl
  //     replay on reload, or a slider commit still inside its debounce
  //     window) has set both carriers to the same value. Baking
  //     layerAlpha into pixels AND keeping CSS would compound
  //     (0.35 × 0.35). Instead, draw at full strength and let CSS
  //     carry the opacity — visually identical, no double-counting.
  //     Restore layerAlpha after the pass so the next repaint that does
  //     bake (post-debounce `onOpacity`) sees the slider value.
  const ctx = m.overlay.context;
  // No context, no draw pass: return before the opacity handoff below, which
  // would otherwise flatten layerAlpha to 1 (or drop the CSS carrier) and
  // never reach its restore.
  if (!ctx) return;
  const canvas = m.overlay.canvas;
  const layerAlpha = getLayerAlpha(canvas);
  const preserveCss = canvas.style.opacity !== "" && layerAlpha !== 1;
  if (preserveCss) {
    setLayerAlpha(canvas, 1);
  } else {
    canvas.style.opacity = "";
  }
  const container = m.map.getContainer();
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, container.clientWidth, container.clientHeight);

  const labelCfg = m.resolveLabelStyle();
  // One key per redraw: the transform is fixed for the whole pass, so the
  // per-feature projection cache is consulted with the same view every time.
  const view = projectionKey(m.map);
  const bounds = m.state.renderScope === RENDER_SCOPE.ALL ? null : m.map.getBounds();
  const isVisible = (feat: HexFeature) => {
    if (!bounds) return true;
    const pt = feat.properties.centroid;
    return !!pt && bounds.contains(L.latLng(pt[0], pt[1]));
  };

  m.cache.features.forEach(feat => {
    if (!isVisible(feat)) return;
    m.drawHexagon(ctx, feat, view);
    if (m.isLabelShown) m.drawHexLabel(ctx, feat, labelCfg, view);
  });
  if (preserveCss) setLayerAlpha(canvas, layerAlpha);
};

const clearHeatmapCanvas = (
  m: HeatmapManager,
  operation?: SettledOperation,
  keepBins = false,
) => {
  const hadFeatures = m.cache.features !== null;
  m.cache.features = null;
  m.cache.agg = null;
  // keepBins is for the empty-aggregate path only: the drawn features are
  // gone but the cell set is still the unfiltered total the filter model
  // reports. A real teardown (departure, reset, empty selection) drops it.
  if (!keepBins) m.cache.bins = null;
  // cache.snapshot and layerFilters are keyed by source id and survive a
  // canvas clear: switching source (or clearing the canvas on an empty
  // render) must not silently drop another source's committed filter —
  // A → B → A re-selects the same filter the user set. They are wiped
  // with the row itself (resetState / the departing-source branch of
  // onLayerChange), not with every canvas repaint.
  // The row count provider reads cache.features: report the content fact while
  // the id is still registered, then release the surface.
  if (hadFeatures) m.layerApi.notifyDataChanged(m.layerId);
  if (m.overlay) m.overlay.unregister();
  // The panel row is gone and the next draw is new content: drop this id
  // from the stored order so the next registration lands at the top of the
  // overlay stack instead of returning to the slot the user arranged.
  // Without this, insertOverlayAt would find a stored rank and placeBeforeSavedNeighbor
  // would put the redrawn heatmap back where it was, not on top.
  m.map.foliplus?.layerApi?.clearPersisted(m.layerId, "order");
  m.ui?.schemePicker?.close({ restoreFocus: false });
};

const aggregateData = (
  m: HeatmapManager,
  pts: SelectedPoint[],
  res: number,
  include?: Set<number>,
  precomputedBins?: Map<string, number[]>,
  onEmpty?: () => void,
) => {
  return aggregateDataFn(
    pts,
    res,
    m.agg,
    m.numClasses,
    m.method,
    m.scheme,
    onEmpty ?? (() => m.clearHeatmapCanvas()),
    m.log,
    include,
    precomputedBins,
  );
};

const renderFeatures = (
  m: HeatmapManager,
  features: HexFeature[],
  operation?: SettledOperation,
) => {
  if (!features.length) {
    m.clearHeatmapCanvas(operation);
    return;
  }
  m.cache.features = features;
  m.overlay.register();
  m.redrawHeatmap();
  // A new feature set is a content fact (the row count reads it); the canvas
  // repaint above is not. One report per render, coalesced if reentrant.
  m.layerApi.notifyDataChanged(m.layerId);
};

/** Resolve label styling from the shared --foliplus-label-* tokens (cached once). The
 *  values are the same the label canvas reads — both go through
 *  ui/label/canvasLabel — so a hex value and a label render as one
 *  language. */
const resolveLabelStyle = (m: HeatmapManager) => {
  if (m.cache.labelStyle) return m.cache.labelStyle;
  m.cache.labelStyle = resolveLabelStyleFn(m.ui!.ctrl, m.labelSize, m.labelColor);
  return m.cache.labelStyle;
};

/** Draw a formatted value label centered on the hexagon. */
const drawHexLabel = (
  m: HeatmapManager,
  ctx: CanvasRenderingContext2D,
  feat: HexFeature,
  style: CanvasLabelStyle,
  view: string,
) => {
  drawHexLabelFn(ctx, feat, style, m.map, view, m.labelFormat);
};

/** Draw a single hexagon polygon (fill + stroke). */
const drawHexagon = (
  m: HeatmapManager,
  ctx: CanvasRenderingContext2D,
  feat: HexFeature,
  view: string,
) => {
  drawHexagonFn(
    ctx,
    feat,
    m.map,
    view,
    m.borderWeight,
    m.borderColor,
    m.config.fillOpacity,
    m.config.borderOpacity,
  );
};

const buildFeatures = (m: HeatmapManager, agg: AggregatedData) => {
  return buildFeaturesFn(agg, m.log);
};

const CANVAS_METHODS = {
  renderHexagons,
  redrawHeatmap,
  clearHeatmapCanvas,
  aggregateData,
  renderFeatures,
  resolveLabelStyle,
  drawHexLabel,
  drawHexagon,
  buildFeatures,
};

export { CANVAS_METHODS };
