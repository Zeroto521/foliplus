// control/HeatmapControl/ui/entry — panel-state hooks and the bindControls entry point.
import { bindPanelHandlers } from "./control.js";
import { rebuildLayerDropdown } from "./field.js";
import { mountPanelShell } from "./panel.js";
import type { HeatmapControlUi } from "./type.js";

/** Panel expanded: build the layer dropdown. The panel engine's hook is the
 *  fold writer's notification and fires once per real transition, so no
 *  once-per-open flag (or class-attribute observer) is needed. */
const onPanelExpand = (ctrl: HeatmapControlUi): void => {
  rebuildLayerDropdown(ctrl);
};

/** Panel collapsed: drop the portalled picker. */
const onPanelCollapse = (ctrl: HeatmapControlUi): void => {
  ctrl.schemePicker?.close({ restoreFocus: false });
};

const bindControls = (ctrl: HeatmapControlUi, panelContent: HTMLElement): void => {
  mountPanelShell(ctrl, panelContent);
  bindPanelHandlers(ctrl, panelContent);
};

export { bindControls, onPanelCollapse, onPanelExpand };
