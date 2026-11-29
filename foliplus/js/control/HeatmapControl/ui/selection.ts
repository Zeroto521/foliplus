// control/HeatmapControl/ui/selection — panel selection and scheme change handlers.
import { updateFieldSelector } from "./field.js";
import { syncSelect } from "./shared.js";
import { type HeatmapControlUI, persist } from "./type.js";
import {
  EVENTS,
  ORIGIN_KIND,
  USER_VIA,
  publish,
} from "#core/event/index.js";
import { CLASS_COUNT, isClassifyMethod } from "#core/value/index.js";

const bindSelectionHandlers = (ctrl: HeatmapControlUI): void => {
  // schemePickerCleanup: permanent destroy — called by HeatmapControl.destroy().
  ctrl.schemePickerCleanup = () => {
    ctrl.schemePicker?.destroy();
    ctrl.schemePicker = null;
  };
  ctrl.toggleDropdown = () => ctrl.schemePicker?.toggle();
  ctrl.selectScheme = (idx: number) => {
    const name = ctrl.config.schemes[idx];
    if (name) ctrl.schemePicker?.selectScheme(name);
  };

  // listener-exempt: heatmap control-DOM select handler on a control-owned element (removed with the control)
  ctrl.aggSelect.onchange = () => {
    ctrl.mgr.agg = ctrl.aggSelect.value;
    updateFieldSelector(ctrl);
    // Selecting a value aggregation may resolve a concrete field: drop a
    // filter bound to the previous field, then tell the open panel to re-read
    // the model even when the field did not move.
    ctrl.mgr.syncFilterField();
    ctrl.mgr.renderHexagons();
    persist(ctrl);
    publish(
      ctrl.mgr.events,
      EVENTS.LAYER_FILTER_CHANGE,
      {
        id: ctrl.mgr.layerId,
      },
      { kind: ORIGIN_KIND.USER, via: USER_VIA.PANEL },
    );
  };

  // listener-exempt: heatmap control-DOM select handler on a control-owned element (removed with the control)
  ctrl.fieldSelect.onchange = () => {
    ctrl.mgr.field = ctrl.fieldSelect.value;
    // Drop the memo with the write: the reads below resolve through
    // effectiveField(), and a memo left over the previous column makes both
    // render caches (points + agg, keyed on that field) hit — the canvas
    // keeps the old coloring until some later repaint.
    ctrl.mgr.invalidateEffectiveField();
    syncSelect(ctrl, ctrl.fieldSelect, ctrl.fieldSelect.value);
    // The filter field is the aggregation field (read-only in the panel): a
    // field change drops a filter bound to the old field and repaints the
    // rail extent. The notification also refreshes an open panel when the
    // old filter happened to be absent (the extent/field still changed).
    ctrl.mgr.syncFilterField();
    ctrl.mgr.renderHexagons();
    persist(ctrl);
    publish(
      ctrl.mgr.events,
      EVENTS.LAYER_STYLE_CHANGE,
      {
        id: ctrl.mgr.layerId,
      },
      { kind: ORIGIN_KIND.USER, via: USER_VIA.PANEL },
    );
    publish(
      ctrl.mgr.events,
      EVENTS.LAYER_FILTER_CHANGE,
      {
        id: ctrl.mgr.layerId,
      },
      { kind: ORIGIN_KIND.USER, via: USER_VIA.PANEL },
    );
  };

  // listener-exempt: heatmap control-DOM select handler on a control-owned element (removed with the control)
  ctrl.methodSelect.onchange = () => {
    // The select only ever carries an option value, but the field is typed
    // closed: writing an unrecognised name would leave the manager in a state
    // computeBreaks refuses. A hand-edited DOM is the only way to get here.
    const method = ctrl.methodSelect.value;
    if (!isClassifyMethod(method)) return;
    ctrl.mgr.method = method;
    ctrl.mgr.renderHexagons();
    persist(ctrl);
  };

  // listener-exempt: heatmap control-DOM select handler on a control-owned element (removed with the control)
  ctrl.classSelect.onchange = () => {
    ctrl.mgr.numClasses = Math.min(
      CLASS_COUNT.MAX,
      Math.max(
        CLASS_COUNT.MIN,
        parseInt(ctrl.classSelect.value, 10) || CLASS_COUNT.DEFAULT,
      ),
    );
    // The picker owns the color bar rendering — setNumClasses already
    // refreshes the dropdown items.
    ctrl.schemePicker?.setNumClasses(ctrl.mgr.numClasses);
    ctrl.mgr.renderHexagons();
    persist(ctrl);
  };

  // listener-exempt: heatmap control-DOM select handler on a control-owned element (removed with the control)
  ctrl.schemeSelectHidden.onchange = () => {
    const name = ctrl.schemeSelectHidden.value;
    ctrl.schemePicker?.setValue(name);
    ctrl.mgr.scheme = name;
    ctrl.mgr.renderHexagons();
    persist(ctrl);
  };
};

export { bindSelectionHandlers };
