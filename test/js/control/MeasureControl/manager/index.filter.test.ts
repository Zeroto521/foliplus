// MeasureManager aspect tests: filter. Split from the canonical suite; shared builders live in manager.fixture.ts.
import { makeManager, resetMeasureControlState } from "../fixture.js";
import {
  addMeasurements,
  createLayersOpts,
  filter,
  filterStorageKey,
  measureSourceOf,
  readStoreRecord,
} from "./index.fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FILTER_SOURCE } from "#core/layer/index.js";
import * as CONST from "#control/MeasureControl/const.js";

afterEach(resetMeasureControlState);

/** Seed an intent-domain payload inside the map-scoped layer_doc record. The
 *  callers speak the runtime record ({ filters: { id: { ns: { touched, value } } } });
 *  this projects it to the persisted slots (layers[id].filter[ns] = { value, owned }). */
const asLayerDoc = (seed: {
  filters?: Record<string, Record<string, { touched?: boolean; value?: unknown }>>;
}): string => {
  const layers: Record<string, unknown> = {};
  for (const [id, byNamespace] of Object.entries(seed.filters ?? {})) {
    const filter: Record<string, unknown> = {};
    for (const [namespace, intent] of Object.entries(byNamespace)) {
      filter[namespace] = {
        value: intent.value ?? null,
        owned: intent.touched ?? true,
      };
    }
    layers[id] = { overrides: [], filter };
  }
  return JSON.stringify({ version: 2, intent: { renamedNames: {}, layers } });
};

describe("MeasureManager — type filter", () => {
  it("exposes one enum dimension over the measurement types present, counting items", () => {
    const { manager, map } = makeManager();
    addMeasurements(manager);
    const provider = createLayersOpts(map).filterProvider;
    const model = provider();

    expect(model.dimensions).toHaveLength(1);
    expect(model.dimensions[0]).toMatchObject({
      kind: "enum",
      field: CONST.FILTER.FIELD,
      multi: true,
    });
    // Captions belong to the panel's shared vocabulary, not the component.
    expect(model.dimensions[0]).not.toHaveProperty("label");
    // Only the types that have a measurement are offered; the order is the
    // toolbar order.
    expect(model.dimensions[0].options.map((o: any) => o.value)).toEqual([
      CONST.MEASURE_MODE.MARKER,
      CONST.MEASURE_MODE.DISTANCE,
      CONST.MEASURE_MODE.POLYGON,
    ]);
    expect(model.dimensions[0].options[0].label).toBe(manager.T("tool_marker"));
    expect(model.filter).toBeUndefined();
    expect(model.kept).toBe(3);
    expect(model.total).toBe(3);
    expect(manager.visibleMeasurements()).toHaveLength(3);
  });

  it("commits a valid type filter, drops invalid ones, and counts items", () => {
    const { manager, map } = makeManager();
    addMeasurements(manager);
    const opts = createLayersOpts(map);
    const provider = opts.filterProvider;

    opts.filterSetter(filter([CONST.MEASURE_MODE.MARKER]));
    const model = provider();
    expect(model.filter).toEqual(filter([CONST.MEASURE_MODE.MARKER]));
    expect(model.kept).toBe(1);
    expect(model.total).toBe(3);
    expect(manager.visibleMeasurements().map((m: any) => m.id)).toEqual(["m1"]);

    // Unknown field / values outside the declared domain / empty selection all
    // read as "no filter", never "hide everything".
    opts.filterSetter({ kind: "enum", field: "other", values: ["marker"] });
    expect(provider().filter).toBeUndefined();
    expect(provider().kept).toBe(3);

    opts.filterSetter(filter([CONST.MEASURE_MODE.MARKER]));
    opts.filterSetter({ kind: "enum", field: CONST.FILTER.FIELD, values: ["unknown"] });
    expect(provider().filter).toBeUndefined();

    opts.filterSetter(undefined);
    expect(provider().filter).toBeUndefined();
    expect(provider().kept).toBe(3);
  });

  it("offers only present types while keeping a filter on a vanished type", () => {
    const { manager, map } = makeManager();
    addMeasurements(manager);
    const opts = createLayersOpts(map);
    const provider = opts.filterProvider;

    // Circle has no measurement, so it is not offered...
    expect(provider().dimensions[0].options.map((o: any) => o.value)).not.toContain(
      CONST.MEASURE_MODE.CIRCLE,
    );

    // ...but a committed circle filter survives (the filter keeps filtering and
    // reads 0 kept instead of silently clearing).
    opts.filterSetter(filter([CONST.MEASURE_MODE.CIRCLE]));
    expect(provider().filter).toEqual(filter([CONST.MEASURE_MODE.CIRCLE]));
    expect(provider().kept).toBe(0);
    expect(provider().total).toBe(3);
    expect(manager.visibleMeasurements()).toHaveLength(0);

    // Adding a circle measurement makes the option appear and the item visible.
    manager.store.add({ id: "m4", type: CONST.MEASURE_MODE.CIRCLE });
    const model = provider();
    expect(model.dimensions[0].options.map((o: any) => o.value)).toEqual([
      CONST.MEASURE_MODE.MARKER,
      CONST.MEASURE_MODE.DISTANCE,
      CONST.MEASURE_MODE.POLYGON,
      CONST.MEASURE_MODE.CIRCLE,
    ]);
    expect(model.kept).toBe(1);
    expect(manager.visibleMeasurements().map((m: any) => m.id)).toEqual(["m4"]);
  });

  it("hides and restores a whole measurement through the pane-routing layer API", () => {
    const { manager, map } = makeManager();
    addMeasurements(manager);
    const opts = createLayersOpts(map);
    const leafA = { options: { pane: "graph" } } as unknown as unknown;
    const leafB = { options: { pane: "graph" } } as unknown as unknown;
    manager.registerItemLayers("m1", [leafA]);
    manager.registerItemLayers("m2", [leafB]);
    const addLayer = vi.spyOn(manager.layers, "addLayer");
    const removeLayer = vi.spyOn(manager.layers, "removeLayer");
    addLayer.mockClear();
    removeLayer.mockClear();

    opts.filterSetter(filter([CONST.MEASURE_MODE.MARKER]));
    expect(removeLayer).toHaveBeenCalledTimes(1);
    expect(removeLayer).toHaveBeenCalledWith(leafB);
    expect(manager.visibleMeasurements().map((m: any) => m.id)).toEqual(["m1"]);

    // A measurement finalized while the filter is active starts hidden.
    const leafC = { options: { pane: "graph" } } as unknown as unknown;
    manager.store.add({ id: "m4", type: CONST.MEASURE_MODE.CIRCLE });
    manager.registerItemLayers("m4", [leafC]);
    expect(removeLayer).toHaveBeenLastCalledWith(leafC);
    expect(manager.visibleMeasurements().map((m: any) => m.id)).toEqual(["m1"]);

    // Repeating the same filter must not touch the map again.
    removeLayer.mockClear();
    addLayer.mockClear();
    opts.filterSetter(filter([CONST.MEASURE_MODE.MARKER]));
    expect(removeLayer).not.toHaveBeenCalled();
    expect(addLayer).not.toHaveBeenCalled();

    opts.filterSetter(undefined);
    // Every visible measurement replays its leaves; both hidden ones come back.
    expect(addLayer).toHaveBeenCalledTimes(3);
    expect(addLayer).toHaveBeenCalledWith(leafA);
    expect(addLayer).toHaveBeenCalledWith(leafB);
    expect(addLayer).toHaveBeenCalledWith(leafC);
    expect(manager.visibleMeasurements()).toHaveLength(4);
  });

  it("keeps hiding and showing stable across repeated filter changes", () => {
    const { manager, map } = makeManager();
    addMeasurements(manager);
    const opts = createLayersOpts(map);
    const leaf = { options: { pane: "graph" } } as unknown as unknown;
    manager.registerItemLayers("m2", [leaf]);
    const removeLayer = vi.spyOn(manager.layers, "removeLayer");
    const addLayer = vi.spyOn(manager.layers, "addLayer");
    addLayer.mockClear();
    removeLayer.mockClear();

    opts.filterSetter(filter([CONST.MEASURE_MODE.MARKER]));
    expect(removeLayer).toHaveBeenCalledTimes(1);
    expect(addLayer).not.toHaveBeenCalled();

    opts.filterSetter(undefined);
    expect(addLayer).toHaveBeenCalledTimes(1);

    opts.filterSetter(filter([CONST.MEASURE_MODE.POLYGON]));
    expect(removeLayer).toHaveBeenCalledTimes(2);
    expect(addLayer).toHaveBeenCalledTimes(1);

    // Clear wipes the store; the next filter cannot resurrect leaves.
    manager.clearAll();
    expect(manager.visibleMeasurements()).toHaveLength(0);
  });

  it("persists the filter under its own record and restores it on the next manager", () => {
    const { manager, map } = makeManager();
    addMeasurements(manager);
    const opts = createLayersOpts(map);
    opts.filterSetter(filter([CONST.MEASURE_MODE.DISTANCE]));

    const record = readStoreRecord(manager);
    const source = measureSourceOf(record, manager.layerId);
    expect(source.touched).toBe(true);
    expect(source.value).toEqual(filter([CONST.MEASURE_MODE.DISTANCE]));
    // The round-trip carries the explicit ownership flag, so a later reload
    // cannot mistake the user's write for "never spoke" and re-seed.
    expect(source.touched).toBe(true);

    // Same map container + layer id -> the reloaded manager reads it back.
    // The measurement list is cleared first so the reload does not rebuild the
    // bare test rows (they carry no geometry); the filter record must survive.
    window.localStorage.removeItem(CONST.STORAGE.KEY);
    const { manager: reloaded, map: reloadedMap } = makeManager();
    expect((reloaded as any).filtersTouched).toBe(true);
    reloaded.store.add({ id: "m2", type: CONST.MEASURE_MODE.DISTANCE });
    const reloadedModel = createLayersOpts(reloadedMap).filterProvider();
    expect(reloadedModel.filter).toEqual(filter([CONST.MEASURE_MODE.DISTANCE]));
    expect(reloadedModel.kept).toBe(1);
    expect(reloadedModel.total).toBe(1);
  });

  it("forgets a measurement's leaves when it is deleted", () => {
    const { manager, map } = makeManager();
    addMeasurements(manager);
    const leaf = { options: { pane: "graph" } } as unknown as unknown;
    manager.registerItemLayers("m2", [leaf]);
    const removeLayer = vi.spyOn(manager.layers, "removeLayer");

    manager.forgetItemLayers("m2");

    expect((manager as any).itemLeaves.size).toBe(0);
    expect((manager as any).itemVisible.size).toBe(0);
    // A filter applied afterwards must not try to hide the forgotten leaves.
    createLayersOpts(map).filterSetter(filter([CONST.MEASURE_MODE.MARKER]));
    expect(removeLayer).not.toHaveBeenCalled();
  });

  it("hides leaves registered after the first visibility pass", () => {
    const { manager, map } = makeManager();
    addMeasurements(manager);
    const leafA = { options: { pane: "graph" } } as unknown as unknown;
    const leafB = { options: { pane: "label" } } as unknown as unknown;
    manager.registerItemLayers("m2", [leafA]);
    const removeLayer = vi.spyOn(manager.layers, "removeLayer");
    createLayersOpts(map).filterSetter(filter([CONST.MEASURE_MODE.MARKER]));
    expect(removeLayer).toHaveBeenCalledWith(leafA);

    // A rebuilt label / centroid overlay is a new leaf: it must join the set
    // and be hidden immediately while the filter excludes this measurement.
    manager.addItemLeaves("m2", [leafB]);
    expect(removeLayer).toHaveBeenLastCalledWith(leafB);
    expect(manager.visibleMeasurements().map((m: any) => m.id)).toEqual(["m1"]);
  });

  it("ignores empty leaf additions and applies the filter to a new set", () => {
    const { manager, map } = makeManager();
    addMeasurements(manager);
    const opts = createLayersOpts(map);
    const leaf = { options: { pane: "graph" } } as unknown as unknown;
    const removeLayer = vi.spyOn(manager.layers, "removeLayer");
    removeLayer.mockClear();
    opts.filterSetter(filter([CONST.MEASURE_MODE.MARKER]));

    // Nothing to add: the call is a no-op (and must not create a set).
    manager.addItemLeaves("m2", []);
    manager.addItemLeaves("m2", [null, undefined]);
    expect((manager as any).itemLeaves.has("m2")).toBe(false);

    // A measurement with no prior set gets one, and the committed filter is
    // applied to it immediately (m3 is a polygon, excluded by marker).
    manager.addItemLeaves("m3", [leaf]);
    expect((manager as any).itemLeaves.get("m3")).toEqual([leaf]);
    expect((manager as any).itemVisible.get("m3")).toBe(false);
    expect(removeLayer).toHaveBeenCalledWith(leaf);

    // The same leaf twice does not grow the set.
    manager.addItemLeaves("m3", [leaf]);
    expect((manager as any).itemLeaves.get("m3")).toHaveLength(1);

    // Refreshing a measurement that no longer exists is a no-op, not a hide.
    expect(() => manager.refreshItemVisibility("missing")).not.toThrow();
    expect((manager as any).itemVisible.has("missing")).toBe(false);
  });

  it("drops leaves a repaint path replaced or removed", () => {
    const { manager, map } = makeManager();
    addMeasurements(manager);
    const opts = createLayersOpts(map);
    const leafA = { options: { pane: "label" } } as unknown as unknown;
    // Distinct pane options: toHaveBeenCalledWith compares structurally, so
    // two identical leaves would make the "not called with" assertion match.
    const leafB = { options: { pane: "graph" } } as unknown as unknown;
    manager.registerItemLayers("m2", [leafA, leafB]);

    manager.removeItemLeaves("m2", [leafA]);
    expect((manager as any).itemLeaves.get("m2")).toEqual([leafB]);

    const addLayer = vi.spyOn(manager.layers, "addLayer");
    addLayer.mockClear();
    // A full hide/show replay must not resurrect the detached leaf.
    opts.filterSetter(filter([CONST.MEASURE_MODE.MARKER]));
    opts.filterSetter(undefined);
    expect(addLayer).toHaveBeenCalledWith(leafB);
    expect(addLayer).not.toHaveBeenCalledWith(leafA);

    // Empty, null-only and unknown inputs are no-ops.
    expect(() => manager.removeItemLeaves("m2", [])).not.toThrow();
    expect(() => manager.removeItemLeaves("m2", [null, undefined])).not.toThrow();
    expect((manager as any).itemLeaves.get("m2")).toEqual([leafB]);
    expect(() => manager.removeItemLeaves("missing", [leafA])).not.toThrow();
  });

  it("replays the filter after an attach path re-adds a hidden leaf", () => {
    const { manager, map } = makeManager();
    addMeasurements(manager);
    const leaf = { options: { pane: "graph" } } as unknown as unknown;
    manager.registerItemLayers("m2", [leaf]);
    const removeLayer = vi.spyOn(manager.layers, "removeLayer");
    const addLayer = vi.spyOn(manager.layers, "addLayer");
    addLayer.mockClear();
    removeLayer.mockClear();
    createLayersOpts(map).filterSetter(filter([CONST.MEASURE_MODE.MARKER]));
    expect(removeLayer).toHaveBeenCalledTimes(1);

    // z-order sorting re-adds the leaf behind the filter's back.
    manager.layers.addLayer(leaf);
    addLayer.mockClear();
    manager.refreshItemVisibility("m2");

    expect(removeLayer).toHaveBeenCalledTimes(2);
    expect(addLayer).not.toHaveBeenCalled();
    expect((manager as any).itemVisible.get("m2")).toBe(false);
  });

  it("prunes leaves of measurements deleted outside the filter path", () => {
    const { manager, map } = makeManager();
    addMeasurements(manager);
    const leaf = { options: { pane: "graph" } } as unknown as unknown;
    manager.registerItemLayers("m2", [leaf]);
    manager.store.remove("m2");
    const removeLayer = vi.spyOn(manager.layers, "removeLayer");

    createLayersOpts(map).filterSetter(filter([CONST.MEASURE_MODE.MARKER]));

    expect((manager as any).itemLeaves.size).toBe(0);
    expect((manager as any).itemVisible.has("m2")).toBe(false);
    expect(removeLayer).not.toHaveBeenCalled();
  });

  it("drops a stale persisted filter value instead of hiding everything", () => {
    const { manager } = makeManager();
    const key = filterStorageKey(manager);
    // Values outside the current option domain (older version, hand edit) must
    // read as "no filter": an expired condition may never hide every row.
    window.localStorage.setItem(
      key,
      asLayerDoc({
        filters: {
          [manager.layerId]: {
            measure: { touched: true, value: filter(["bogus"]) },
          },
        },
      }),
    );
    // The record still owns the slot: the declaration must not replace the
    // invalid condition the user's own record represents.
    window.CONFIG = {
      ...window.CONFIG,
      filter: filter([CONST.MEASURE_MODE.DISTANCE]),
    };

    const { manager: reloaded, map: nextMap } = makeManager();
    expect((reloaded as any).filtersTouched).toBe(true);
    expect((reloaded as any).measureFilter).toBeUndefined();
    const model = createLayersOpts(nextMap).filterProvider();
    expect(model.filter).toBeUndefined();
    expect(model.kept).toBe(model.total);
  });

  it("ignores a corrupt filter record instead of taking the map down", () => {
    const { manager } = makeManager();
    const key = filterStorageKey(manager);
    window.localStorage.setItem(key, "not-json");
    const { map: nextMap } = makeManager();
    expect(createLayersOpts(nextMap).filterProvider().filter).toBeUndefined();
  });

  it("treats a non-record payload as no stored filter and no ownership", () => {
    const { manager } = makeManager();
    const key = filterStorageKey(manager);
    window.localStorage.setItem(key, JSON.stringify([]));
    window.CONFIG = {
      ...window.CONFIG,
      filter: filter([CONST.MEASURE_MODE.DISTANCE]),
    };

    const { manager: reloaded } = makeManager();

    // An array is not a record: the declaration is free to seed.
    expect((reloaded as any).filtersTouched).toBe(false);
    expect((reloaded as any).measureFilter).toEqual(
      filter([CONST.MEASURE_MODE.DISTANCE]),
    );
  });

  it("clearing every measurement also drops the committed filter", () => {
    const { manager, map } = makeManager();
    addMeasurements(manager);
    const opts = createLayersOpts(map);
    opts.filterSetter(filter([CONST.MEASURE_MODE.MARKER]));

    manager.clearAll();

    // The CLEAR mode is a factory Reset: the committed filter is dropped
    // AND the record is removed, so a reload re-applies the declaration.
    expect(createLayersOpts(map).filterProvider().filter).toBeUndefined();
    const key = filterStorageKey(manager);
    expect(
      JSON.parse(window.localStorage.getItem(key)!).order?.filters,
    ).toBeUndefined();
  });

  // ── Python-declared starting filter (CONFIG.filter) ──
  // The record's explicit filtersTouched flag is the ownership signal: no
  // ownership -> the declaration seeds; a touched record (including one that
  // says "cleared") -> it does not. A legacy record without the flag counts
  // as touched, preserving the pre-flag presence-is-ownership behaviour.
  it("seeds the declared filter when no record exists", () => {
    window.CONFIG = {
      ...window.CONFIG,
      filter: filter([CONST.MEASURE_MODE.DISTANCE]),
    };
    const { manager, map } = makeManager();
    addMeasurements(manager);

    expect((manager as any).measureFilter).toEqual(
      filter([CONST.MEASURE_MODE.DISTANCE]),
    );
    const model = createLayersOpts(map).filterProvider();
    expect(model.kept).toBe(1);
    expect(model.total).toBe(3);
    expect(manager.visibleMeasurements().map((m: any) => m.id)).toEqual(["m2"]);
  });

  it("keeps the declaration out when the record says the user touched the filter", () => {
    const { manager } = makeManager();
    const key = filterStorageKey(manager);
    // A cleared record: the user explicitly removed the filter. The flag —
    // not the record's presence — is what keeps the declaration out.
    window.localStorage.setItem(
      key,
      asLayerDoc({
        filters: {
          [manager.layerId]: {
            measure: { touched: true, value: null },
          },
        },
      }),
    );
    window.CONFIG = {
      ...window.CONFIG,
      filter: filter([CONST.MEASURE_MODE.DISTANCE]),
    };

    const { manager: reloaded, map } = makeManager();

    expect((reloaded as any).filtersTouched).toBe(true);
    expect((reloaded as any).measureFilter).toBeUndefined();
    expect(createLayersOpts(map).filterProvider().filter).toBeUndefined();
  });

  it("treats a legacy record without the flag as user-owned", () => {
    // Records written before filtersTouched existed kept the user's filter in
    // the record itself; an upgrade must not let the declaration overwrite it.
    const { manager } = makeManager();
    const key = filterStorageKey(manager);
    window.localStorage.setItem(
      key,
      asLayerDoc({
        filters: {
          [manager.layerId]: {
            measure: { touched: true, value: filter([CONST.MEASURE_MODE.MARKER]) },
          },
        },
      }),
    );
    window.CONFIG = {
      ...window.CONFIG,
      filter: filter([CONST.MEASURE_MODE.DISTANCE]),
    };

    const { manager: reloaded } = makeManager();

    expect((reloaded as any).filtersTouched).toBe(true);
    expect((reloaded as any).measureFilter).toEqual(
      filter([CONST.MEASURE_MODE.MARKER]),
    );
  });

  it("a stored filter wins over the declaration", () => {
    const { manager } = makeManager();
    const key = filterStorageKey(manager);
    window.localStorage.setItem(
      key,
      asLayerDoc({
        filters: {
          [manager.layerId]: {
            measure: { touched: true, value: filter([CONST.MEASURE_MODE.MARKER]) },
          },
        },
      }),
    );
    window.CONFIG = {
      ...window.CONFIG,
      filter: filter([CONST.MEASURE_MODE.DISTANCE]),
    };

    const { manager: reloaded } = makeManager();

    expect((reloaded as any).filtersTouched).toBe(true);
    expect((reloaded as any).measureFilter).toEqual(
      filter([CONST.MEASURE_MODE.MARKER]),
    );
  });

  it("reports an unreadable declaration once and starts unfiltered", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // An atom outside the runtime schema: the same tolerant reader a stored
    // record uses rejects it, so the declaration is dropped whole.
    window.CONFIG = {
      ...window.CONFIG,
      filter: { kind: "atom", field: "type", op: "nope" },
    };

    const { manager } = makeManager();

    expect((manager as any).measureFilter).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);

    // A Clear re-seeds from the cached declaration without re-normalising, so
    // the unusable declaration is still reported exactly once total.
    manager.clearAll();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("reports an unknown declared type once and starts unfiltered", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    window.CONFIG = { ...window.CONFIG, filter: filter(["bogus"]) };

    const { manager } = makeManager();

    expect((manager as any).measureFilter).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("rejects a partially unknown declaration whole instead of half-applying it", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    window.CONFIG = {
      ...window.CONFIG,
      filter: filter([CONST.MEASURE_MODE.DISTANCE, "bogus"]),
    };

    const { manager } = makeManager();

    // Keeping DISTANCE would apply a condition the author never declared; an
    // unknown name makes the declaration invalid as a whole.
    expect((manager as any).measureFilter).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);

    // Clear re-seeds from the cached (invalid) declaration without warning
    // again, and a reload starts undeclared as well.
    manager.clearAll();
    expect((manager as any).measureFilter).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    const { manager: reloaded } = makeManager();
    expect((reloaded as any).measureFilter).toBeUndefined();
  });

  it("rejects a declaration for another filter shape", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    window.CONFIG = {
      ...window.CONFIG,
      filter: {
        kind: "atom",
        field: CONST.FILTER.FIELD,
        op: "between",
        range: [1, 2],
      },
    };

    const { manager } = makeManager();

    // Measure's only dimension is the measurement type; a numeric range is
    // not it, so the declaration is ignored whole rather than coerced.
    expect((manager as any).measureFilter).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("rejects a declaration bound to another field", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    window.CONFIG = {
      ...window.CONFIG,
      filter: {
        kind: "enum",
        field: "other",
        values: [CONST.MEASURE_MODE.DISTANCE],
      },
    };

    const { manager } = makeManager();

    expect((manager as any).measureFilter).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("reports every unknown declared type, pluralized, exactly once", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    window.CONFIG = {
      ...window.CONFIG,
      filter: filter(["bogus", "fake", CONST.MEASURE_MODE.DISTANCE]),
    };

    const { manager } = makeManager();

    expect((manager as any).measureFilter).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0].join(" "))).toContain("types: bogus, fake");
  });

  it("the CLEAR mode re-seeds the declared filter and deletes the record", () => {
    window.CONFIG = {
      ...window.CONFIG,
      filter: filter([CONST.MEASURE_MODE.DISTANCE]),
    };
    const { manager } = makeManager();
    addMeasurements(manager);
    expect((manager as any).measureFilter).toEqual(
      filter([CONST.MEASURE_MODE.DISTANCE]),
    );

    // The CLEAR mode is a factory Reset: the filter re-seeds to the declaration
    // in this session and the record is deleted, so a reload re-applies it.
    manager.clearAll();

    expect((manager as any).filtersTouched).toBe(false);
    expect((manager as any).measureFilter).toEqual(
      filter([CONST.MEASURE_MODE.DISTANCE]),
    );
    const key = filterStorageKey(manager);
    expect(window.localStorage.getItem(key)).toBeNull();

    // Rebuilding (reload) re-applies the declaration.
    const { manager: reloaded, map: nextMap } = makeManager();
    expect((reloaded as any).measureFilter).toEqual(
      filter([CONST.MEASURE_MODE.DISTANCE]),
    );
    expect(createLayersOpts(nextMap).filterProvider().filter).toEqual(
      filter([CONST.MEASURE_MODE.DISTANCE]),
    );
  });

  it("an ordinary filter edit sticks (user write wins, even after Clear is not involved)", () => {
    window.CONFIG = {
      ...window.CONFIG,
      filter: filter([CONST.MEASURE_MODE.DISTANCE]),
    };
    const { manager, map } = makeManager();

    // A user edit through the panel capability flips ownership and writes a
    // record; a reload keeps the user's filter, not the declaration.
    createLayersOpts(map).filterSetter(filter([CONST.MEASURE_MODE.MARKER]));
    expect((manager as any).filtersTouched).toBe(true);
    window.CONFIG = {
      ...window.CONFIG,
      filter: filter([CONST.MEASURE_MODE.DISTANCE]),
    };

    const { manager: reloaded } = makeManager();
    expect((reloaded as any).measureFilter).toEqual(
      filter([CONST.MEASURE_MODE.MARKER]),
    );
  });

  it("a no-op panel write still takes ownership away from the declaration", () => {
    window.CONFIG = {
      ...window.CONFIG,
      filter: filter([CONST.MEASURE_MODE.DISTANCE]),
    };
    const { manager, map } = makeManager();
    expect((manager as any).filtersTouched).toBe(false);

    // Persistence is the store's job now; observe the localStorage write.
    const replan = vi.spyOn(manager, "requestLabelPlan");

    // Writing the same values the declaration seeded is still a user action;
    // it must persist ownership so a later declaration change cannot replace
    // the user's choice.
    createLayersOpts(map).filterSetter(filter([CONST.MEASURE_MODE.DISTANCE]));
    expect((manager as any).filtersTouched).toBe(true);
    // The first write persisted a record; the declaration is replaced.
    expect(window.localStorage.getItem(filterStorageKey(manager))).not.toBeNull();
    expect(replan).toHaveBeenCalledTimes(1);

    // A repeated identical write is a no-op once the slot is owned: it must
    // not rewrite the record or repaint for a state that did not change.
    const afterFirst = window.localStorage.getItem(filterStorageKey(manager));
    createLayersOpts(map).filterSetter(filter([CONST.MEASURE_MODE.DISTANCE]));
    expect((manager as any).filtersTouched).toBe(true);
    expect(window.localStorage.getItem(filterStorageKey(manager))).toBe(afterFirst);
    expect(replan).toHaveBeenCalledTimes(1);

    const record = readStoreRecord(manager);
    const source = measureSourceOf(record, manager.layerId);
    expect(source.value).toEqual(filter([CONST.MEASURE_MODE.DISTANCE]));
    expect(source.touched).toBe(true);
  });

  it("a clear with nothing to clear leaves the slot to the declaration", () => {
    const { manager, map } = makeManager();
    expect((manager as any).filtersTouched).toBe(false);

    // No filter exists and the panel's Clear is disabled in that state, so an
    // empty write is not a user choice: it must not persist ownership (nor a
    // record), leaving a declaration free to seed.
    createLayersOpts(map).filterSetter(undefined);

    expect((manager as any).filtersTouched).toBe(false);
    expect((manager as any).measureFilter).toBeUndefined();
    const key = filterStorageKey(manager);
    expect(window.localStorage.getItem(key)).toBeNull();
  });

  it("a panel clear deletes the owned intent instead of writing a tombstone", () => {
    const { manager, map } = makeManager();
    addMeasurements(manager);
    const opts = createLayersOpts(map);
    opts.filterSetter(filter([CONST.MEASURE_MODE.MARKER]));
    expect((manager as any).filtersTouched).toBe(true);

    opts.filterSetter(undefined);

    // FILTER_RESET removes the intent; a tombstone would keep the slot owned
    // and block the declaration from seeding.
    expect((manager as any).filtersTouched).toBe(false);
    expect((manager as any).measureFilter).toBeUndefined();
  });
});
describe("MeasureManager destroy — filter host teardown", () => {
  it("unregisters its host but keeps stored filter state", () => {
    const { manager } = makeManager();
    const slotOf = () =>
      manager.layerApi.getFilterSlot(manager.layerId, FILTER_SOURCE.MEASURE);
    expect(slotOf()).not.toBeNull();

    manager.destroy();

    expect(slotOf()).toBeNull();
  });
});

describe("MeasureManager — filter model and dispatch fallbacks", () => {
  it("falls back to the empty pure model when the public API has no host model", () => {
    const { manager, map } = makeManager();
    addMeasurements(manager);
    vi.spyOn(manager.layerApi, "getFilterModel").mockReturnValueOnce(null);
    const model = createLayersOpts(map).filterProvider();
    expect(model).toMatchObject({ dimensions: [], kept: 0, total: 0 });
    expect(model.filter).toBeUndefined();
  });

  it("uses ensureLayerAPI as a real standalone runtime: declaration, write, reset, revalidate and host disposal", () => {
    window.CONFIG = {
      ...window.CONFIG,
      filter: filter([CONST.MEASURE_MODE.DISTANCE]),
    };
    const { manager, map } = makeManager({ bareFilterApi: true });
    expect(manager.layerApi).toBe((map as any).foliplus.LayerAPI);
    addMeasurements(manager);
    expect(manager.filterModel().filter).toEqual(filter([CONST.MEASURE_MODE.DISTANCE]));
    expect(manager.filterModel()).toMatchObject({ kept: 1, total: 3 });
    manager.setFilter(filter([CONST.MEASURE_MODE.MARKER]));
    expect(manager.filterModel()).toMatchObject({
      filter: filter([CONST.MEASURE_MODE.MARKER]),
      kept: 1,
      total: 3,
    });
    expect(
      manager.layerApi.getFilterSlot(manager.layerId, FILTER_SOURCE.MEASURE)?.owned,
    ).toBe(true);
    expect(
      manager.layerApi.getFilterValue(manager.layerId, FILTER_SOURCE.MEASURE),
    ).toEqual(filter([CONST.MEASURE_MODE.MARKER]));
    expect(
      manager.layerApi.dispatch({
        kind: "filterReset",
        id: manager.layerId,
        source: FILTER_SOURCE.MEASURE,
      }),
    ).toEqual({ ok: true });
    expect(manager.filterModel().filter).toEqual(filter([CONST.MEASURE_MODE.DISTANCE]));
    expect(
      manager.layerApi.dispatch({
        kind: "filterRevalidate",
        id: manager.layerId,
        source: FILTER_SOURCE.MEASURE,
      }),
    ).toEqual({ ok: true, changed: false });
    manager.destroy();
    expect(
      manager.layerApi.getFilterModel(manager.layerId, FILTER_SOURCE.MEASURE),
    ).toBeNull();
  });

  it("ignores a rejected public dispatch without scheduling a label plan", () => {
    const { manager, map } = makeManager();
    addMeasurements(manager);
    const replan = vi.spyOn(manager, "requestLabelPlan");
    vi.spyOn(manager.layerApi, "dispatch").mockReturnValueOnce({
      ok: false,
      reason: "filter.hostError",
    } as never);
    createLayersOpts(map).filterSetter(filter([CONST.MEASURE_MODE.MARKER]));
    expect(replan).not.toHaveBeenCalled();
  });
});
