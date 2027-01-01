// control/HeatmapControl/ui/control — user-facing select/clear handlers for the heatmap panel.
import * as CONST from "../const.js";
import { rebuildLayerDropdown, updateFieldSelector } from "./field.js";
import { collapseHeatmapPanel, heatmapClearFocus, resetPanel } from "./focus.js";
import { persist } from "./runtime.js";
import type { HeatmapControlUI } from "./type.js";
import { EVENTS, EVENT_ORIGIN, publish } from "#core/event/index.js";
import { CLASS_COUNT, isClassifyMethod } from "#core/value/index.js";
import { finishPanelReset, writeSelectValue } from "#ui/index.js";

const bindPanelHandlers = (ctrl: HeatmapControlUI, panelContent: HTMLElement): void => {
  // schemePickerCleanup: permanent destroy — called by HeatmapControl.destroy().
  ctrl.schemePickerCleanup = () => {
    ctrl.schemePicker?.destroy();
    ctrl.schemePicker = null;
  };
  ctrl.toggleDropdown = () => ctrl.schemePicker?.toggle();
  ctrl.selectScheme = (index: number) => {
    const name = ctrl.config.schemes[index];
    if (name) ctrl.schemePicker?.selectScheme(name);
  };

  // listener-exempt: heatmap control-DOM select handler on a control-owned element (removed with the control)
  ctrl.aggSelect.onchange = () => {
    ctrl.manager.agg = ctrl.aggSelect.value;
    updateFieldSelector(ctrl);
    // Selecting a value aggregation may resolve a concrete field: drop a
    // filter bound to the previous field, then tell the open panel to re-read
    // the model even when the field did not move.
    ctrl.manager.syncFilterField();
    ctrl.manager.renderHexagons();
    persist(ctrl);
    publish(
      ctrl.manager.events,
      EVENTS.LAYER_FILTER_CHANGED,
      {
        id: ctrl.manager.layerId,
      },
      EVENT_ORIGIN.PANEL,
    );
  };

  // listener-exempt: heatmap control-DOM select handler on a control-owned element (removed with the control)
  ctrl.fieldSelect.onchange = () => {
    ctrl.manager.field = ctrl.fieldSelect.value;
    // Drop the memo with the write: the reads below resolve through
    // effectiveField(), and a memo left over the previous column makes both
    // render caches (points + agg, keyed on that field) hit — the canvas
    // keeps the old coloring until some later repaint.
    ctrl.manager.invalidateEffectiveField();
    writeSelectValue(ctrl.fieldSelect, ctrl.fieldSelect.value, {
      placeholderClass: CONST.CLASSES.CLASSES_PLACEHOLDER,
    });
    // The filter field is the aggregation field (read-only in the panel): a
    // field change drops a filter bound to the old field and repaints the
    // rail extent. The notification also refreshes an open panel when the
    // old filter happened to be absent (the extent/field still changed).
    ctrl.manager.syncFilterField();
    ctrl.manager.renderHexagons();
    persist(ctrl);
    // The field is data config, not a style commit: the filter event below is
    // the one refresh signal. No LAYER_STYLE_CHANGED here (a style change only
    // comes from a real style-commit funnel), so subscribers are not woken by
    // a repaint they cannot observe.
    publish(
      ctrl.manager.events,
      EVENTS.LAYER_FILTER_CHANGED,
      {
        id: ctrl.manager.layerId,
      },
      EVENT_ORIGIN.PANEL,
    );
  };

  // listener-exempt: heatmap control-DOM select handler on a control-owned element (removed with the control)
  ctrl.methodSelect.onchange = () => {
    // The select only ever carries an option value, but the field is typed
    // closed: writing an unrecognised name would leave the manager in a state
    // computeBreaks refuses. A hand-edited DOM is the only way to get here.
    const method = ctrl.methodSelect.value;
    if (!isClassifyMethod(method)) return;
    ctrl.manager.method = method;
    ctrl.manager.renderHexagons();
    persist(ctrl);
  };

  // listener-exempt: heatmap control-DOM select handler on a control-owned element (removed with the control)
  ctrl.classSelect.onchange = () => {
    ctrl.manager.numClasses = Math.min(
      CLASS_COUNT.MAX,
      Math.max(
        CLASS_COUNT.MIN,
        parseInt(ctrl.classSelect.value, 10) || CLASS_COUNT.DEFAULT,
      ),
    );
    // The picker owns the color bar rendering — setNumClasses already
    // refreshes the dropdown items.
    ctrl.schemePicker?.setNumClasses(ctrl.manager.numClasses);
    ctrl.manager.renderHexagons();
    persist(ctrl);
  };

  // listener-exempt: heatmap control-DOM select handler on a control-owned element (removed with the control)
  ctrl.schemeSelectHidden.onchange = () => {
    const name = ctrl.schemeSelectHidden.value;
    ctrl.schemePicker?.setValue(name);
    ctrl.manager.scheme = name;
    ctrl.manager.renderHexagons();
    persist(ctrl);
  };

  const clearBtn = panelContent.querySelector(
    `[${CONST.DATA_ATTR.BTN_CLEAR}]`,
  ) as HTMLButtonElement;
  // listener-exempt: heatmap control-DOM clear button handler on a control-owned element (removed with the control)
  clearBtn.onclick = () => {
    finishPanelReset({
      // Steps, not one opaque closure: a failing step is logged and the rest
      // of the Clear still lands. A single closure used to bubble the first
      // failure, skipping the rebuild and the collapse — Clear looked dead.
      restore: [
        () => resetPanel(ctrl),
        () => ctrl.manager.clearSavedConfig(),
        () => ctrl.manager.clearLayerState(),
        // Clear returns to the declared starting state in the same session:
        // rebuild re-selects the declared (or single) layer, re-seeds the
        // filter and repaints, so the row stays filterable without reopening.
        () => rebuildLayerDropdown(ctrl),
      ],
      onError: (error, step) =>
        ctrl.manager.log.warn(
          `heatmap clear step ${step} failed — the remaining steps still ran`,
          error,
        ),
      close: collapseHeatmapPanel.bind(null, ctrl),
      focus: () => heatmapClearFocus(ctrl, clearBtn),
    });
  };

  // Initial color bar render is handled by the picker's constructor.

  // Nothing is selected yet, but the aggregation options still need their
  // initial availability. With a restored source selected, wait for initScan:
  // the field list is not known here, and degrading now would rewrite a valid
  // saved aggregation before its layer is scanned.
  if (!ctrl.manager.selectedLayerId) updateFieldSelector(ctrl);
};

export { bindPanelHandlers };
