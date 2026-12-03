// control/HeatmapControl/manager/composition/init — explicit init collaborator for HeatmapManager.
// Batch B1: the six init phases move off the Object.assign prototype table into
// this factory. Bodies stay in render/init.ts (one source); the factory binds
// the narrow host once and the class delegates by one-line methods.
import type { HeatmapHost } from "#control/HeatmapControl/manager/host.js";
import { initMethods } from "#control/HeatmapControl/render/init.js";

const createHeatmapInit = (host: HeatmapHost) => ({
  initCaches: () => initMethods.initCaches(host),
  initEventSubscriptions: () => initMethods.initEventSubscriptions(host),
  initFilterHost: () => initMethods.initFilterHost(host),
  initOverlay: (defaults: import("../../type.js").StyleDefaults) =>
    initMethods.initOverlay(host, defaults),
  initPersistence: () => initMethods.initPersistence(host),
  initStyleDelegation: () => initMethods.initStyleDelegation(host),
});

export { createHeatmapInit };
