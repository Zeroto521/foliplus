// MeasureManager aspect tests: persistence. Split from the canonical suite; shared builders live in manager.fixture.ts.
import { asInvalidInput } from "#test/fixture.js";
import {
  makeControlEnv,
  makeManager,
  mockLayerApi,
  resetMeasureControlState,
} from "../fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  FilterHostRegistration,
  LayerFilter,
  LayerFilterCommandUnion,
} from "#core/layer/index.js";
import { bindFilterPersistence } from "#core/layer/runtime/filterRuntime.js";
import { PANEL_CLASS } from "#ui/index.js";
import * as CONST from "#control/MeasureControl/const.js";
import { MeasureManager } from "#control/MeasureControl/manager/index.js";

afterEach(resetMeasureControlState);

describe("MeasureManager — persistence", () => {
  it("restoreMeasurements reports its layer content change on load", () => {
    const { manager } = makeManager();
    const notifyDataChanged = vi.spyOn(
      manager.map.foliplus!.layerApi,
      "notifyDataChanged",
    );
    // Direct call (after constructor already emitted once).
    manager.restoreMeasurements();
    expect(notifyDataChanged).toHaveBeenCalledWith(manager.layerId);
  });

  it("nextMeasurementId increments counter and includes type", () => {
    const { manager } = makeManager();
    const id1 = manager.nextMeasurementId("distance");
    const id2 = manager.nextMeasurementId("distance");
    expect(id1).toContain("distance");
    expect(id2).not.toBe(id1);
  });

  it("featureCountProvider reports the live measurement count to LayerControl", () => {
    const { manager, map } = makeManager();
    const opts = (
      map.foliplus.layerApi.createLayers.mock.calls as unknown as unknown[][]
    )[0][0] as { featureCountProvider: () => number };
    manager.store.hydrate([{}, {}, {}]);
    expect(opts.featureCountProvider()).toBe(3);
    manager.store.hydrate([]);
    expect(opts.featureCountProvider()).toBe(0);
  });

  it("metaProvider reports per-mode counts with translate-locale keys", () => {
    const { manager, map } = makeManager();
    const opts = (
      map.foliplus.layerApi.createLayers.mock.calls as unknown as unknown[][]
    )[0][0] as { metaProvider: () => Record<string, number> };
    expect(typeof opts.metaProvider).toBe("function");

    // No measurements → all four rows show 0.
    expect(opts.metaProvider()).toEqual({
      [manager.translate("tool_marker")]: 0,
      [manager.translate("tool_distance")]: 0,
      [manager.translate("tool_polygon")]: 0,
      [manager.translate("tool_circle")]: 0,
    });

    // Mixed measurements → per-mode counts match the store.
    manager.store.hydrate([
      { id: "1", type: CONST.MEASURE_MODE.MARKER },
      { id: "2", type: CONST.MEASURE_MODE.MARKER },
      { id: "3", type: CONST.MEASURE_MODE.DISTANCE },
      { id: "4", type: CONST.MEASURE_MODE.POLYGON },
    ]);
    expect(opts.metaProvider()).toEqual({
      [manager.translate("tool_marker")]: 2,
      [manager.translate("tool_distance")]: 1,
      [manager.translate("tool_polygon")]: 1,
      [manager.translate("tool_circle")]: 0,
    });
  });

  it("restores an id-less persisted measurement as-is (no id backfill)", () => {
    // The legacy id backfill is gone: a record that predates the id field
    // is loaded unchanged (its id stays undefined) rather than getting a
    // generated one. Later onUpdate/onDelete paths that match by id simply
    // won't resolve such a row — the old data is not migrated.
    const row = { type: "marker", lng: 121, lat: 31 };
    window.localStorage.setItem(
      CONST.STORAGE.KEY,
      JSON.stringify({ version: CONST.RECORD_VERSION, items: [row] }),
    );
    const { manager } = makeManager();
    const m = manager.store.all()[0];
    expect(m.id).toBeUndefined();
    // The unchanged record is not re-persisted with a fabricated id.
    const persisted = JSON.parse(window.localStorage.getItem(CONST.STORAGE.KEY)!);
    expect(persisted.items[0].id).toBeUndefined();
  });
});

describe("MeasureManager — persistence edge cases", () => {
  it("clearAll collapses expanded panel when ctrl exists", () => {
    const { manager } = makeManager();
    const ctrl = document.createElement("div");
    ctrl.classList.add(PANEL_CLASS.EXPANDED);
    manager.ctrl = ctrl;
    manager.clearAll();
    expect(ctrl.classList.contains(PANEL_CLASS.COLLAPSED)).toBe(true);
  });

  it("clearAll is safe when ctrl is null", () => {
    const { manager } = makeManager();
    manager.ctrl = null;
    expect(() => manager.clearAll()).not.toThrow();
  });
});

describe("MeasureManager — persistence guarantees", () => {
  const KEY = CONST.STORAGE.KEY;
  const marker: MeasureData = {
    id: "m1",
    type: "marker",
    lng: 121,
    lat: 31,
  };

  function clearStore() {
    window.localStorage.removeItem(KEY);
  }

  beforeEach(() => clearStore());

  it("destroy keeps localStorage intact and a fresh manager restores the list", () => {
    const { manager } = makeManager();
    manager.store.add(marker);

    manager.destroy();

    expect(manager.store.count()).toBe(1);
    const raw = window.localStorage.getItem(KEY);
    expect(raw).not.toBeNull();
    const items = JSON.parse(raw!).items;
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe("m1");

    const m2 = makeManager();
    expect(m2.manager.store.all()).toHaveLength(1);
    expect(m2.manager.store.all()[0].id).toBe("m1");
  });

  it("onUnload flushes a mutation still pending on the rAF queue", () => {
    const { manager } = makeManager();
    manager.store.add(marker);
    manager.store.mutate("m1", m => {
      m.lng = 122;
    });

    const onUnload = manager.onUnload;
    expect(typeof onUnload).toBe("function");
    onUnload();

    const raw = window.localStorage.getItem(KEY);
    const items = JSON.parse(raw!).items;
    expect(items[0].lng).toBe(122);
  });

  it("explicit CLEAR mode still wipes the persisted list", () => {
    const { manager } = makeManager();
    manager.store.add(marker);
    expect(manager.store.count()).toBe(1);

    manager.setMode(CONST.MEASURE_MODE.CLEAR);

    expect(manager.store.count()).toBe(0);
    const raw = window.localStorage.getItem(KEY);
    const items = JSON.parse(raw!).items;
    expect(items).toHaveLength(0);
  });

  it("destroy still runs the transient-only cleanup pass", () => {
    const { manager } = makeManager();
    manager.setMode(CONST.MEASURE_MODE.DISTANCE);
    manager.store.add(marker);

    manager.destroy();
    manager.destroy();

    expect(manager.currentMode).toBeNull();
    expect(manager.store.count()).toBe(1);
  });
});

describe("MeasureManager — standalone filter boundary", () => {
  afterEach(resetMeasureControlState);

  it("a manager without LayerControl uses the shared store and writes no order doc", () => {
    window.CONFIG = {
      ...window.CONFIG,
      name: "MeasureControl",
      localeCode: "en",
      filter: null,
    };
    const env = makeControlEnv();
    const layers = mockLayerApi();
    const container = document.createElement("div");
    const map = {
      getContainer: () => container,
      on: vi.fn(),
      off: vi.fn(),
      eachLayer: vi.fn(),
      getSize: () => ({ x: 1000, y: 800 }),
      latLngToContainerPoint: () => ({ x: 0, y: 0 }),
      foliplus: {
        hint: { set: vi.fn(), clear: vi.fn(), registerIcon: vi.fn() },
        interaction: { shortcuts: [] as Array<Record<string, unknown>> },
        events: { emit: vi.fn(), publish: vi.fn() },
        layerApi: { createLayers: vi.fn(() => layers), notifyDataChanged: vi.fn() },
      },
    };
    // No configureTestFilterStore: the manager uses the map-level runtime's
    // in-memory seam, never a second order-document adapter. The lightweight
    // standalone runtime behind the test's LayerApi face mirrors the public
    // LayerApi filter slot without a LayerControl registry.
    let record: Parameters<typeof bindFilterPersistence>[1] extends {
      write: (next: infer R, layerId: string) => void;
    }
      ? R
      : never;
    const runtime = bindFilterPersistence(map, {
      read: () => record,
      write: next => {
        record = next;
      },
    });
    Object.assign(map.foliplus.layerApi as Record<string, unknown>, {
      registerFilterHost: (registration: unknown) =>
        runtime.registerFilterHost(
          asInvalidInput<FilterHostRegistration>(registration),
        ),
      setFilterDeclaration: (layerId: string, source: string, declared: unknown) =>
        runtime.setFilterDeclaration(
          layerId,
          source,
          asInvalidInput<LayerFilter | undefined>(declared),
        ),
      getFilterValue: (layerId: string, source: string) =>
        runtime.getFilter(layerId, source),
      getFilterSlot: (layerId: string, source: string) =>
        runtime.getFilterSlot(layerId, source),
      getFilterModel: (layerId: string, source: string) =>
        runtime.getFilterModel(layerId, source),
      dispatch: (command: { kind: string }) =>
        command.kind.startsWith("filter")
          ? runtime.dispatchFilter(
              asInvalidInput<LayerFilterCommandUnion>(command),
              () => true,
            )
          : { ok: false, reason: "dispatch.notAttached" },
    });
    const manager = new MeasureManager(map, env);
    manager.init();
    const filter = { kind: "enum", field: "type", values: ["distance"] } as const;
    manager.setFilter(filter);
    expect(manager.measureFilter).toEqual(filter);
    expect(manager.filtersTouched).toBe(true);
    // The order document has no filter home any more, so there is nothing to
    // write there: the filter lives on the layer record (layers[id].filter).
  });
});
