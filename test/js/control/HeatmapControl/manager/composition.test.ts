// Tests for manager/composition — the explicit init/lifecycle collaborators and their delegation.
import { makeManager } from "../fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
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

afterEach(() => {
  vi.restoreAllMocks();
});

describe("HeatmapManager explicit init/lifecycle parts", () => {
  it("assembles both factories with a function for every contracted method", () => {
    const m = makeManager();
    expect(Object.keys(m.parts).sort()).toEqual(["init", "lifecycle"]);
    for (const name of INIT_NAMES) {
      expect(typeof m.parts.init[name], name).toBe("function");
    }
    for (const name of LIFE_NAMES) {
      expect(typeof m.parts.lifecycle[name], name).toBe("function");
    }
  });

  it("routes all 9 explicit class methods through their parts into the render tables", () => {
    const m = makeManager();
    // Spies AFTER makeManager (its init already ran), counters start at zero.
    for (const name of INIT_NAMES) vi.spyOn(initMethods, name);
    for (const name of LIFE_NAMES) vi.spyOn(lifecycleMethods, name);
    m.initPersistence();
    expect(initMethods.initPersistence).toHaveBeenCalledTimes(1);
    m.initStyleDelegation();
    expect(initMethods.initStyleDelegation).toHaveBeenCalledTimes(1);
    m.initOverlay({} as never);
    expect(initMethods.initOverlay).toHaveBeenCalledTimes(1);
    m.initEventSubscriptions();
    expect(initMethods.initEventSubscriptions).toHaveBeenCalledTimes(1);
    m.initCaches();
    expect(initMethods.initCaches).toHaveBeenCalledTimes(1);
    m.initFilterHost();
    expect(initMethods.initFilterHost).toHaveBeenCalledTimes(1);
    m.bindMapEvents();
    expect(lifecycleMethods.bindMapEvents).toHaveBeenCalledTimes(1);
    m.onBeforeExport();
    expect(lifecycleMethods.onBeforeExport).toHaveBeenCalledTimes(1);
    m.onAfterExport();
    expect(lifecycleMethods.onAfterExport).toHaveBeenCalledTimes(1);
  });
});
