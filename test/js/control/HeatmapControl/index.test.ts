// Verifies the entry's lazy manager contract: a throw inside
// HeatmapManager.init() must leave the half-initialised manager reachable, so
// destroy() can release the subscriptions init() already made.
//
// The IIFE at the bottom of index.ts mounts the control at import time, which
// is why every other HeatmapControl test stops at the manager. This file
// follows test/js/control/ScaleControl/index.test.ts: install a minimal L.Control and
// map before importing the entry, then reach the instance through the map.
// `addTo` records the control without running onAdd — buildDom needs the full
// Leaflet runtime and is covered by the browser suite; the lazy getter and
// destroy() do not. Each test re-imports the entry, so every test gets its
// own freshly mounted control — no test depends on mount order.
import { asDouble } from "#test/fixture.js";
import { makeConfig } from "../configFixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  FilterHostRegistration,
  FilterSourceHost,
  LayerFilter,
} from "#core/layer/index.js";
import { bindFilterPersistence } from "#core/layer/runtime/filterRuntime.js";
import type { HeatmapManager } from "#control/HeatmapControl/manager/index.js";

/** The filter command union `dispatchFilter` accepts; named through the
 *  registration seam below rather than imported as a dead test-only type. */
type CommandOf = Parameters<FilterRuntime["dispatchFilter"]>[0];
type FilterRuntime = ReturnType<typeof bindFilterPersistence>;

type CapturedControl = {
  log: { warn: (...args: unknown[]) => void };
  manager: unknown;
  mgr: unknown;
  timers: { isDisposed: boolean };
  startScan: () => void;
  destroy: () => void;
};

type CanvasStub = {
  unregister: () => void;
  dispose: () => void;
};

let captured: CapturedControl | null = null;
/** The manager class the ENTRY module resolves — read after vi.resetModules(),
 *  because a top-level import would spy on a pre-reset copy of the class. */
let ManagerCls: typeof HeatmapManager;
/** Arm a failing `map.on` for the next manager init; null during import. */
let failOnEvent: string | null = null;

class MockMap {
  foliplus: Record<string, unknown>;
  handlers: Record<string, Array<(...args: unknown[]) => void>> = {};
  readonly canvases: CanvasStub[] = [];
  readonly runtime: ReturnType<typeof bindFilterPersistence>;

  constructor() {
    this.foliplus = {
      layerApi: {
        layers: [],
        createCanvas: vi.fn(() => {
          const stub: CanvasStub = {
            id: "heatmap-canvas",
            element: document.createElement("canvas"),
            context: null,
            register: vi.fn(),
            unregister: vi.fn(),
            setVisible: vi.fn(),
            dispose: vi.fn(),
            hooks: { before: [], after: [] },
          } as CanvasStub;
          this.canvases.push(stub);
          return stub;
        }),
        createLayers: vi.fn(),
        forEachFeature: vi.fn(() => {}),
        getLayersByType: vi.fn(() => []),
        getLayerPanes: vi.fn(() => []),
        registerLayer: vi.fn(() => null),
        unregisterLayer: vi.fn(() => true),
        deleteLayer: vi.fn(() => false),
        forgetSavedOrder: vi.fn(() => false),
        deletePersistedLayerState: vi.fn(() => false),
        bringLayerToFront: vi.fn(),
        setVisible: vi.fn(() => false),
        markLayerUpdated: vi.fn(() => false),
        clearPersisted: vi.fn(() => false),
      },
    };
    // A runtime-backed public filter face for the mock map's layerApi: the
    // entry's manager registers/reads through these exactly as in production.
    const runtime = bindFilterPersistence(this, {
      read: () => undefined,
      write: () => {},
    });
    this.runtime = runtime;
    Object.assign(this.foliplus.layerApi as Record<string, unknown>, {
      registerFilterHost: (registration: unknown) =>
        runtime.registerFilterHost(asDouble<FilterHostRegistration>(registration)),
      setFilterDeclaration: (layerId: string, source: string, declared: unknown) =>
        runtime.setFilterDeclaration(layerId, source, asDouble<LayerFilter>(declared)),
      getFilterValue: (layerId: string, source: string) =>
        runtime.getFilter(layerId, source),
      getFilterSlot: (layerId: string, source: string) =>
        runtime.getFilterSlot(layerId, source),
      getFilterModel: (layerId: string, source: string) =>
        runtime.getFilterModel(layerId, source),
      dispatch: (command: { kind: string }) =>
        command.kind.startsWith("filter")
          ? runtime.dispatchFilter(asDouble<CommandOf>(command), () => true)
          : { ok: false, reason: "dispatch.notAttached" },
    });
  }

  on(type: string, fn: (...args: unknown[]) => void): this {
    if (type === failOnEvent) throw new Error(`map.on("${type}") failed`);
    (this.handlers[type] ??= []).push(fn);
    return this;
  }
  off(type: string, fn: (...args: unknown[]) => void): this {
    this.handlers[type] = (this.handlers[type] ?? []).filter(f => f !== fn);
    return this;
  }
  getContainer(): HTMLElement {
    return document.createElement("div");
  }
  getBounds(): { contains: () => boolean } {
    return { contains: () => true };
  }
  getZoom(): number {
    return 8;
  }
  hasLayer(): boolean {
    return false;
  }
  addLayer(): this {
    return this;
  }
  removeLayer(): this {
    return this;
  }
}

class MockControl {
  options: Record<string, unknown>;

  constructor(options: Record<string, unknown> = {}) {
    this.options = options;
  }
  addTo(_map: unknown): this {
    captured = asDouble<CapturedControl>(this);
    return this;
  }
}

describe("HeatmapControl entry — half-initialised manager", () => {
  let ctrl: CapturedControl;
  let mockMap: MockMap;

  /** Fresh entry import per test: the IIFE mounts a NEW control each time, so
   *  every test starts from a never-built instance and none depends on mount
   *  order — each passes alone and under --sequence.shuffle. */
  const mount = async () => {
    captured = null;
    window.CONFIG = makeConfig("HeatmapControl");
    window.L = { Control: MockControl };
    mockMap = new MockMap();
    window.map = mockMap;
    vi.resetModules();
    await import("#control/HeatmapControl/index.js");
    ManagerCls = (await import("#control/HeatmapControl/manager/index.js"))
      .HeatmapManager;
    expect(captured, "the IIFE should have mounted the control").not.toBeNull();
    ctrl = captured!;
  };

  beforeEach(mount);
  afterEach(() => {
    failOnEvent = null;
    vi.restoreAllMocks();
  });

  it("destroy() on a never-built control must not resolve the lazy getter", () => {
    const initSpy = vi.spyOn(ManagerCls.prototype, "init");
    expect(ctrl.manager).toBeNull();
    expect(() => ctrl.destroy()).not.toThrow();
    // The getter would construct AND init a manager here — destroying a
    // control that never mounted must not do that.
    expect(initSpy).not.toHaveBeenCalled();
    expect(ctrl.manager).toBeNull();
  });

  it("destroy() releases a built manager once; a second destroy never rebuilds", () => {
    const initSpy = vi.spyOn(ManagerCls.prototype, "init");
    const disposeSpy = vi.spyOn(
      asDouble<{ timers: { dispose: () => void } }>(ctrl).timers,
      "dispose",
    );
    expect(ctrl.mgr).toBeDefined();
    expect(initSpy).toHaveBeenCalledTimes(1);
    ctrl.destroy();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(ctrl.manager).toBeNull();
    // destroy() must not touch the lazy getter: a second teardown on an
    // already-destroyed control would otherwise build + init + tear down a
    // fresh manager for nothing.
    ctrl.destroy();
    expect(initSpy).toHaveBeenCalledTimes(1);
    expect(ctrl.manager).toBeNull();
  });

  it("re-add installs a fresh timer owner so the settle scan still runs", async () => {
    // destroy() disposes the timer owner, and a disposed owner drops every
    // late schedule. buildDom() calls startScan() on each add, so the re-add
    // must install a new owner before initScan schedules the settle pass —
    // otherwise a removed-then-added control never runs its final scan.
    vi.useFakeTimers();
    try {
      // The entry setup installed the real per-map HintManager; spy on its
      // `set` so the settle pass is observable without building hint DOM.
      const hintSet = vi
        .spyOn(
          asDouble<{ set: (...args: unknown[]) => void }>(mockMap.foliplus.hint),
          "set",
        )
        .mockImplementation(() => {});
      const before = ctrl.timers;
      ctrl.destroy();
      expect(before.isDisposed).toBe(true);

      ctrl.startScan();
      expect(ctrl.timers).not.toBe(before);
      expect(ctrl.timers.isDisposed).toBe(false);

      await vi.advanceTimersByTimeAsync(0);
      // The settle pass ran and reported the empty map (no point layers on the
      // mock map, no mounted LayerControl).
      expect(hintSet).toHaveBeenCalledTimes(1);
      expect(hintSet).toHaveBeenCalledWith(
        "HeatmapControl",
        "",
        "HeatmapControl.no_layercontrol",
        { duration: 4000 },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the manager reachable when init() throws, so destroy() releases it", () => {
    failOnEvent = "zoomstart";
    // destroy() reports isolated step failures instead of throwing; keep the
    // expected report out of the test output.
    vi.spyOn(ctrl.log, "warn").mockImplementation(() => {});

    expect(() => ctrl.mgr).toThrow('map.on("zoomstart") failed');

    const mgr = ctrl.manager as { removeExportListener: () => void } | null;
    expect(mgr, "a throwing init() must not drop the manager").not.toBeNull();
    // A later read reuses the stored manager instead of retrying init().
    expect(ctrl.mgr).toBe(mgr);

    const dispose = vi.spyOn(mgr!, "removeExportListener");
    expect(() => ctrl.destroy()).not.toThrow();
    expect(
      dispose,
      "the export subscription init() made must be released",
    ).toHaveBeenCalledTimes(1);
    // Teardown ran to the tail: the overlay created before the throw is gone.
    expect(mockMap.canvases.at(-1)!.dispose).toHaveBeenCalledTimes(1);
    expect(ctrl.manager).toBeNull();

    failOnEvent = null;
  });

  it("destroy() unregisters every filter host the manager registered", () => {
    const mgr = ctrl.mgr as HeatmapManager;
    const store = mockMap.runtime;
    mgr.ensureFilterHost("points");
    mgr.ensureFilterHost("other");
    expect(store.sources(mgr.layerId)).toEqual(["points", "other"]);

    ctrl.destroy();

    // The control is gone but the map-level store survives: no stale host may
    // keep holding the destroyed manager (or answer probes for its old id).
    expect(store.sources(mgr.layerId)).toEqual([]);
    expect(ctrl.manager).toBeNull();
  });

  it("a fresh control must release the old host before re-registering", () => {
    const first = ctrl.mgr as HeatmapManager;
    const runtime = mockMap.runtime;
    const oldHost = {
      normalize: (filter: unknown) => filter,
      apply: () => {},
      invalidate: () => {},
      dimensions: () => [{ key: "old", caption: "old" }],
    };
    const staleRelease = runtime.registerFilterHost({
      layerId: first.layerId,
      source: "points",
      contractVersion: 1,
      host: asDouble<FilterSourceHost>(oldHost),
    });
    ctrl.destroy();

    const freshHost = {
      normalize: (filter: unknown) => filter,
      apply: () => {},
      invalidate: () => {},
      dimensions: () => [{ key: "new", caption: "new" }],
    };
    const refusedRelease = runtime.registerFilterHost({
      layerId: first.layerId,
      source: "points",
      contractVersion: 1,
      host: asDouble<FilterSourceHost>(freshHost),
    });
    // The stale host still owns the channel: the fresh registration is refused
    // and the refused disposer cannot steal it.
    expect(runtime.getFilterModel(first.layerId, "points")?.dimensions).toEqual([
      { key: "old", caption: "old" },
    ]);
    refusedRelease();
    staleRelease();

    const freshRelease = runtime.registerFilterHost({
      layerId: first.layerId,
      source: "points",
      contractVersion: 1,
      host: asDouble<FilterSourceHost>(freshHost),
    });
    expect(runtime.sources(first.layerId)).toEqual(["points"]);
    expect(runtime.getFilterModel(first.layerId, "points")?.dimensions).toEqual([
      { key: "new", caption: "new" },
    ]);
    freshRelease();
    expect(runtime.sources(first.layerId)).toEqual([]);
  });
});
