// Unit tests for HeatmapControl/init — the init mixin methods.
import {
  installHeatmapGlobals,
  makeCtrl,
  makeManager,
  stubFeatures,
  stubPointLayers,
} from "../fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS, ensureEvents } from "#core/event/index.js";
import { createScopedTranslator } from "#platform/locale.js";
import * as CONST from "#control/HeatmapControl/const.js";
import { HeatmapManager } from "#control/HeatmapControl/manager/index.js";
import { initMethods } from "#control/HeatmapControl/render/init.js";
import type { StyleDefaults } from "#control/HeatmapControl/type.js";
import { rebuildLayerDropdown } from "#control/HeatmapControl/ui/index.js";

afterEach(() => {
  // Several tests spy on HeatmapManager.prototype.init / its phases. Restore
  // after every test so a swapped init body cannot leak into a later test's
  // makeManager() (which would leave hasScanned uninitialised).
  vi.restoreAllMocks();
  delete globalThis.h3;
  delete globalThis.chroma;
});

describe("rebuildLayerDropdown — single-layer auto-select gating", () => {
  // buildLayerListItems calls scanMapLayers internally; stub it so the
  // pre-seeded pointLayers state used by these tests survives the rebuild.
  beforeEach(() => {
    vi.spyOn(HeatmapManager.prototype, "scanMapLayers").mockImplementation(function () {
      // no-op: keep the manually seeded pointLayers
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("auto-selects the only point layer on the first scan", () => {
    const m = makeManager();
    m.pointLayers = [{ id: "lonely", name: "Lonely", extent: [], count: 1 }];
    const ctrl = makeCtrl(m);
    const renderSpy = vi.spyOn(m, "renderHexagons");

    rebuildLayerDropdown(ctrl);

    expect(m.selectedLayerId).toBe("lonely");
    expect(renderSpy).toHaveBeenCalled();
  });

  it("does not re-auto-select after a user clears the selection", () => {
    const m = makeManager();
    m.pointLayers = [{ id: "lonely", name: "Lonely", extent: [], count: 1 }];
    m.state.hasScanned = true;
    // Simulate the post-init state: the single layer was auto-selected
    // during initScan, then the user cleared the heatmap.
    m.selectedLayerId = null;
    const ctrl = makeCtrl(m);
    const renderSpy = vi.spyOn(m, "renderHexagons");

    // Subsequent rebuilds (zoomend, layeradd/layerremove) must not re-fire
    // the auto-select and must not draw the heatmap again.
    rebuildLayerDropdown(ctrl);

    expect(m.selectedLayerId).toBeNull();
    expect(renderSpy).not.toHaveBeenCalled();
  });

  it("keeps a user-selected layer stable across rebuilds", () => {
    const m = makeManager();
    m.pointLayers = [
      { id: "a", name: "A", extent: [], count: 2 },
      { id: "b", name: "B", extent: [], count: 3 },
    ];
    const ctrl = makeCtrl(m);
    m.selectedLayerId = "b";

    rebuildLayerDropdown(ctrl);

    expect(m.selectedLayerId).toBe("b");
  });

  it("stays cleared across repeated rebuilds (zoom + layer-churn)", () => {
    const m = makeManager();
    m.pointLayers = [{ id: "lonely", name: "Lonely", extent: [], count: 1 }];
    m.state.hasScanned = true;
    m.selectedLayerId = null;
    const ctrl = makeCtrl(m);
    const renderSpy = vi.spyOn(m, "renderHexagons");

    // Simulate a session of zoom + layer-add/remove rebuilds after the clear.
    for (let i = 0; i < 5; i++) rebuildLayerDropdown(ctrl);

    expect(m.selectedLayerId).toBeNull();
    expect(renderSpy).not.toHaveBeenCalled();
  });

  it("zoomend re-render does not resurrect a cleared single layer", () => {
    const m = makeManager();
    m.selectedLayerId = null;
    m.pointLayers = [{ id: "lonely", name: "Lonely", extent: [], count: 1 }];
    m.map = { getZoom: () => 6 } as HeatmapManager["map"];
    const renderSpy = vi.spyOn(m, "renderHexagons");

    // Zoomend debounced handler: with nothing selected it must stay cleared.
    m.renderHexagons();

    expect(m.selectedLayerId).toBeNull();
    expect(renderSpy).toHaveBeenCalledTimes(1);
  });
});

describe("initScan — single-layer auto-select on first scan only", () => {
  beforeEach(() => {
    window.map.foliplus.LayerAPI = {
      ...window.map.foliplus.LayerAPI,
      getLayersByType: vi.fn(() => []),
      createCanvas: vi.fn(() => {
        const canvas = document.createElement("canvas");
        return {
          register: vi.fn(),
          unregister: vi.fn(),
          setVisible: vi.fn(),
          hooks: { before: [], after: [] },
          canvas,
          ctx: canvas.getContext("2d"),
        };
      }),
    };
  });

  it("auto-selects and renders a single layer on first initScan", async () => {
    const { initScan } = await import("#control/HeatmapControl/ui/index.js");
    const m = makeManager();
    stubPointLayers([{ id: "lonely", name: "Lonely", extent: [] }]);
    stubFeatures([{ lat: 1, lng: 2 }]);
    const ctrl = makeCtrl(m);
    const renderSpy = vi.spyOn(m, "renderHexagons");

    initScan(ctrl);

    expect(m.state.hasScanned).toBe(true);
    expect(m.selectedLayerId).toBe("lonely");
    expect(renderSpy).toHaveBeenCalled();
  });

  it("redraws a selected source whose features are not cached yet", async () => {
    const { initScan } = await import("#control/HeatmapControl/ui/index.js");
    const m = makeManager();
    stubPointLayers([{ id: "lonely", name: "Lonely", extent: [] }]);
    stubFeatures([{ lat: 1, lng: 2 }]);
    const ctrl = makeCtrl(m);
    // Auto-select picks the single layer during rebuild; stubbing the redraw
    // keeps cachedFeatures null (it is normally set by renderHexagons), so the
    // restore branch must redraw the selected layer on the settle pass.
    const renderSpy = vi.spyOn(m, "renderHexagons").mockImplementation(function () {});

    initScan(ctrl);

    expect(m.state.hasScanned).toBe(true);
    expect(m.selectedLayerId).toBe("lonely");
    // Exactly two redraws: the auto-select inside buildLayerListItems, then the
    // restore branch in ui/scan.ts because the stub left cachedFeatures null.
    // Asserting the count (not just "called") is what makes removing the
    // restore branch fail this test.
    expect(renderSpy).toHaveBeenCalledTimes(2);
  });

  it("auto-selects a single layer that appears when a control attaches", async () => {
    const { initScan } = await import("#control/HeatmapControl/ui/index.js");
    const m = makeManager();
    // First scan finds nothing; a layer appears once LayerControl finishes
    // attaching (CONTROL_ATTACHED). This is still the initial scan phase
    // (hasScanned not yet set), so it auto-selects.
    Object.defineProperty(window.map.foliplus.LayerAPI, "layers", {
      get: () => [],
      configurable: true,
    });
    let calls = 0;
    window.map.foliplus.LayerAPI.view = vi.fn(() => {
      calls++;
      return {
        rows:
          calls === 1
            ? []
            : [
                {
                  key: "late",
                  id: "late",
                  kind: "layer",
                  name: "Late",
                  role: "overlay",
                  parentKey: null,
                  path: [],
                  order: 0,
                },
              ],
        version: calls,
      };
    });
    window.map.foliplus.LayerAPI.getLayer = vi.fn((id: string) => ({
      id,
      name: "Late",
      kind: "vector",
      role: "overlay",
      parentKey: null,
      path: [],
    }));
    stubFeatures([{ lat: 1, lng: 2 }]);
    const ctrl = makeCtrl(m);

    initScan(ctrl);
    expect(m.state.hasScanned).toBe(false);

    // LayerControl (or any control) finishing attach re-triggers the scan.
    ensureEvents(m.map).publish(EVENTS.CONTROL_ATTACHED, {
      component: "LayerControl",
    });

    expect(m.state.hasScanned).toBe(true);
    expect(m.selectedLayerId).toBe("late");
  });

  it("settles the no-layer hint after the synchronous attach sequence", async () => {
    const { initScan } = await import("#control/HeatmapControl/ui/index.js");
    const m = makeManager();
    window.map.foliplus.hint = {
      set: vi.fn(),
      clear: vi.fn(),
      registerIcon: vi.fn(),
    };
    Object.defineProperty(window.map.foliplus.LayerAPI, "layers", {
      value: [],
      configurable: true,
    });
    stubPointLayers([]);
    const ctrl = makeCtrl(m);

    vi.useFakeTimers();
    initScan(ctrl);
    // The final pass fires one macrotask later — after the synchronous
    // attach sequence, when the layer set is final.
    await vi.runOnlyPendingTimersAsync();
    vi.useRealTimers();

    expect(m.state.hasScanned).toBe(true);
    expect(m.selectedLayerId).toBeNull();
  });

  it("cleanup unsubscribes CONTROL_ATTACHED and is idempotent", async () => {
    const { initScan } = await import("#control/HeatmapControl/ui/index.js");
    const m = makeManager();
    Object.defineProperty(window.map.foliplus.LayerAPI, "layers", {
      get: () => [],
      configurable: true,
    });
    let calls = 0;
    window.map.foliplus.LayerAPI.view = vi.fn(() => {
      calls++;
      return { rows: [], version: calls };
    });
    const ctrl = makeCtrl(m);

    vi.useFakeTimers();
    const cleanup = initScan(ctrl);
    expect(calls).toBe(1); // immediate first pass only

    cleanup();
    cleanup(); // second call is a no-op

    ensureEvents(m.map).publish(EVENTS.CONTROL_ATTACHED, {
      component: "LayerControl",
    });
    // Unsubscribed — no further scan ran, and no late settle.
    expect(calls).toBe(1);
    expect(m.state.hasScanned).toBe(false);

    await vi.runOnlyPendingTimersAsync();
    expect(calls).toBe(1); // settled pass also skipped (done)
    vi.useRealTimers();
  });

  it("restores a previously saved layer selection on reload", async () => {
    // Reload path: the manager restored a saved layerId from localStorage,
    // so initScan must redraw that layer without re-auto-selecting.
    const { initScan } = await import("#control/HeatmapControl/ui/index.js");
    const m = makeManager();
    stubPointLayers([{ id: "p1", name: "P1", extent: [] }]);
    stubFeatures([{ lat: 1, lng: 2 }]);
    m.selectedLayerId = "p1";
    // A non-count agg exercises the full field-selector refresh path.
    m.agg = CONST.AGG.SUM;
    const ctrl = makeCtrl(m);
    const renderSpy = vi.spyOn(m, "renderHexagons");
    const fieldSpy = vi.spyOn(m, "collectFields");

    initScan(ctrl);

    expect(m.state.hasScanned).toBe(true);
    expect(m.selectedLayerId).toBe("p1");
    expect(fieldSpy).toHaveBeenCalled(); // field selector refreshed for the layer
    expect(renderSpy).toHaveBeenCalled(); // saved layer drawn without interaction
    expect(ctrl.ctrl.getAttribute("data-ready")).toBe("true");
  });

  // Gates below drive the reload path as it happens in production:
  // a new manager against the same localStorage — same instance would
  // not surface the bug this round is fixing, since the guard state
  // never leaves the object. makeManager replaces window.map.foliplus
  // wholesale, so LayerAPI mocks must be re-applied after each call.
  const seedLonely = () => {
    stubPointLayers([{ id: "lonely", name: "Lonely", extent: [] }]);
    stubFeatures([{ lat: 1, lng: 2 }]);
  };

  it("suppresses auto-select across a reload after the user cleared it explicitly", async () => {
    // Pre-fix, hasScanned is runtime-only; a persisted record with
    // layerId: null was restored by applySavedConfig without closing the
    // guard, so the reload looked like a first open and re-fired.
    const { initScan } = await import("#control/HeatmapControl/ui/index.js");
    window.localStorage.clear();

    // Session 1: user opens the heatmap (single-layer auto-select fires),
    // then clears the dropdown.  The clear is user-initiated so it
    // persists — the record carries layerId: null on disk.
    const m1 = makeManager();
    seedLonely();
    const c1 = makeCtrl(m1);
    initScan(c1);
    expect(m1.selectedLayerId).toBe("lonely");
    m1.selectedLayerId = null;
    m1.saveConfig();
    m1.flush();

    // Session 2: fresh manager on the same localStorage — the recorded
    // clear must survive the reload, not be overridden by auto-select.
    const m2 = makeManager();
    seedLonely();
    const saved = m2.loadSavedConfig();
    expect(saved).not.toBeNull();
    expect(saved!.layerId).toBeNull();
    m2.applySavedConfig(saved!);
    const c2 = makeCtrl(m2);
    const renderSpy = vi.spyOn(m2, "renderHexagons");
    initScan(c2);

    expect(m2.selectedLayerId).toBeNull();
    expect(renderSpy).not.toHaveBeenCalled();
  });

  it("never auto-selects with two point layers, with or without a saved record", async () => {
    const { initScan } = await import("#control/HeatmapControl/ui/index.js");
    window.localStorage.clear();

    // No persisted record here — the guard is open on first open, so
    // this case is the pure test of the length rule itself.  If the
    // length === 1 check regresses, the first layer would be picked.
    const m = makeManager();
    stubPointLayers([
      { id: "a", name: "A", extent: [] },
      { id: "b", name: "B", extent: [] },
    ]);
    stubFeatures([{ lat: 1, lng: 2 }]);
    expect(m.loadSavedConfig()).toBeNull();
    const ctrl = makeCtrl(m);
    const renderSpy = vi.spyOn(m, "renderHexagons");
    initScan(ctrl);

    expect(m.selectedLayerId).toBeNull();
    expect(renderSpy).not.toHaveBeenCalled();
  });

  it("allows auto-select again after Reset deleted the record", async () => {
    // Reset (clearSavedConfig) deletes the record entirely — this is the
    // deliberate back-to-declared-state path. Gate 3 proves the fix does
    // not conflate explicit-clear with Reset.
    const { initScan } = await import("#control/HeatmapControl/ui/index.js");
    window.localStorage.clear();

    const m1 = makeManager();
    seedLonely();
    m1.selectedLayerId = "lonely";
    m1.saveConfig();
    m1.flush();
    m1.clearSavedConfig();
    expect(window.localStorage.getItem(CONST.STORAGE.KEY)).toBeNull();

    // Fresh manager, no record → applySavedConfig never runs → guard stays
    // open → the first open's single-layer auto-select fires.
    const m2 = makeManager();
    seedLonely();
    expect(m2.loadSavedConfig()).toBeNull();
    const c2 = makeCtrl(m2);
    const renderSpy = vi.spyOn(m2, "renderHexagons");
    initScan(c2);

    expect(m2.selectedLayerId).toBe("lonely");
    expect(renderSpy).toHaveBeenCalled();
  });
});

describe("initOverlay — the author's folder declaration reaches createCanvas", () => {
  beforeEach(() => {
    window.map.foliplus.LayerAPI = {
      ...window.map.foliplus.LayerAPI,
      createCanvas: vi.fn(() => {
        const canvas = document.createElement("canvas");
        return {
          register: vi.fn(),
          unregister: vi.fn(),
          setVisible: vi.fn(),
          hooks: { before: [], after: [] },
          canvas,
          ctx: canvas.getContext("2d"),
        };
      }),
    };
  });

  function getCanvasOpts() {
    const createCanvas = (
      window.map.foliplus!.LayerAPI as unknown as {
        createCanvas: ReturnType<typeof vi.fn>;
      }
    ).createCanvas;
    return createCanvas.mock.calls[0][0] as {
      folder?: string | null;
    };
  }

  it("forwards CONFIG.folder to createCanvas", () => {
    makeManager({ folder: "数据分析" });
    const opts = getCanvasOpts();
    expect(opts.folder).toBe("数据分析");
  });

  it("defaults CONFIG.folder to null when absent", () => {
    makeManager();
    const opts = getCanvasOpts();
    expect(opts.folder).toBeNull();
  });
});

describe("manager.init — six-phase order and data flow", () => {
  const PHASES = [
    "initPersistence",
    "initStyleDelegation",
    "initOverlay",
    "initEventSubscriptions",
    "initCaches",
    "initFilterHost",
  ] as const;

  /** Build a HeatmapManager with all external deps stubbed, WITHOUT running
   *  init() so the test can install spies before the act. */
  function makeManagerNoInit() {
    installHeatmapGlobals();
    const map = {
      getContainer: vi.fn(() => {
        const c = document.createElement("div");
        c.id = "heatmap-init-test-map";
        return c;
      }),
      getBounds: vi.fn(),
      getZoom: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
    };
    const manager = new HeatmapManager(map, {
      T: createScopedTranslator(window.CONFIG),
      log: { warn: () => {}, error: () => {}, debug: () => {}, msg: (m: string) => m },
    });
    return { manager, map };
  }

  it("calls the six init phases in the pinned order", () => {
    const { manager } = makeManagerNoInit();
    const calls: string[] = [];
    // Spies installed BEFORE the act, wrapping the real prototype methods
    // (callThrough) so the real wiring still runs.
    for (const name of PHASES) {
      vi.spyOn(HeatmapManager.prototype, name).mockImplementation(function (
        this: any,
        ...args: unknown[]
      ) {
        calls.push(name);
        const host = this as HeatmapManager;
        switch (name) {
          case "initPersistence":
            return initMethods.initPersistence(host);
          case "initStyleDelegation":
            return initMethods.initStyleDelegation(host);
          case "initOverlay": {
            const defaults = args[0] as Parameters<typeof initMethods.initOverlay>[1];
            return initMethods.initOverlay(host, defaults);
          }
          case "initEventSubscriptions":
            return initMethods.initEventSubscriptions(host);
          case "initCaches":
            return initMethods.initCaches(host);
          case "initFilterHost":
            return initMethods.initFilterHost(host);
        }
      });
    }

    manager.init();

    // PHASES is the one canonical order: the spy loop above installs in it and
    // this assertion reads it, so a reorder cannot be half-applied.
    expect(calls).toEqual([...PHASES]);
  });

  it("passes initStyleDelegation's return value to initOverlay (same object)", () => {
    const { manager } = makeManagerNoInit();
    const sentinel = { isSentinel: true } as unknown as StyleDefaults;
    const styleSpy = vi
      .spyOn(HeatmapManager.prototype, "initStyleDelegation")
      .mockImplementation(function (this: any) {
        return sentinel as never;
      });
    const overlaySpy = vi.spyOn(HeatmapManager.prototype, "initOverlay");

    manager.init();

    expect(styleSpy).toHaveBeenCalledTimes(1);
    expect(overlaySpy).toHaveBeenCalledTimes(1);
    // initOverlay must receive the EXACT object initStyleDelegation returned —
    // if the wiring recomputed defaults instead, this reference check fails.
    expect(overlaySpy.mock.calls[0][0]).toBe(sentinel);
  });

  it("the order assertion is order-sensitive: a swapped sequence is rejected", () => {
    const { manager } = makeManagerNoInit();
    const calls: string[] = [];
    for (const name of PHASES) {
      vi.spyOn(HeatmapManager.prototype, name).mockImplementation(function (
        this: any,
        ...args: unknown[]
      ) {
        calls.push(name);
        const host = this as HeatmapManager;
        switch (name) {
          case "initPersistence":
            return initMethods.initPersistence(host);
          case "initStyleDelegation":
            return initMethods.initStyleDelegation(host);
          case "initOverlay": {
            const defaults = args[0] as Parameters<typeof initMethods.initOverlay>[1];
            return initMethods.initOverlay(host, defaults);
          }
          case "initEventSubscriptions":
            return initMethods.initEventSubscriptions(host);
          case "initCaches":
            return initMethods.initCaches(host);
          case "initFilterHost":
            return initMethods.initFilterHost(host);
        }
      });
    }

    manager.init();

    // The REAL init() body ran (no fake body replaces it): its sequence is the
    // pinned order.
    const CANONICAL = [...PHASES];
    expect(calls).toEqual(CANONICAL);
    // The matcher discrimination below is only a proof while the reversed order
    // differs from the canonical one; pin that premise so a future reorder into
    // a palindrome cannot silently turn it into a tautology.
    expect([...CANONICAL].reverse()).not.toEqual(CANONICAL);
    // The matcher itself discriminates: the same assertion on a swapped
    // sequence throws. This pins the sensitivity proof directly instead of
    // trusting not.toEqual plus a spot check of one call.
    expect(() => expect([...CANONICAL].reverse()).toEqual(CANONICAL)).toThrow();
    // Independent of the mocks: read the REAL init() body and require the
    // phase calls in PHASES order. A reordered body fails here directly; a
    // swapped copy of the captured sequence could not show that, it would only
    // re-check its own data.
    const body = HeatmapManager.prototype.init.toString();
    const positions = PHASES.map(name => body.indexOf(`this.${name}(`));
    expect(
      positions.every(at => at >= 0),
      body,
    ).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });
});

describe("initScan — the settle scan belongs to the control's timers", () => {
  it("drops the settle scan when the timer owner is disposed", async () => {
    vi.useFakeTimers();
    try {
      const { initScan } = await import("#control/HeatmapControl/ui/index.js");
      const mgr = makeManager();
      const ctrl = makeCtrl(mgr);

      const cleanup = initScan(ctrl);

      // The 0ms settle pass is the control's timer, not a bare setTimeout:
      // disposing the owner drops it, so a removed control never re-enters
      // scan() just to have its own done flag refuse the work.
      expect(ctrl.timers.names()).toContain("settle-scan");
      ctrl.timers.dispose();
      expect(ctrl.timers.names()).toEqual([]);
      vi.advanceTimersByTime(10);
      expect(ctrl.timers.names()).toEqual([]);
      cleanup();
    } finally {
      vi.useRealTimers();
    }
  });
});
