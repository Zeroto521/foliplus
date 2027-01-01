// control/HeatmapControl/ui/focus — panel collapse, focus-after-clear and full panel reset.
import * as CONST from "../const.js";
import type { FilterResetScope } from "../manager/type.js";
import { updateFieldSelector } from "./field.js";
import { resolveScheme } from "./runtime.js";
import type { HeatmapControlUI } from "./type.js";
import { adjustPanelZIndex } from "#core/leaflet/index.js";
import { CLASS_COUNT } from "#core/value/index.js";
import { PANEL_CLASS, writeSelectValue } from "#ui/index.js";

/** Collapse the heatmap panel for the dismiss branch of the Clear outcome. */
const collapseHeatmapPanel = (ctrl: HeatmapControlUI): void => {
  ctrl.ctrl.classList.remove(PANEL_CLASS.EXPANDED);
  ctrl.ctrl.classList.add(PANEL_CLASS.COLLAPSED);
  adjustPanelZIndex({ container: ctrl.ctrl, isExpanded: false });
};

/** Focus after Clear: its own button while visible, otherwise the layer
 *  dropdown trigger — the native select is hidden behind the shared dropdown,
 *  so it cannot take focus itself. */
const heatmapClearFocus = (
  ctrl: HeatmapControlUI,
  clearBtn: HTMLButtonElement,
): HTMLElement => {
  if (clearBtn.offsetParent) return clearBtn;
  const trigger = ctrl.layerSelect.parentElement!.querySelector<HTMLElement>("button");
  return trigger ?? clearBtn;
};

/** Reset the panel to its initial state — manager state back to the declared
 *  defaults, canvas wiped, every dropdown on its placeholder. Shared by the
 *  panel's Clear button and the LAYER_DELETED path (LayerControl's more-menu
 *  clear) so clearing the heatmap reads the same way from either entry. */
const resetPanel = (ctrl: HeatmapControlUI, scope: FilterResetScope = "source") => {
  ctrl.manager.resetState(ctrl.config, scope);
  ctrl.manager.clearHeatmapCanvas();
  // Read the reset values off the manager instead of recomputing the defaults —
  // resetState is the single source, and bindControls' initial clamp (see above)
  // is the one the class select needs.
  writeSelectValue(ctrl.layerSelect, "", {
    placeholderClass: CONST.CLASSES.CLASSES_PLACEHOLDER,
  });
  writeSelectValue(ctrl.aggSelect, ctrl.manager.agg, {
    placeholderClass: CONST.CLASSES.CLASSES_PLACEHOLDER,
  });
  writeSelectValue(
    ctrl.classSelect,
    String(
      Math.min(CLASS_COUNT.MAX, Math.max(CLASS_COUNT.MIN, ctrl.manager.numClasses)),
    ),
    { placeholderClass: CONST.CLASSES.CLASSES_PLACEHOLDER },
  );
  writeSelectValue(ctrl.methodSelect, ctrl.manager.method, {
    placeholderClass: CONST.CLASSES.CLASSES_PLACEHOLDER,
  });
  // resetState restores the config default, which may not be in `schemes`.
  ctrl.manager.scheme = resolveScheme(ctrl);
  writeSelectValue(ctrl.schemeSelectHidden, ctrl.manager.scheme);
  // The picker owns the color bar — just tell it the new value and count.
  ctrl.schemePicker?.setValue(ctrl.manager.scheme);
  ctrl.schemePicker?.setNumClasses(ctrl.manager.numClasses);
  updateFieldSelector(ctrl);
  // Drop the published source rows — the canvas unregisters on clear, but the
  // shared meta object outlives it and would repopulate stale values on re-register.
  ctrl.manager.syncSourceMeta();
  ctrl.extraBody.classList.add(PANEL_CLASS.HIDDEN);
};

export { collapseHeatmapPanel, heatmapClearFocus, resetPanel };
