// control/HeatmapControl/ui/entry — panel observer and the bindControls entry point.
import { bindPanelHandlers } from "./control.js";
import { rebuildLayerDropdown } from "./field.js";
import { mountPanelShell } from "./panel.js";
import type { HeatmapControlUI } from "./type.js";
import { PANEL_CLASS } from "#ui/index.js";

const setupObserver = (ctrl: HeatmapControlUI) => {
  ctrl.observer = new MutationObserver(() => {
    if (ctrl.ctrl.classList.contains(PANEL_CLASS.EXPANDED) && !ctrl.expandHookDone) {
      ctrl.expandHookDone = true;
      rebuildLayerDropdown(ctrl);
    }
    if (ctrl.ctrl.classList.contains(PANEL_CLASS.COLLAPSED)) {
      ctrl.expandHookDone = false;
      ctrl.schemePicker?.close({ restoreFocus: false });
    }
  });
  ctrl.observer.observe(ctrl.ctrl, { attributes: true });
};

const bindControls = (ctrl: HeatmapControlUI, panelContent: HTMLElement): void => {
  mountPanelShell(ctrl, panelContent);
  bindPanelHandlers(ctrl, panelContent);
};

export { bindControls, setupObserver };
