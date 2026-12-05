// Tests for manager/composition — real calls through the factories and the explicit class delegates.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createHeatmapCanvas,
  createHeatmapExtract,
  createHeatmapFilter,
  createHeatmapInit,
  createHeatmapLifecycle,
  createHeatmapState,
} from "#control/HeatmapControl/manager/composition.js";
import { HeatmapManager } from "#control/HeatmapControl/manager/core.js";
import { stateMethods } from "#control/HeatmapControl/manager/state.js";
import { canvasMethods } from "#control/HeatmapControl/render/canvas.js";
import { initMethods } from "#control/HeatmapControl/render/init.js";
import { lifecycleMethods } from "#control/HeatmapControl/render/lifecycle.js";
import { extractMethods } from "#control/HeatmapControl/scan/extract.js";
import { filterMethods } from "#control/HeatmapControl/scan/filter.js";

const INIT_NAMES = [
  "initPersistence",
  "initStyleDelegation",
  "initOverlay",
  "initEventSubscriptions",
  "initCaches",
  "initFilterHost",
] as const;
const LIFE_NAMES = ["bindMapEvents", "onBeforeExport", "onAfterExport"] as const;

/** The two state helpers remain zero-arg aliases of the persistence helpers. */
const ZERO_ARG_STATE = new Set(["loadSavedConfig", "clearSavedConfig"]);

/**
 * A manager whose parts are the real factories, built from core.js alone.
 * No prototype table exists any more: the explicit class delegates under test
 * are the live implementation.
 */
function withParts(host: HeatmapManager): HeatmapManager {
  (host as never as { parts: unknown }).parts = {
    canvas: createHeatmapCanvas(host),
    extract: createHeatmapExtract(host),
    filter: createHeatmapFilter(host),
    init: createHeatmapInit(host),
    lifecycle: createHeatmapLifecycle(host),
    state: createHeatmapState(host),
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

const PARTS = {
  canvas: { factory: createHeatmapCanvas, table: canvasMethods },
  extract: { factory: createHeatmapExtract, table: extractMethods },
  filter: { factory: createHeatmapFilter, table: filterMethods },
  init: { factory: createHeatmapInit, table: initMethods },
  lifecycle: { factory: createHeatmapLifecycle, table: lifecycleMethods },
  state: { factory: createHeatmapState, table: stateMethods },
} as const;

describe("HeatmapManager part composition surface", () => {
  it("each factory exposes exactly its source-table surface", () => {
    const host = {} as HeatmapManager;
    for (const [part, { factory, table }] of Object.entries(PARTS)) {
      const factoryNames = Object.keys(
        (factory as (h: HeatmapManager) => Record<string, unknown>)(host),
      ).sort((a, b) => a.localeCompare(b));
      expect(factoryNames, part).toEqual(
        Object.keys(table).sort((a, b) => a.localeCompare(b)),
      );
    }
  });

  it("every contracted method routes into its own part table with the manager as host", () => {
    const m = withParts(Object.create(HeatmapManager.prototype) as HeatmapManager);
    const surface = m as never as Record<string, () => unknown>;
    for (const [part, { table }] of Object.entries(PARTS)) {
      for (const name of Object.keys(table)) {
        const spy = vi
          .spyOn(table as never as Record<string, () => unknown>, name)
          .mockImplementation(noop);
        surface[name]();
        expect(spy, `${part}.${name}`).toHaveBeenCalled();
        const args = spy.mock.calls[0] as unknown[];
        if (part === "state" && ZERO_ARG_STATE.has(name)) {
          expect(args.length, name).toBe(0);
        } else {
          expect(args[0], name).toBe(m);
        }
        vi.restoreAllMocks();
      }
    }
  });
});
