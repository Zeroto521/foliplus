// control/HeatmapControl/manager/composition — binds the render init/lifecycle functions to a narrow host.
// The manager assembles both once and its explicit methods delegate here; bodies stay in render/init.ts
// and render/lifecycle.ts so there is one source for each behavior.
import type { HeatmapHost } from "#control/HeatmapControl/manager/host.js";
import { initMethods } from "#control/HeatmapControl/render/init.js";
import { lifecycleMethods } from "#control/HeatmapControl/render/lifecycle.js";
import type { StyleDefaults } from "#control/HeatmapControl/type.js";

const createHeatmapInit = (host: HeatmapHost) => ({
  initCaches: () => initMethods.initCaches(host),
  initEventSubscriptions: () => initMethods.initEventSubscriptions(host),
  initFilterHost: () => initMethods.initFilterHost(host),
  initOverlay: (defaults: StyleDefaults) => initMethods.initOverlay(host, defaults),
  initPersistence: () => initMethods.initPersistence(host),
  initStyleDelegation: () => initMethods.initStyleDelegation(host),
});

const createHeatmapLifecycle = (host: HeatmapHost) => ({
  bindMapEvents: () => lifecycleMethods.bindMapEvents(host),
  onAfterExport: () => lifecycleMethods.onAfterExport(host),
  onBeforeExport: () => lifecycleMethods.onBeforeExport(host),
});

export { createHeatmapInit, createHeatmapLifecycle };
