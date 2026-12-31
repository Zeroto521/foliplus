// Tests for manager/composition — real calls through the factories and the explicit class delegates.
import { asDouble } from "#test/fixture.js";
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
import { STATE_METHODS } from "#control/HeatmapControl/manager/state.js";
import { CANVAS_METHODS } from "#control/HeatmapControl/render/canvas.js";
import { INIT_METHODS } from "#control/HeatmapControl/render/init.js";
import { LIFECYCLE_METHODS } from "#control/HeatmapControl/render/lifecycle.js";
import { EXTRACT_METHODS } from "#control/HeatmapControl/scan/extract.js";
import { FILTER_METHODS } from "#control/HeatmapControl/scan/filter.js";
import type { StyleDefaults } from "#control/HeatmapControl/type.js";

const INIT_NAMES = [
  "initPersistence",
  "initStyleDelegation",
  "initOverlay",
  "initEventSubscriptions",
  "initCaches",
  "initFilterHost",
] as const;
const LIFE_NAMES = ["bindMapEvents", "onExportFinished", "onExportStarted"] as const;

/**
 * A manager whose parts are the real factories, built from core.js alone.
 * No prototype table exists any more: the explicit class delegates under test
 * are the live implementation.
 */
function withParts(host: HeatmapManager): HeatmapManager {
  (host as { parts: unknown }).parts = {
    canvas: createHeatmapCanvas(host),
    extract: createHeatmapExtract(host),
    filter: createHeatmapFilter(host),
    init: createHeatmapInit(host),
    lifecycle: createHeatmapLifecycle(host),
    state: createHeatmapState(host),
  };
  return host;
}

const noop = () => undefined;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("HeatmapManager explicit init/lifecycle composition", () => {
  it("each factory arrow calls its render-table target with the exact bound host", () => {
    const host = {} as HeatmapManager;
    const init = createHeatmapInit(host);
    const life = createHeatmapLifecycle(host);
    for (const name of INIT_NAMES) {
      vi.spyOn(INIT_METHODS, name).mockImplementation(noop);
    }
    for (const name of LIFE_NAMES) {
      vi.spyOn(LIFECYCLE_METHODS, name).mockImplementation(noop);
    }

    init.initPersistence();
    expect(INIT_METHODS.initPersistence).toHaveBeenCalledWith(host);
    init.initStyleDelegation();
    expect(INIT_METHODS.initStyleDelegation).toHaveBeenCalledWith(host);
    const defaults = {};
    init.initOverlay(asDouble<StyleDefaults>(defaults));
    expect(INIT_METHODS.initOverlay).toHaveBeenCalledWith(host, defaults);
    init.initEventSubscriptions();
    expect(INIT_METHODS.initEventSubscriptions).toHaveBeenCalledWith(host);
    init.initCaches();
    expect(INIT_METHODS.initCaches).toHaveBeenCalledWith(host);
    init.initFilterHost();
    expect(INIT_METHODS.initFilterHost).toHaveBeenCalledWith(host);
    life.bindMapEvents();
    expect(LIFECYCLE_METHODS.bindMapEvents).toHaveBeenCalledWith(host);
    life.onExportFinished();
    expect(LIFECYCLE_METHODS.onExportFinished).toHaveBeenCalledWith(host);
    life.onExportStarted();
    expect(LIFECYCLE_METHODS.onExportStarted).toHaveBeenCalledWith(host);
  });

  it("all 9 class delegates route through their parts into the render tables with the manager as host", () => {
    const m = withParts(Object.create(HeatmapManager.prototype) as HeatmapManager);
    for (const name of INIT_NAMES) {
      vi.spyOn(INIT_METHODS, name).mockImplementation(noop);
    }
    for (const name of LIFE_NAMES) {
      vi.spyOn(LIFECYCLE_METHODS, name).mockImplementation(noop);
    }

    m.initPersistence();
    expect(INIT_METHODS.initPersistence).toHaveBeenCalledWith(m);
    m.initStyleDelegation();
    expect(INIT_METHODS.initStyleDelegation).toHaveBeenCalledWith(m);
    const defaults = {};
    m.initOverlay(asDouble<StyleDefaults>(defaults));
    expect(INIT_METHODS.initOverlay).toHaveBeenCalledWith(m, defaults);
    m.initEventSubscriptions();
    expect(INIT_METHODS.initEventSubscriptions).toHaveBeenCalledWith(m);
    m.initCaches();
    expect(INIT_METHODS.initCaches).toHaveBeenCalledWith(m);
    m.initFilterHost();
    expect(INIT_METHODS.initFilterHost).toHaveBeenCalledWith(m);
    m.bindMapEvents();
    expect(LIFECYCLE_METHODS.bindMapEvents).toHaveBeenCalledWith(m);
    m.onExportStarted();
    expect(LIFECYCLE_METHODS.onExportStarted).toHaveBeenCalledWith(m);
    m.onExportFinished();
    expect(LIFECYCLE_METHODS.onExportFinished).toHaveBeenCalledWith(m);
  });
});

const PARTS = {
  canvas: { factory: createHeatmapCanvas, table: CANVAS_METHODS },
  extract: { factory: createHeatmapExtract, table: EXTRACT_METHODS },
  filter: { factory: createHeatmapFilter, table: FILTER_METHODS },
  init: { factory: createHeatmapInit, table: INIT_METHODS },
  lifecycle: { factory: createHeatmapLifecycle, table: LIFECYCLE_METHODS },
  state: { factory: createHeatmapState, table: STATE_METHODS },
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
    const surface = asDouble<Record<string, () => unknown>>(m);
    for (const [part, { table }] of Object.entries(PARTS)) {
      for (const name of Object.keys(table)) {
        const spy = vi
          .spyOn(asDouble<Record<string, () => unknown>>(table), name)
          .mockImplementation(noop);
        surface[name]();
        expect(spy, `${part}.${name}`).toHaveBeenCalled();
        const args = spy.mock.calls[0] as unknown[];
        expect(args[0], name).toBe(m);
        vi.restoreAllMocks();
      }
    }
  });
});
