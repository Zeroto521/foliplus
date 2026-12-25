// MeasureManager aspect tests: contract. Split from the canonical suite; shared builders live in manager.fixture.ts.
import { makeManager, resetMeasureControlState } from "../fixture.js";
import {
  addMeasurements,
  createLayersOpts,
  filter,
  filterStorageKey,
  measureSourceOf,
  readStoreRecord,
} from "./index.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FILTER_SOURCE } from "#core/layer/index.js";
import * as CONST from "#control/MeasureControl/const.js";

afterEach(resetMeasureControlState);

// ── Cross-branch filter contract (enum branch) ──────────────────────────────
//
// The other half of a mirrored pair. The sibling
// test/js/control/HeatmapControl/manager/index.test.ts pins the same rows against
// the range branch; the describe/it structure is identical on purpose, so a
// change that moves one branch without the other fails here instead of in a
// user report.
//
// The rows, in order:
//   1. a declared filter is a starting condition and owns nothing;
//   2. a user write owns the slot and wins from then on;
//   3. a stored filter wins over the declaration;
//   4. the filter row's Clear keeps the empty slot, while the factory Reset
//      drops ownership and re-seeds the declaration;
//   5. an unusable declaration warns once and never leaves a half-open state;
//   6. a saved filter round-trips through persistence;
//   7. the dimension carries values only — captions are panel chrome.
describe("MeasureManager — filter contract (enum mode)", () => {
  const storageKey = (manager: any): string => filterStorageKey(manager);

  /** Write a filter record as if an earlier session had owned the slot. A
   *  probe manager supplies the stable key (container id + layer id). */
  const seedRecord = (record: any): string => {
    const { manager } = makeManager();
    const key = storageKey(manager);
    // Seed the one persisted shape: layer_doc intent.layers[id].filter[measure].
    const storeRecord = {
      version: 2,
      intent: {
        renamedNames: {},
        layers: {
          [manager.layerId]: {
            overrides: [],
            filter: {
              [FILTER_SOURCE.MEASURE]: {
                value: record.filter ?? null,
                owned: record.filtersTouched ?? true,
              },
            },
          },
        },
      },
    };
    window.localStorage.setItem(key, JSON.stringify(storeRecord));
    // The measurements list must not distract the reload; the filter record is
    // the thing under test.
    window.localStorage.removeItem(CONST.STORAGE.KEY);
    return key;
  };

  /** A reload: the measurements list is dropped, the filter record survives. */
  const reload = () => {
    window.localStorage.removeItem(CONST.STORAGE.KEY);
    return makeManager();
  };

  /** A user write through the same setter the panel's filter row calls. */
  const userWrite = (manager: any, map: any, values = [CONST.MEASURE_MODE.MARKER]) => {
    createLayersOpts(map).filterSetter(filter(values));
    return manager;
  };

  beforeEach(() => window.localStorage.clear());

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  describe("1. a declared filter is a starting condition", () => {
    it("seeds the declaration without taking ownership", () => {
      window.CONFIG = {
        ...window.CONFIG,
        filter: filter([CONST.MEASURE_MODE.DISTANCE]),
      };
      const { manager, map } = makeManager();
      addMeasurements(manager);

      expect((manager as any).measureFilter).toEqual(
        filter([CONST.MEASURE_MODE.DISTANCE]),
      );
      // A declaration is not a user choice: the factory Reset can still
      // return to it.
      expect((manager as any).filtersTouched).toBe(false);

      const model = createLayersOpts(map).filterProvider();
      expect(model.filter).toEqual(filter([CONST.MEASURE_MODE.DISTANCE]));
      expect(model.kept).toBe(1);
      expect(model.total).toBe(3);
    });

    it("does not seed while a stored record owns the slot", () => {
      // A deliberate empty record (the user cleared the filter earlier): the
      // declaration must stay out even though no filter value is stored.
      seedRecord({
        version: CONST.FILTER.RECORD_VERSION,
        filtersTouched: true,
      });
      window.CONFIG = {
        ...window.CONFIG,
        filter: filter([CONST.MEASURE_MODE.DISTANCE]),
      };

      const { manager } = makeManager();

      expect((manager as any).filtersTouched).toBe(true);
      expect((manager as any).measureFilter).toBeUndefined();
    });
  });

  describe("2. a user write owns the slot", () => {
    it("takes ownership and persists the user's choice", () => {
      window.CONFIG = {
        ...window.CONFIG,
        filter: filter([CONST.MEASURE_MODE.DISTANCE]),
      };
      const { manager, map } = makeManager();
      addMeasurements(manager);

      userWrite(manager, map);

      expect((manager as any).filtersTouched).toBe(true);
      expect((manager as any).measureFilter).toEqual(
        filter([CONST.MEASURE_MODE.MARKER]),
      );
      const record = readStoreRecord(manager);
      const source = measureSourceOf(record, manager.layerId);
      expect(source.value).toEqual(filter([CONST.MEASURE_MODE.MARKER]));
      expect(source.touched).toBe(true);
    });
  });

  describe("3. a stored filter wins over the declaration", () => {
    it("restores the stored filter instead of the declaration", () => {
      seedRecord({
        version: CONST.FILTER.RECORD_VERSION,
        filter: filter([CONST.MEASURE_MODE.MARKER]),
        filtersTouched: true,
      });
      window.CONFIG = {
        ...window.CONFIG,
        filter: filter([CONST.MEASURE_MODE.DISTANCE]),
      };

      const { manager, map } = makeManager();

      expect((manager as any).filtersTouched).toBe(true);
      expect((manager as any).measureFilter).toEqual(
        filter([CONST.MEASURE_MODE.MARKER]),
      );
      expect(createLayersOpts(map).filterProvider().filter).toEqual(
        filter([CONST.MEASURE_MODE.MARKER]),
      );
    });
  });

  describe("4. the two clear paths are not the same", () => {
    it("the filter row's Clear keeps the user's empty slot", () => {
      window.CONFIG = {
        ...window.CONFIG,
        filter: filter([CONST.MEASURE_MODE.DISTANCE]),
      };
      const { manager, map } = makeManager();
      addMeasurements(manager);
      expect((manager as any).measureFilter).toEqual(
        filter([CONST.MEASURE_MODE.DISTANCE]),
      );

      createLayersOpts(map).filterSetter(undefined);

      // Reset deletes the intent; the declaration seeds again immediately.
      expect((manager as any).filtersTouched).toBe(false);
      expect((manager as any).measureFilter).toEqual(
        filter([CONST.MEASURE_MODE.DISTANCE]),
      );

      const { manager: reloaded } = reload();
      expect((reloaded as any).filtersTouched).toBe(false);
      expect((reloaded as any).measureFilter).toEqual(
        filter([CONST.MEASURE_MODE.DISTANCE]),
      );
    });

    it("the factory Reset drops ownership and re-seeds the declaration", () => {
      window.CONFIG = {
        ...window.CONFIG,
        filter: filter([CONST.MEASURE_MODE.DISTANCE]),
      };
      const { manager, map } = makeManager();
      addMeasurements(manager);
      userWrite(manager, map);
      expect((manager as any).filtersTouched).toBe(true);

      // The CLEAR mode is the factory Reset: delete the record, drop
      // ownership, and return to the declaration.
      manager.clearAll();

      expect((manager as any).filtersTouched).toBe(false);
      expect((manager as any).measureFilter).toEqual(
        filter([CONST.MEASURE_MODE.DISTANCE]),
      );
      expect(
        JSON.parse(window.localStorage.getItem(storageKey(manager))!).order?.filters,
      ).toBeUndefined();

      const { manager: reloaded } = reload();
      expect((reloaded as any).filtersTouched).toBe(false);
      expect((reloaded as any).measureFilter).toEqual(
        filter([CONST.MEASURE_MODE.DISTANCE]),
      );
    });
  });

  describe("5. an unusable declaration warns once, never half-applies", () => {
    it("reports the declaration once and starts unfiltered", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      window.CONFIG = {
        ...window.CONFIG,
        filter: filter([CONST.MEASURE_MODE.DISTANCE, "bogus"]),
      };

      const { manager } = makeManager();

      // Keeping DISTANCE would apply a condition the author never declared.
      expect((manager as any).measureFilter).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);

      // The cached declaration is still invalid on the factory Reset; it is
      // not re-normalised, so the warning is not repeated.
      manager.clearAll();
      expect((manager as any).measureFilter).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it("rejects the other mode whole instead of coercing it", () => {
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

      // The panel's only dimension is the measurement type; a numeric range is
      // not coerced into it.
      expect((manager as any).measureFilter).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it("stays undeclared after the factory Reset and a reload", () => {
      window.CONFIG = {
        ...window.CONFIG,
        filter: filter([CONST.MEASURE_MODE.DISTANCE, "bogus"]),
      };

      const { manager } = makeManager();
      manager.clearAll();
      expect((manager as any).measureFilter).toBeUndefined();

      const { manager: reloaded } = reload();
      expect((reloaded as any).measureFilter).toBeUndefined();
    });
  });

  describe("6. a saved filter round-trips through persistence", () => {
    it("save → load → apply restores the filter and its ownership", () => {
      window.CONFIG = {
        ...window.CONFIG,
        filter: filter([CONST.MEASURE_MODE.DISTANCE]),
      };
      const { manager, map } = makeManager();
      addMeasurements(manager);

      userWrite(manager, map);

      const { manager: reloaded, map: nextMap } = reload();

      expect((reloaded as any).filtersTouched).toBe(true);
      expect((reloaded as any).measureFilter).toEqual(
        filter([CONST.MEASURE_MODE.MARKER]),
      );
      expect(createLayersOpts(nextMap).filterProvider().filter).toEqual(
        filter([CONST.MEASURE_MODE.MARKER]),
      );
    });
  });

  describe("7. the dimension carries values only", () => {
    it("exposes values with captions left to the panel", () => {
      const { manager, map } = makeManager();
      addMeasurements(manager);

      const dim = createLayersOpts(map).filterProvider().dimensions[0];

      expect(dim).toMatchObject({
        kind: "enum",
        field: CONST.FILTER.FIELD,
        multi: true,
      });
      expect(dim.options.map((option: any) => option.value)).toEqual([
        CONST.MEASURE_MODE.MARKER,
        CONST.MEASURE_MODE.DISTANCE,
        CONST.MEASURE_MODE.POLYGON,
      ]);
      // The panel reads its shared locale key (filter_enum); a
      // component-owned caption here is the defect the contract prevents.
      expect(dim).not.toHaveProperty("label");
    });
  });
});
// ── F4 regression: the shared filter store must reproduce the hand-rolled
// setFilter behaviour byte-for-byte. These rows are the contract the old
// MeasureManager.setFilter held; if the store ever drifts, they fail here.
describe("MeasureManager — filter owner equivalence (F4)", () => {
  const storageKey = (manager: any): string => filterStorageKey(manager);

  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("a no-op write is skipped once the slot is owned", () => {
    const { manager, map } = makeManager();
    addMeasurements(manager);
    const opts = createLayersOpts(map);
    // First write takes the slot.
    opts.filterSetter(filter([CONST.MEASURE_MODE.MARKER]));
    expect((manager as any).filtersTouched).toBe(true);
    const model = opts.filterProvider();
    expect(model.filter).toEqual(filter([CONST.MEASURE_MODE.MARKER]));
    expect(model.kept).toBe(1);
    // Repeating the identical write changes nothing: no extra apply/publish.
    opts.filterSetter(filter([CONST.MEASURE_MODE.MARKER]));
    expect(opts.filterProvider().filter).toEqual(filter([CONST.MEASURE_MODE.MARKER]));
    expect((manager as any).measureFilter).toEqual(filter([CONST.MEASURE_MODE.MARKER]));
  });

  it("clearing an already-empty slot is not a choice to remember", () => {
    const { manager, map } = makeManager();
    addMeasurements(manager);
    const opts = createLayersOpts(map);
    // With no ownership and an empty slot, a clear write is a no-op: the
    // declaration may still seed.
    opts.filterSetter(undefined);
    expect((manager as any).filtersTouched).toBe(false);
    expect((manager as any).measureFilter).toBeUndefined();
    expect(window.localStorage.getItem(storageKey(manager))).toBeNull();
  });

  it("an out-of-domain write on an empty slot is a no-op (old behaviour)", () => {
    const { manager, map } = makeManager();
    addMeasurements(manager);
    const opts = createLayersOpts(map);
    // The old setFilter normalized first: a write whose values are all
    // outside the domain collapses to "no filter", which equals the current
    // empty slot — so it is a no-op, not a choice to remember. The owner
    // reproduces this byte-for-byte.
    opts.filterSetter(filter(["bogus"]));
    expect((manager as any).filtersTouched).toBe(false);
    expect((manager as any).measureFilter).toBeUndefined();
    expect(opts.filterProvider().filter).toBeUndefined();
    expect(window.localStorage.getItem(storageKey(manager))).toBeNull();
  });

  it("an out-of-domain write on an owned slot clears it and persists", () => {
    const { manager, map } = makeManager();
    addMeasurements(manager);
    const opts = createLayersOpts(map);
    // Once the user owns the slot, a write that normalizes to "no filter" is
    // a real change: it clears the committed filter and persists that state.
    opts.filterSetter(filter([CONST.MEASURE_MODE.MARKER]));
    expect((manager as any).filtersTouched).toBe(true);
    opts.filterSetter(filter(["bogus"]));
    expect((manager as any).filtersTouched).toBe(true);
    expect((manager as any).measureFilter).toBeUndefined();
    expect(opts.filterProvider().filter).toBeUndefined();
    const saved = readStoreRecord(manager);
    const source = measureSourceOf(saved, manager.layerId);
    expect(source.value).toBeNull(); // explicit tombstone, not an absent slot
    expect(source.touched).toBe(true);
  });

  it("the declaration does not resurrect after a clear write", () => {
    window.CONFIG = {
      ...window.CONFIG,
      filter: filter([CONST.MEASURE_MODE.DISTANCE]),
    };
    const { manager, map } = makeManager();
    addMeasurements(manager);
    const opts = createLayersOpts(map);
    // The declaration seeds the filter...
    expect((manager as any).measureFilter).toEqual(
      filter([CONST.MEASURE_MODE.DISTANCE]),
    );
    // ...a reset deletes the slot instead of storing a tombstone...
    opts.filterSetter(undefined);
    expect((manager as any).filtersTouched).toBe(false);
    // ...so the declaration seeds again.
    expect((manager as any).measureFilter).toEqual(
      filter([CONST.MEASURE_MODE.DISTANCE]),
    );
    expect(opts.filterProvider().filter).toEqual(filter([CONST.MEASURE_MODE.DISTANCE]));
  });
});
