// control/HeatmapControl/manager/composition/lifecycle — explicit lifecycle collaborator for HeatmapManager.
// Batch B1: bindMapEvents and the two export handlers move off the Object.assign
// prototype table into this factory. Bodies stay in render/lifecycle.ts (one source);
// the factory binds the narrow host once and the class delegates by one-line methods.
import type { HeatmapHost } from "#control/HeatmapControl/manager/host.js";
import { lifecycleMethods } from "#control/HeatmapControl/render/lifecycle.js";

const createHeatmapLifecycle = (host: HeatmapHost) => ({
  bindMapEvents: () => lifecycleMethods.bindMapEvents(host),
  onAfterExport: () => lifecycleMethods.onAfterExport(host),
  onBeforeExport: () => lifecycleMethods.onBeforeExport(host),
});

export { createHeatmapLifecycle };
