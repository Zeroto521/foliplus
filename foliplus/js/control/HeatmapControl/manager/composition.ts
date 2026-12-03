// control/HeatmapControl/manager/composition — binds the render init/lifecycle functions to a narrow host.
// The manager assembles both once and its explicit methods delegate here; bodies stay in render/init.ts
// and render/lifecycle.ts so there is one source for each behavior.
import type { StyleDefaults } from "../type.js";
import { initMethods } from "../render/init.js";
import { lifecycleMethods } from "../render/lifecycle.js";
import type { HeatmapHost } from "./host.js";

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
