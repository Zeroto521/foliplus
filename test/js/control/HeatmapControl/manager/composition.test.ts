// Tests for manager/composition — real calls through both factories and the explicit class delegates.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createHeatmapInit,
  createHeatmapLifecycle,
} from "#control/HeatmapControl/manager/composition.js";
import { HeatmapManager } from "#control/HeatmapControl/manager/core.js";
import { initMethods } from "#control/HeatmapControl/render/init.js";
import { lifecycleMethods } from "#control/HeatmapControl/render/lifecycle.js";

const INIT_NAMES = [
  "initPersistence",
  "initStyleDelegation",
  "initOverlay",
  "initEventSubscriptions",
  "initCaches",
  "initFilterHost",
] as const;
const LIFE_NAMES = ["bindMapEvents", "onBeforeExport", "onAfterExport"] as const;

/**
 * A manager whose parts are the real factories, built from core.js alone.
 * surface.ts (which re-assigns the prototype table) is deliberately NOT loaded:
 * the explicit class delegates under test must stay the live implementation.
 */
function withParts(host: HeatmapManager): HeatmapManager {
  (host as never as { parts: unknown }).parts = {
    init: createHeatmapInit(host),
    lifecycle: createHeatmapLifecycle(host),
  };
  return host;
}

const noop = () => undefined as never;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("HeatmapManager explicit init/lifecycle composition", () => {
  it("each factory arrow calls its render-table target with the exact bound host", () => {
    const host = {} as HeatmapManager;
    const init = createHeatmapInit(host);
    const life = createHeatmapLifecycle(host);
    for (const name of INIT_NAMES) {
      vi.spyOn(initMethods, name).mockImplementation(noop);
    }
    for (const name of LIFE_NAMES) {
      vi.spyOn(lifecycleMethods, name).mockImplementation(noop);
    }

    init.initPersistence();
    expect(initMethods.initPersistence).toHaveBeenCalledWith(host);
    init.initStyleDelegation();
    expect(initMethods.initStyleDelegation).toHaveBeenCalledWith(host);
    const defaults = {} as never;
    init.initOverlay(defaults);
    expect(initMethods.initOverlay).toHaveBeenCalledWith(host, defaults);
    init.initEventSubscriptions();
    expect(initMethods.initEventSubscriptions).toHaveBeenCalledWith(host);
    init.initCaches();
    expect(initMethods.initCaches).toHaveBeenCalledWith(host);
    init.initFilterHost();
    expect(initMethods.initFilterHost).toHaveBeenCalledWith(host);
    life.bindMapEvents();
    expect(lifecycleMethods.bindMapEvents).toHaveBeenCalledWith(host);
    life.onAfterExport();
    expect(lifecycleMethods.onAfterExport).toHaveBeenCalledWith(host);
    life.onBeforeExport();
    expect(lifecycleMethods.onBeforeExport).toHaveBeenCalledWith(host);
  });

  it("all 9 class delegates route through their parts into the render tables with the manager as host", () => {
    const m = withParts(Object.create(HeatmapManager.prototype) as HeatmapManager);
    for (const name of INIT_NAMES) {
      vi.spyOn(initMethods, name).mockImplementation(noop);
    }
    for (const name of LIFE_NAMES) {
      vi.spyOn(lifecycleMethods, name).mockImplementation(noop);
    }

    m.initPersistence();
    expect(initMethods.initPersistence).toHaveBeenCalledWith(m);
    m.initStyleDelegation();
    expect(initMethods.initStyleDelegation).toHaveBeenCalledWith(m);
    const defaults = {} as never;
    m.initOverlay(defaults);
    expect(initMethods.initOverlay).toHaveBeenCalledWith(m, defaults);
    m.initEventSubscriptions();
    expect(initMethods.initEventSubscriptions).toHaveBeenCalledWith(m);
    m.initCaches();
    expect(initMethods.initCaches).toHaveBeenCalledWith(m);
    m.initFilterHost();
    expect(initMethods.initFilterHost).toHaveBeenCalledWith(m);
    m.bindMapEvents();
    expect(lifecycleMethods.bindMapEvents).toHaveBeenCalledWith(m);
    m.onBeforeExport();
    expect(lifecycleMethods.onBeforeExport).toHaveBeenCalledWith(m);
    m.onAfterExport();
    expect(lifecycleMethods.onAfterExport).toHaveBeenCalledWith(m);
  });
});
