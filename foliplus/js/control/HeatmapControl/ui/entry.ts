// control/HeatmapControl/ui/entry — panel-state hooks and the bindControls entry point.
import { bindPanelHandlers } from "./control.js";
import { rebuildLayerDropdown } from "./field.js";
import { mountPanelShell } from "./panel.js";
import type { HeatmapControlUI } from "./type.js";

/** Panel expanded: build the layer dropdown once per open. The panel engine's
 *  hook is the fold writer's notification, so no class-attribute observer is
 *  needed (the DOM class is a projection, not the state). */
const onPanelExpand = (ctrl: HeatmapControlUI): void => {
  if (ctrl.expandHookDone) return;
  ctrl.expandHookDone = true;
  rebuildLayerDropdown(ctrl);
};

/** Panel collapsed: arm the next expand and drop the portalled picker. */
const onPanelCollapse = (ctrl: HeatmapControlUI): void => {
  ctrl.expandHookDone = false;
  ctrl.schemePicker?.close({ restoreFocus: false });
};

const bindControls = (ctrl: HeatmapControlUI, panelContent: HTMLElement): void => {
  mountPanelShell(ctrl, panelContent);
  bindPanelHandlers(ctrl, panelContent);
};

export { bindControls, onPanelCollapse, onPanelExpand };
