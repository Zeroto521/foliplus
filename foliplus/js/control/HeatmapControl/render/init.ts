// control/HeatmapControl/render/init — arrow functions that take the manager as their first argument.
import * as SVGs from "../icon.js";
import { saveSavedConfig as saveSavedConfigFn } from "../manager/persistence.js";
import type { HeatmapHost } from "../manager/type.js";
import type { StyleDefaults } from "../type.js";
import {
  EVENTS,
  INTENT_VIA,
  ORIGIN_KIND,
  SettledOperation,
  ensureEvents,
} from "#core/event/index.js";
import {
  FILTER_KIND,
  dropStaleFilter,
  filterStep,
  normalizeFilter,
  pickFilterField,
} from "#core/layer/index.js";
import { isFiniteNumber } from "#core/value/index.js";
import { normalizeHexColor } from "#platform/color.js";
import { NUMBER_FORMAT } from "#platform/format.js";
import { createPersisted } from "#platform/storage.js";
import { clampBorderWeight, clampLabelSize } from "#ui/index.js";

// HeatmapManager's prototype methods delegate to them, so instance spies stay interceptable.

const initPersistence = (m: HeatmapHost) => {
  // Write-through binding: config is durable the moment a UI change lands,
  // so there is nothing to coalesce. Flush on teardown stays idempotent.
  m.persist = createPersisted({
    save: () => saveSavedConfigFn(m),
  });
};

const initStyleDelegation = (m: HeatmapHost) => {
  // Snapshot the Python CONFIG style defaults before any runtime toggle so
  // Reset restores exactly what construction started from (never localStorage).
  const defaultLabelShow = m.labelShow;
  const defaultLabelColor = m.labelColor;
  const defaultLabelSize = m.labelSize;
  const defaultLabelFormat = m.labelFormat;
  const defaultBorderWeight = m.borderWeight;
  const defaultBorderColor = m.borderColor;
  // Style delegation for the layer style drawer. The drawer mirrors every
  // presentation style (labels + hexagon border); aggregation field stays
  // data config on the heatmap panel. Stored on the manager so the drawer
  // dispatches changes through the same setters and refreshes from the same
  // provider.
  m.styleProvider = () => ({
    labelShow: m.labelShow,
    labelColor: m.labelColor,
    labelSize: m.labelSize,
    labelFormat: m.labelFormat,
    borderWeight: m.borderWeight,
    borderColor: m.borderColor,
  });
  m.styleApply = patch => {
    const label = patch.label ?? {};
    const border = patch.border ?? {};
    let showChanged = false;
    let painted = false;
    if (typeof label.show === "boolean") {
      m.labelShow = label.show;
      showChanged = true;
      painted = true;
    }
    if (typeof label.color === "string") {
      m.labelColor = normalizeHexColor(label.color);
      m.cache.labelStyle = null;
      painted = true;
    }
    if (isFiniteNumber(label.size)) {
      m.labelSize = clampLabelSize(label.size);
      m.cache.labelStyle = null;
      painted = true;
    }
    if (label.format !== undefined) {
      // A hand-built patch may still carry a stray value; keep the old setter's
      // fallback instead of persisting a non-format string on the component.
      m.labelFormat =
        typeof label.format === "string" ? label.format : NUMBER_FORMAT.AUTO;
      painted = true;
    }
    if (isFiniteNumber(border.weight)) {
      m.borderWeight = clampBorderWeight(border.weight);
      painted = true;
    }
    if (typeof border.color === "string") {
      m.borderColor = normalizeHexColor(border.color);
      painted = true;
    }
    if (!painted) return false;
    // A show toggle re-aggregates the H3 grid; every other field only repaints
    // from that cached aggregation.
    if (showChanged) m.renderHexagons();
    else m.redrawHeatmap();
    m.saveConfig();
    m.map.foliplus?.LayerAPI?.touchLayer?.(m.layerId);
    // No announcement here: LayerAPI.setLabel/setBorder wrap this hook in the
    // core style funnel, which owns the one LAYER_STYLE_CHANGE (origin from
    // the caller). The component only repaints.
    return true;
  };
  const styleDefaults = {
    labelShow: defaultLabelShow,
    labelColor: defaultLabelColor,
    labelSize: defaultLabelSize,
    labelFormat: defaultLabelFormat,
    borderWeight: defaultBorderWeight,
    borderColor: defaultBorderColor,
  };
  return styleDefaults;
};

const initOverlay = (m: HeatmapHost, defaults: StyleDefaults) => {
  m.overlay = map.foliplus!.LayerAPI!.createCanvas({
    id: m.layerId,
    name: m.T("title"),
    iconSvg: SVGs.ICON_HEXAGON,
    featureCountProvider: () => m.cache.features?.length ?? 0,
    getBounds: () => m.computeBounds(),
    // Shared with the registry — syncSourceMeta mutates it in place so the
    // attrs panel always reads the latest source layer / field.
    meta: m.sourceMeta,
    styleProvider: m.styleProvider,
    styleApply: m.styleApply,
    // Filter capability: this manager is the filter's
    // owner; the LayerControl panel reads and writes through these.
    // Bound methods: the capability functions are the manager methods
    // themselves, so the two call sites stay covered and there is no
    // per-manager closure pair in the bundle.
    filterProvider: m.getFilterModel.bind(m),
    filterSetter: m.queueFilter.bind(m),
    // Snapshot taken at construction — Reset restores this, never the
    // live toggle or the localStorage-persisted config.
    styleDefaultsProvider: () => ({
      labelShow: defaults.labelShow,
      labelColor: defaults.labelColor,
      labelSize: defaults.labelSize,
      labelFormat: defaults.labelFormat,
      borderWeight: defaults.borderWeight,
      borderColor: defaults.borderColor,
    }),
    // R11 dual path (`opacityBake: "redraw"` — the default): the slider
    // commit keeps CSS `opacity` for live feedback and does NOT force a
    // full hexagon redraw (measured 8ms warm / 30-320ms under load on a
    // stub ctx @5k, over a 16ms frame). The bake lands on the next
    // pan/zoom redraw: draws read `getLayerAlpha`, and `redrawHeatmap`
    // drops the CSS so the two carriers never compound.
    opacityBake: "redraw",
    // The author's folder declaration (CONFIG.folder) reaches the registry
    // so the controller seeds the layout from it on registration.
    folder: typeof CONFIG.folder === "string" ? CONFIG.folder : null,
    onOpacity: () => {
      // Opacity-change repaint: drop the slider's CSS carrier first so
      // drawHexagon bakes layerAlpha into pixels and the two never compound.
      if (m.overlay.canvas) m.overlay.canvas.style.opacity = "";
      m.redrawHeatmap();
    },
  });
};

const initEventSubscriptions = (m: HeatmapHost) => {
  // ExportControl publishes BEFORE/AFTER_EXPORT to request a full-resolution
  // capture pass: un-clip the render (state.renderAll) so out-of-bounds hexes
  // recompute, then clip again afterwards.  Named methods rather than
  // arrow literals so the two unsubs stay bound to stable identities and
  // removeExportListener below can release both as one pair.
  m.events = ensureEvents(m.map);
  m.removeExportListener = (() => {
    const unsubs = [
      m.events.on(EVENTS.BEFORE_EXPORT, () => m.onBeforeExport()),
      m.events.on(EVENTS.AFTER_EXPORT, () => m.onAfterExport()),
    ];
    return () => unsubs.forEach(unsub => unsub());
  })();
};

const initCaches = (m: HeatmapHost) => {
  m.ui = null;
  m.cache.points = null;
  m.cache.features = null;
  m.cache.bins = null;
  m.cache.agg = null;
  m.cache.labelStyle = null;
  m.cache.snapshot = null;
  m.cache.snapshotLayerId = null;
};

const initFilterHost = (m: HeatmapHost) => {
  m.layerApi = m.map.foliplus!.LayerAPI!;
  m.filterHostDisposers = new Map();
  // One host for every source this heatmap touches: the variant bits
  // (normalize/apply/dimensions/counts) read the CURRENT selection at
  // call time, so a single host object is registered under every source
  // name — the store looks it up by (m.layerId, sourceId), and a
  // source is only ever written while it is the selected one (the panel
  // edits the selected row). The store owns the orchestration (normalize
  // → compare → commit → apply → publish) and the persistence; the host
  // owns only the Heatmap's domain. The render-coupled publish
  // (SettledOperation → renderHexagons → LAYER_FILTER_CHANGE →
  // throwIfFailed) is the host's `apply`: the store calls it after
  // committing, exactly where the old setFilter ran the render tail.
  m.filterHost = {
    normalize: filter => {
      // The snapshot is the validation baseline — build it here, cached
      // after the first call, so the steady path is free.
      m.getSelectedPoints();
      return normalizeFilter(filter, m.cache.snapshot);
    },
    // The filter is part of the agg key — drop the agg cache here, before the
    // store's one commit applies the new filter. cache.points and cache.bins
    // survive: filtering changes neither geometry nor point identity, so the
    // bins are reused and no h3 call runs.
    invalidate: () => {
      m.cache.agg = null;
    },
    apply: () => {
      const operation = new SettledOperation(m.events);
      m.renderHexagons(operation);
      operation.emit(
        EVENTS.LAYER_FILTER_CHANGE,
        { id: m.layerId },
        { kind: ORIGIN_KIND.INTENT, via: INTENT_VIA.PANEL },
      );
      operation.throwIfFailed();
    },
    dimensions: () => {
      const snapshot = m.cache.snapshot;
      const field = pickFilterField(snapshot, m.effectiveField());
      const range = snapshot!.ranges[field];
      return [{ kind: FILTER_KIND.RANGE, field, range, step: filterStep(range) }];
    },
    // The filtered unit is the heatmap's own output — hex cells, not source
    // points: a filter that drops points inside a cell keeps the cell. The
    // bins cache is the unfiltered cell set; the drawn features are what the
    // committed filter kept.
    counts: () => ({
      kept: m.cache.features?.length ?? 0,
      total: m.cache.bins?.bins.size ?? 0,
    }),
    // One revalidation rule for both triggers (field change and snapshot
    // rebuild): a filter bound to a stale effective field is dropped, and a
    // surviving range is clamped to the fresh snapshot.
    revalidate: current => {
      const field = pickFilterField(m.cache.snapshot, m.effectiveField());
      const kept = dropStaleFilter(current, field);
      if (!kept) return undefined;
      return normalizeFilter(kept, m.cache.snapshot);
    },
  };
};

const initMethods = {
  initCaches,
  initEventSubscriptions,
  initFilterHost,
  initOverlay,
  initPersistence,
  initStyleDelegation,
};

export { initMethods };
