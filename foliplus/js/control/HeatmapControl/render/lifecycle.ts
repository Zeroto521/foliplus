// control/HeatmapControl/render/lifecycle — arrow functions that take the manager as their first argument.
import * as CONST from "../const.js";
import type { HeatmapHost } from "../manager/type.js";
import { rebuildLayerDropdown, resetPanel } from "../ui/index.js";
import {
  EVENTS,
  LISTENER_PHASE,
  SettledOperation,
  VIEW_CHANGE_HINT_KIND,
} from "#core/event/index.js";
import { LAYER_COMMAND, NO_FEATURE_TREE_KINDS } from "#core/layer/index.js";
import { bindMapSync } from "#core/leaflet/index.js";
import { debounce } from "#platform/debounce.js";

// HeatmapManager's prototype methods delegate to them, so instance spies stay interceptable.

const bindMapEvents = (m: HeatmapHost) => {
  // Hide canvas during zoom to avoid flicker, RAF-throttled redraw during pan.
  // zoomend triggers full re-render (renderHexagons) via separate handler
  // because it needs debounced H3 hexbin recalculation, not just cache redraw.
  m.mapCleanup = bindMapSync({
    map: m.map,
    hideEvents: ["zoomstart"],
    showEvents: ["zoomend"],
    onMove: () => {
      if (m.overlay.canvas && m.cache.features) m.redrawHeatmap();
    },
    // Anti-flicker: the painted bitmap is borrowed away for the zoom and
    // handed back on zoomend. This rides the element's own `visibility`
    // style, NOT the HIDDEN class: that class is the LayerControl intent
    // channel (the executor is its single writer), and a temp-hide that
    // stamped it cannot tell "user hid it" apart from "zoom hid it" at
    // restore time.
    onHide: () => {
      const el = m.overlay.canvas;
      if (el) el.style.visibility = "hidden";
    },
    onShow: () => {
      const el = m.overlay.canvas;
      if (el) el.style.visibility = "";
    },
  });

  m.onZoomEnd = debounce(() => {
    if (m.selectedLayerId) {
      m.renderHexagons();
      // Safety clear in case a rebuild swapped the canvas between the
      // immediate handler and this debounced one; the style write is
      // idempotent and never touches the HIDDEN class.
      const el = m.overlay.canvas;
      if (el) el.style.visibility = "";
    }
  }, CONST.TIMING.ZOOM_DEBOUNCE);
  m.map.on("zoomend", m.onZoomEnd);

  m.onLayerChange = debounce(() => {
    m.cache.points = null;
    m.cache.agg = null;
    m.cache.bins = null;
    m.cache.snapshot = null;
    m.cache.snapshotLayerId = null;
    m.scanMapLayers();
    // A deleted source has to take its derived view with it. The heatmap
    // draws another layer's points, so unregistering that layer must drop
    // the selection and wipe the canvas in this pass — a clear deferred to
    // the next zoom leaves the old render painted until something
    // re-aggregates. Deliberately outside `if (m.ui)`: the canvas is map
    // state, and a map can lose a source layer before (or without) a panel.
    if (m.selectedLayerId && !m.pointLayers.some(p => p.id === m.selectedLayerId)) {
      const departed = m.selectedLayerId;
      // Whether the departed source carried a filter still gates the local
      // config save; the notification itself is the core runtime's.
      const slot = m.layerApi.getFilterSlot(m.layerId, departed);
      const hadFilter = slot !== null && (slot.intentOwned || slot.value !== undefined);
      m.selectedLayerId = null;
      m.layerApi.dispatch({
        kind: LAYER_COMMAND.FILTER_DROP,
        id: m.layerId,
        source: departed,
      });
      if (hadFilter) m.saveConfig();
      // The filter notification is the core runtime's (the drop above); this
      // operation only settles the canvas clear.
      const operation = new SettledOperation(m.events);
      m.clearHeatmapCanvas(operation);
      operation.throwIfFailed();
    }
    if (m.ui) rebuildLayerDropdown(m.ui);
  }, CONST.TIMING.LAYER_SCAN_DEBOUNCE);
  // Subscribe to the semantic map-presence events instead of raw Leaflet
  // layeradd/layerremove — the core change channel emits
  // EVENTS.LAYER_MEMBERSHIP_CHANGED on register/unregister/re-attach and
  // EVENTS.LAYER_SHOWN_CHANGED on an effective shown flip, so unrelated map
  // activity is filtered out and callback-only registrations (no map.addLayer)
  // are covered too. The payload carries the changed layer's kind, so a layer
  // that cannot hold point markers is dropped without a map walk: a tile
  // basemap, a solid color face, and a self-drawn canvas all come back
  // "base"/null from getLayerType, so scanMapLayers would have filtered them
  // out and the source list would come out identical.
  // The kind vocabulary is derived from the set that consumes it, so this
  // file names no internal model type of its own.
  type MapPresenceKind = Parameters<typeof NO_FEATURE_TREE_KINDS.has>[0];
  const onLayerChange = (payload: { kind: MapPresenceKind } | undefined): void => {
    // Guard: third-party or historical bare emit (no payload).
    // All product emit sites carry {id, kind} — a missing payload here
    // means an external caller fired the event without the contract.
    // Fallback: treat as a full layer change and rescan.
    if (!payload) {
      m.onLayerChange();
      return;
    }
    const { kind } = payload;
    if (NO_FEATURE_TREE_KINDS.has(kind)) return;
    m.onLayerChange();
  };
  const offShown = m.events.on(EVENTS.LAYER_SHOWN_CHANGED, onLayerChange);
  const offMembership = m.events.on(EVENTS.LAYER_MEMBERSHIP_CHANGED, onLayerChange);
  m.removeLayerChangeListener = () => {
    offShown();
    offMembership();
  };
  // Runtime content changes on a registered source (`createLayers`
  // addLayer/removeLayer/clearLayers) publish LAYER_CONTENT_CHANGED, not
  // LAYER_SHOWN_CHANGED: membership is unchanged, only the data moved. The heatmap
  // draws that data, so the selected source's signal has to invalidate the
  // extraction/snapshot/bins pipeline — without it the next render keeps
  // painting the old snapshot. Filter `m.layerId` out: this manager reports
  // the same event for its own output row when its feature set changes, and
  // consuming it would make that report self-trigger.
  m.onSourceContentChange = debounce(() => {
    if (!m.selectedLayerId) return;
    // A clearLayers retires the source: the registry no longer carries the
    // id, and the onLayerChange departed branch owns the single
    // notification (it drops the record and emits exactly once). Rendering
    // here would revalidate + emit a second time — the double notify this
    // guard removes. addLayer/removeLayer keep the row registered, so they
    // still flow through this content render. The lightweight LayerApi stub
    // has no registry to consult (no registered owner), so it always renders —
    // the stub has no departure semantics to coordinate with.
    // Membership is read from the published View, never from the registry.
    // The host's LayerApi, bound once during init (render/init.ts
    // initFilterHost, before these listeners): the global `map` is not this
    // manager's map in every integration (ESM, SSR, a page with a second map),
    // so reading it here could throw or consult a foreign registry.
    const api = m.layerApi;
    const stillRegistered =
      !api.isLayerControlMounted ||
      api.view?.().rows.some(row => row.id === m.selectedLayerId) === true;
    if (!stillRegistered) return;
    const operation = new SettledOperation(m.events);
    m.renderHexagons(operation, true);
    operation.throwIfFailed();
  }, CONST.TIMING.LAYER_SCAN_DEBOUNCE);
  m.removeContentChangeListener = m.events.on(
    EVENTS.LAYER_CONTENT_CHANGED,
    payload => {
      const { id } = payload;
      if (!id || id === m.layerId) return;
      if (id !== m.selectedLayerId) return;
      // Drop the caches synchronously: the panel's provider read between
      // this signal and the debounced repaint must not answer from the old
      // snapshot. `getSelectedPoints` rebuilds from the live layer walk.
      m.cache.points = null;
      m.cache.agg = null;
      m.cache.bins = null;
      m.cache.snapshot = null;
      m.cache.snapshotLayerId = null;
      m.onSourceContentChange();
    },
    LISTENER_PHASE.INTERNAL,
  );
  // View-only changes (order, visibility, folder placement) do not emit
  // LAYER_SHOWN_CHANGED / LAYER_MEMBERSHIP_CHANGED, but they do move the
  // source list this manager scans. The
  // payload version is the one dedupe key: a version already consumed by
  // scanMapLayers needs no rescan, and a hint set naming only this manager's
  // own canvas is self-noise from registration/repaint. The debounced
  // onLayerChange coalesces repeats with the map-presence path.
  m.removeViewChangeListener = m.events.on(
    EVENTS.LAYER_VIEW_CHANGED,
    payload => {
      if (!payload || m.viewVersion === payload.version) return;
      // Only a change that names another layer can alter the source list.
      // The manager's own canvas (unregister/repaint) and view-only or
      // aggregate churn are self-noise: rescanning there would rebuild the
      // dropdown and re-render a canvas the user just cleared.
      const sourceChange = payload.changes.some(
        hint =>
          hint.key &&
          hint.key !== m.layerId &&
          hint.kind !== VIEW_CHANGE_HINT_KIND.VIEW &&
          hint.kind !== VIEW_CHANGE_HINT_KIND.AGGREGATE,
      );
      m.viewVersion = payload.version;
      // A cleared canvas has no content to refresh: rebuilding the dropdown
      // would draw once more from the cached-null path and bring back the
      // features the user just cleared. Membership changes still arrive on
      // the map-presence path, so skipping here does not drop a departure.
      if (!sourceChange || m.cache.features === null) return;
      m.onLayerChange();
    },
    LISTENER_PHASE.INTERNAL,
  );
  // LayerControl's deleteLayer emits LAYER_DELETED for component-owned layers
  // instead of retiring the id in removedIds, so the heatmap can clear its
  // data and stay registerable for the next source pick. The clear resets
  // the panel to its initial state (the panel's Clear button is the same
  // operation), then persists the now-empty selection: a record with
  // layerId: null consumes the one-shot auto-select guard, so a reload does
  // not re-render the very heatmap the user just deleted. Persisting rather
  // than clearing the record is what makes this stick — dropping it would
  // make the store look like a first open and let the single-layer
  // auto-select fire again.
  m.removeLayerDeletedListener = m.events.on(
    EVENTS.LAYER_DELETED,
    ({ id }) => {
      if (id !== m.layerId) return;
      if (m.ui) {
        // A layer delete, not the panel's Clear: every source on it goes.
        resetPanel(m.ui, "all");
      } else {
        // No panel (control removed, or never built): reset state and wipe the
        // canvas directly so a re-add does not render the stale selection.
        m.resetState(m.config, "all");
        m.clearHeatmapCanvas();
        m.syncSourceMeta();
      }
      m.saveConfig();
    },
    LISTENER_PHASE.INTERNAL,
  );
};

/** Drop out of export clip mode: redraw with the full feature set. */
const onExportStarted = (m: HeatmapHost) => {
  m.state.renderScope = CONST.RENDER_SCOPE.ALL;
  m.redrawHeatmap();
};

/** Restore normal clip mode after export capture. */
const onExportFinished = (m: HeatmapHost) => {
  m.state.renderScope = CONST.RENDER_SCOPE.BOUNDS;
  m.redrawHeatmap();
};

const LIFECYCLE_METHODS = {
  bindMapEvents,
  onExportStarted,
  onExportFinished,
};

export { LIFECYCLE_METHODS };
