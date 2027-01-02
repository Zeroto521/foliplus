// test/js/control/LayerControl/domain/intentWrite — every write kind delegates
// to its one store mutator and returns that mutator's own result.
import { asDouble } from "#test/fixture.js";
import { describe, expect, it, vi } from "vitest";
import { INTENT, type LayerOverride } from "#core/layer/index.js";
import {
  INTENT_WRITE_KIND,
  writeIntent,
} from "#control/LayerControl/domain/intentWrite.js";
import type { LayerIntentStore } from "#control/LayerControl/domain/layerIntentStore.js";

const makeStore = () =>
  asDouble<LayerIntentStore>({
    setValue: vi.fn(),
    set: vi.fn(),
    setRaw: vi.fn(),
    clear: vi.fn(),
    clearValue: vi.fn(),
    deleteRow: vi.fn(() => true),
    mark: vi.fn(() => true),
    unmark: vi.fn(),
    loadFromPersisted: vi.fn(),
  });

describe("writeIntent", () => {
  it("pins the kind table's keys and values", () => {
    expect(INTENT_WRITE_KIND).toEqual({
      SET_VALUE: "setValue",
      SET: "set",
      SET_RAW: "setRaw",
      CLEAR: "clear",
      CLEAR_VALUE: "clearValue",
      DROP: "drop",
      MARK: "mark",
      UNMARK: "unmark",
      HYDRATE: "hydrate",
    });
    expect(Object.keys(INTENT_WRITE_KIND)).toHaveLength(9);
  });

  it("routes every kind to its own store mutator", () => {
    const store = makeStore();
    const key = INTENT.IS_VISIBLE;
    const override: LayerOverride = "isVisible";
    writeIntent(store, { kind: "setValue", id: "L1", key, value: false });
    writeIntent(store, { kind: "set", id: "L1", key, value: false });
    writeIntent(store, { kind: "setRaw", id: "L1", key, value: false });
    writeIntent(store, { kind: "clear", id: "L1", key });
    writeIntent(store, { kind: "clearValue", id: "L1", key });
    writeIntent(store, { kind: "drop", id: "L1" });
    writeIntent(store, { kind: "mark", id: "L1", override });
    writeIntent(store, { kind: "unmark", id: "L1", override });
    writeIntent(store, { kind: "hydrate", source: { renamedNames: { a: "b" } } });
    expect(store.setValue).toHaveBeenCalledWith("L1", key, false);
    expect(store.set).toHaveBeenCalledWith("L1", key, false);
    expect(store.setRaw).toHaveBeenCalledWith("L1", key, false);
    expect(store.clear).toHaveBeenCalledWith("L1", key);
    expect(store.clearValue).toHaveBeenCalledWith("L1", key);
    expect(store.deleteRow).toHaveBeenCalledWith("L1");
    expect(store.mark).toHaveBeenCalledWith("L1", override);
    expect(store.unmark).toHaveBeenCalledWith("L1", override);
    expect(store.loadFromPersisted).toHaveBeenCalledWith({ renamedNames: { a: "b" } });
  });

  it("returns the mutator's own result", () => {
    const store = makeStore();
    expect(writeIntent(store, { kind: "drop", id: "L1" })).toBe(true);
    expect(writeIntent(store, { kind: "mark", id: "L1", override: "isVisible" })).toBe(
      true,
    );
    expect(writeIntent(store, { kind: "clear", id: "L1", key: "isVisible" })).toBe(
      undefined,
    );
  });
});
