// control/MeasureControl/manager/handleEdit — edit-overlay methods installed on MeasureManager.prototype.
import * as CONST from "../const.js";
import * as CoordReadout from "../coordReadout.js";
import type { MeasureManager } from "./index.js";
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

const handleFor = function (this: MeasureManager, id: string): EditHandle {
  let handle = this.editHandles.get(id);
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
    this.editHandles.set(id, handle);
  }
  return handle;
};

const disposeAllHandles = function (this: MeasureManager) {
  const handles = [...this.editHandles.entries()];
  finalizeEach(
    handles,
    ([, handle]) => handle.dispose(),
    ([key]) => `handle:${key}`,
    failure =>
      this.log.warn(`disposeAllHandles step "${failure.name}" threw`, failure.error),
  );
  this.editHandles.clear();
};

const registerEditOverlayCloser = function (
  this: MeasureManager,
  close: () => void,
  id?: string,
): () => void {
  const key = id ?? ANON_HANDLE;
  this.handleFor(key).closeOverlay = close;
  return () => this.editHandles.delete(key);
};

const buildCoordReadout = function (this: MeasureManager): HTMLElement {
  return CoordReadout.buildCoordReadout(this);
};

const showCoordReadout = function (this: MeasureManager): void {
  return CoordReadout.showCoordReadout(this);
};

const hideCoordReadout = function (this: MeasureManager): void {
  return CoordReadout.hideCoordReadout(this);
};

const closeOtherEditOverlays = function (this: MeasureManager, exceptId: string) {
  this.editHandles.forEach((h, id) => {
    if (id !== exceptId) h.closeOverlay();
  });
};

const registerEditDragToggle = function (
  this: MeasureManager,
  toggle: (enabled: boolean) => void,
  id?: string,
): () => void {
  const key = id ?? ANON_HANDLE;
  this.handleFor(key).toggleDrag = toggle;
  return () => this.editHandles.delete(key);
};

const registerFinalized = function (
  this: MeasureManager,
  cleanup: () => void,
  id?: string,
): () => void {
  const key = id ?? ANON_HANDLE;
  this.handleFor(key).dispose = cleanup;
  return () => this.editHandles.delete(key);
};

const applyEditMode = function (this: MeasureManager, on: boolean) {
  if (this.isEditMode === on) return;
  this.isEditMode = on;
  // Edit mode owns the map like a drawing mode, but it edits the measurement
  // layers themselves — register it with a skip predicate so data layers are
  // suspended while the measure panes stay interactive.
  this.modes.setMode(
    this.config.name,
    on ? CONST.MEASURE_MODE.EDIT : null,
    on ? skipMeasureLayers : undefined,
  );
  this.map.getContainer().classList.toggle(CONST.CLASSES.EDITING, on);
  this.toolBtns.forEach(btn => {
    if (btn.dataset.mode === CONST.MEASURE_MODE.EDIT) {
      btn.classList.toggle(PANEL_CLASS.ACTIVE, on);
    }
  });
  // Node drag is tied to edit mode (not the overlay): entering edit makes
  // nodes directly draggable, leaving disables them.
  this.editHandles.forEach(h => h.toggleDrag(on));
  if (on) {
    this.map.foliplus!.hint.set(this.config.name, "", this.T("hint_edit"), {
      duration: HINT_DURATION.PERSIST,
    });
    // The readout is live in edit mode too: the operator drags nodes to
    // reshape a measurement and wants to see the coordinate under the cursor
    // while doing it.
    this.showCoordReadout();
  } else {
    this.map.foliplus!.hint.clear(this.config.name);
    this.hideCoordReadout();
    // Close any open overlays so ✕ handles don't linger after leaving edit
    // mode. Keep the handles registered so a later edit session can close
    // them again; each overlay unregisters itself on delete.
    this.editHandles.forEach(h => h.closeOverlay());
  }
};

const clearActiveMode = function (this: MeasureManager) {
  if (this.isEditMode) this.applyEditMode(false);
  this.currentMode = null;
  // Clearing the mode restores map-layer interaction (core/mode lock).
  this.modes.setMode(this.config.name, null);
  this.toolBtns.forEach(btn => btn.classList.remove(PANEL_CLASS.ACTIVE));
  this.map.foliplus!.hint.clear(this.config.name);
  this.map.getContainer().classList.remove(CONST.CLASSES.MEASURING);
  this.cleanMapEvents();
  // Unregister the high-priority Escape so container-bound shortcuts
  // (LayerControl/ExportControl) can respond again.
  this.measureEscapeCleanup?.();
  this.measureEscapeCleanup = undefined;
  // A finalized measurement reports nothing: the chip only ever describes
  // the coordinate under the cursor, which is the transient quantity.
  this.hideCoordReadout();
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
  this.layers.unregister();
};

const clearTransientState = function (this: MeasureManager) {
  finalize(
    [
      ["clear-layers", () => this.layers.clearLayers()],
      ["clear-active-mode", () => this.clearActiveMode()],
      // Run each handle's dispose to unbind its map-click listener; clearLayers
      // above removed the targets, so dangling listeners would otherwise persist.
      ["dispose-handles", () => this.disposeAllHandles()],
      // Unbinding the map events guarantees no plan fires after the call.
      ["unbind-label-events", () => this.unbindLabelMapEvents()],
      // Collapse the panel after clearing all measurements
      [
        "collapse-panel",
        () => {
          if (!this.ctrl) return;
          this.ctrl.classList.remove(PANEL_CLASS.EXPANDED);
          this.ctrl.classList.add(PANEL_CLASS.COLLAPSED);
          adjustPanelZIndex({ container: this.ctrl, expanded: false });
        },
      ],
    ],
    failure =>
      this.log.warn(`clearTransientState step "${failure.name}" threw`, failure.error),
  );
  // Safety net: each measurement's dispose (run above) drains its labels
  // through the unregister, but clearing the array here is O(1) insurance
  // against a measurement that skips its dispose. It cannot throw, so it is a
  // reset, not a step.
  this.collidableLabels = [];
  this.itemLeaves.clear();
  this.itemVisible.clear();
};

const bindLayerRemoved = function (this: MeasureManager) {
  this.offLayerRemoved = this.events.on(EVENTS.LAYER_REMOVED, ((payload: {
    id?: string;
  }) => {
    if (payload?.id === this.layerId) {
      this.clearActiveMode();
    }
  }) as EventHandler);
};

const bindLayerDeleted = function (this: MeasureManager) {
  this.offLayerDeleted = this.events.on(
    EVENTS.LAYER_DELETED,
    ({ id }) => {
      if (id === this.layerId) this.clearAll();
    },
    "internal",
  );
};

const cleanMapEvents = function (this: MeasureManager) {
  if (this.modeInstance) {
    this.modeInstance.cleanup();
    this.modeInstance = null;
  }
  this.map.foliplus!.hint.clear(this.config.name);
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
