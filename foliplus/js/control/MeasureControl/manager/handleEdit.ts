// control/MeasureControl/manager/handleEdit — edit-overlay methods; take the host as their first argument.
import * as CONST from "../const.js";
import * as CoordReadout from "../coordReadout.js";
import type { MeasureHost } from "./host.js";
import { EVENTS, type EventHandler } from "#core/event/index.js";
import { isLayerInPanes } from "#core/layer/index.js";
import { adjustPanelZIndex } from "#core/leaflet/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import { finalize, finalizeEach } from "#platform/finalize.js";
import { PANEL_CLASS } from "#ui/index.js";

const ANON_HANDLE = " anon-edit-handle";
const skipMeasureLayers = isLayerInPanes([
  CONST.PANES.GRAPH,
  CONST.PANES.NODE,
  CONST.PANES.LABEL,
]);

interface EditHandle {
  dispose: () => void;
  closeOverlay: () => void;
  toggleDrag: (enabled: boolean) => void;
}

const handleFor = function (host: MeasureHost, id: string): EditHandle {
  let handle = host.editHandles.get(id);
  if (!handle) {
    // Mutable slot defaults: each method is overwritten by the registration
    // that owns it, so an unregistered slot is a no-op rather than a throw.
    /* eslint-disable @typescript-eslint/no-empty-function -- slot defaults, overwritten by their registration */
    handle = {
      dispose: () => {},
      closeOverlay: () => {},
      toggleDrag: () => {},
    };
    /* eslint-enable @typescript-eslint/no-empty-function */
    host.editHandles.set(id, handle);
  }
  return handle;
};

const disposeAllHandles = function (host: MeasureHost) {
  const handles = [...host.editHandles.entries()];
  finalizeEach(
    handles,
    ([, handle]) => handle.dispose(),
    ([key]) => `handle:${key}`,
    failure =>
      host.log.warn(`disposeAllHandles step "${failure.name}" threw`, failure.error),
  );
  host.editHandles.clear();
};

const registerEditOverlayCloser = function (
  host: MeasureHost,
  close: () => void,
  id?: string,
): () => void {
  const key = id ?? ANON_HANDLE;
  host.handleFor(key).closeOverlay = close;
  return () => host.editHandles.delete(key);
};

const buildCoordReadout = function (host: MeasureHost): HTMLElement {
  return CoordReadout.buildCoordReadout(host);
};

const showCoordReadout = function (host: MeasureHost): void {
  return CoordReadout.showCoordReadout(host);
};

const hideCoordReadout = function (host: MeasureHost): void {
  return CoordReadout.hideCoordReadout(host);
};

const closeOtherEditOverlays = function (host: MeasureHost, exceptId: string) {
  host.editHandles.forEach((h, id) => {
    if (id !== exceptId) h.closeOverlay();
  });
};

const registerEditDragToggle = function (
  host: MeasureHost,
  toggle: (enabled: boolean) => void,
  id?: string,
): () => void {
  const key = id ?? ANON_HANDLE;
  host.handleFor(key).toggleDrag = toggle;
  return () => host.editHandles.delete(key);
};

const registerFinalized = function (
  host: MeasureHost,
  cleanup: () => void,
  id?: string,
): () => void {
  const key = id ?? ANON_HANDLE;
  host.handleFor(key).dispose = cleanup;
  return () => host.editHandles.delete(key);
};

const applyEditMode = function (host: MeasureHost, on: boolean) {
  if (host.isEditMode === on) return;
  host.isEditMode = on;
  // Edit mode owns the map like a drawing mode, but it edits the measurement
  // layers themselves — register it with a skip predicate so data layers are
  // suspended while the measure panes stay interactive.
  host.modes.setMode(
    host.config.name,
    on ? CONST.MEASURE_MODE.EDIT : null,
    on ? skipMeasureLayers : undefined,
  );
  host.map.getContainer().classList.toggle(CONST.CLASSES.EDITING, on);
  host.toolBtns.forEach(btn => {
    if (btn.dataset.mode === CONST.MEASURE_MODE.EDIT) {
      btn.classList.toggle(PANEL_CLASS.ACTIVE, on);
    }
  });
  // Node drag is tied to edit mode (not the overlay): entering edit makes
  // nodes directly draggable, leaving disables them.
  host.editHandles.forEach(h => h.toggleDrag(on));
  if (on) {
    host.map.foliplus!.hint.set(host.config.name, "", host.T("hint_edit"), {
      duration: HINT_DURATION.PERSIST,
    });
    // The readout is live in edit mode too: the operator drags nodes to
    // reshape a measurement and wants to see the coordinate under the cursor
    // while doing it.
    host.showCoordReadout();
  } else {
    host.map.foliplus!.hint.clear(host.config.name);
    host.hideCoordReadout();
    // Close any open overlays so ✕ handles don't linger after leaving edit
    // mode. Keep the handles registered so a later edit session can close
    // them again; each overlay unregisters itself on delete.
    host.editHandles.forEach(h => h.closeOverlay());
  }
};

const clearActiveMode = function (host: MeasureHost) {
  if (host.isEditMode) host.applyEditMode(false);
  host.currentMode = null;
  // Clearing the mode restores map-layer interaction (core/mode lock).
  host.modes.setMode(host.config.name, null);
  host.toolBtns.forEach(btn => btn.classList.remove(PANEL_CLASS.ACTIVE));
  host.map.foliplus!.hint.clear(host.config.name);
  host.map.getContainer().classList.remove(CONST.CLASSES.MEASURING);
  host.cleanMapEvents();
  // Unregister the high-priority Escape so container-bound shortcuts
  // (LayerControl/ExportControl) can respond again.
  host.measureEscapeCleanup?.();
  host.measureEscapeCleanup = undefined;
  // A finalized measurement reports nothing: the chip only ever describes
  // the coordinate under the cursor, which is the transient quantity.
  host.hideCoordReadout();
  // NOTE: the low-priority Escape (interactionCleanup) stays registered for
  // the manager's lifetime (unregistered only in destroy()); it also drives
  // edit-mode Escape, so unregistering here would break Escape after the
  // first measurement.
  // Hand the layer surface back to the factory. The factory's shouldUnregister()
  // is content-driven: it only drops the registration when the surface holds
  // nothing, so a measurement drawn before the Escape keeps its row in the
  // LayerControl panel, while an in-flight drawing (a half-run distance, a mode
  // cancelled before any measurement) loses the empty row. The finalized leaves
  // belong to their measurement's registerItemLayers entry, not to the drawing
  // phase, so the mode's modeCleanup does not strip them and the content survives
  // this unregister. clearLayers (the CLEAR mode, destroy, unload) is the path
  // that removes the content outright.
  host.layers.unregister();
};

const clearTransientState = function (host: MeasureHost) {
  finalize(
    [
      ["clear-layers", () => host.layers.clearLayers()],
      ["clear-active-mode", () => host.clearActiveMode()],
      // Run each handle's dispose to unbind its map-click listener; clearLayers
      // above removed the targets, so dangling listeners would otherwise persist.
      ["dispose-handles", () => host.disposeAllHandles()],
      // Unbinding the map events guarantees no plan fires after the call.
      ["unbind-label-events", () => host.unbindLabelMapEvents()],
      // Collapse the panel after clearing all measurements
      [
        "collapse-panel",
        () => {
          if (!host.ctrl) return;
          host.ctrl.classList.remove(PANEL_CLASS.EXPANDED);
          host.ctrl.classList.add(PANEL_CLASS.COLLAPSED);
          adjustPanelZIndex({ container: host.ctrl, expanded: false });
        },
      ],
    ],
    failure =>
      host.log.warn(`clearTransientState step "${failure.name}" threw`, failure.error),
  );
  // Safety net: each measurement's dispose (run above) drains its labels
  // through the unregister, but clearing the array here is O(1) insurance
  // against a measurement that skips its dispose. It cannot throw, so it is a
  // reset, not a step.
  host.collidableLabels = [];
  host.itemLeaves.clear();
  host.itemVisible.clear();
};

const bindLayerRemoved = function (host: MeasureHost) {
  host.offLayerRemoved = host.events.on(EVENTS.LAYER_REMOVED, ((payload: {
    id?: string;
  }) => {
    if (payload?.id === host.layerId) {
      host.clearActiveMode();
    }
  }) as EventHandler);
};

const bindLayerDeleted = function (host: MeasureHost) {
  host.offLayerDeleted = host.events.on(
    EVENTS.LAYER_DELETED,
    ({ id }) => {
      if (id === host.layerId) host.clearAll();
    },
    "internal",
  );
};

const cleanMapEvents = function (host: MeasureHost) {
  if (host.modeInstance) {
    host.modeInstance.cleanup();
    host.modeInstance = null;
  }
  host.map.foliplus!.hint.clear(host.config.name);
};

const editMethods = {
  handleFor,
  disposeAllHandles,
  registerEditOverlayCloser,
  buildCoordReadout,
  showCoordReadout,
  hideCoordReadout,
  closeOtherEditOverlays,
  registerEditDragToggle,
  registerFinalized,
  applyEditMode,
  clearActiveMode,
  clearTransientState,
  bindLayerRemoved,
  bindLayerDeleted,
  cleanMapEvents,
};

export type { EditHandle };
export { editMethods };
