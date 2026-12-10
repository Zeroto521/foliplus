import { makeControlEnv } from "../fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as CONST from "#control/MeasureControl/const.js";
import { MeasureStore } from "#control/MeasureControl/store.js";

// Mock Storage + ensureEvents so the store is tested in isolation — the store's
// own contract is array + id + persist/emit, not the localStorage I/O (covered
// by platform/storage tests) or the event bus wiring (covered by manager tests).
const storage = vi.hoisted(() => ({
  loadRecord: vi.fn(),
  saveRecord: vi.fn(),
  loadVersioned: vi.fn(),
  saveVersioned: vi.fn(),
  createPersisted: vi.fn(),
}));
const events = vi.hoisted(() => ({
  emit: vi.fn(),
}));

vi.mock("#platform/storage.js", async importOriginal => ({
  // Keep the real key builder: CONST.STORAGE.KEY is derived from
  // scopedStorageKey at import time, so the store persists under the same
  // per-map key the production code computes.
  ...(await importOriginal<typeof import("#platform/storage.js")>()),
  loadRecord: storage.loadRecord,
  saveRecord: storage.saveRecord,
  loadVersioned: storage.loadVersioned,
  saveVersioned: storage.saveVersioned,
  createPersisted: storage.createPersisted,
}));

vi.mock("#core/event/index.js", async importOriginal => ({
  ...(await importOriginal<typeof import("#core/event/index.js")>()),
  EVENTS: { LAYER_ITEM_CONTENT_CHANGE: "foliplus:layer:item-count:change" },
  ensureEvents: () => ({}),
  // The store publishes through the settled facade; the test still observes
  // the same event/payload on the hoisted spy. Keep the origin constants from
  // the real module so a bare kind/via literal at the call site resolves.
  publish: (_bus: unknown, event: string, payload: unknown) =>
    events.emit(event, payload),
}));

vi.mock("#core/overlay/hint.js", () => ({
  HINT_DURATION: { SHORT: 1200, MEDIUM: 2500, LONG: 4000, PERSIST: 0 },
}));

// CONFIG is a free variable read by the store (storage name prefix). Mutate the
// object in place: createScopedTranslator captures the CONFIG reference at module
// import time and reads config.name lazily, so a fresh stub object would leave
// the store's T() scoped to whatever name setup.ts installed.
window.CONFIG.name = "MeasureControl";

/** Store bound to a map carrying a spy on its hint channel. */
const makeStore = () => {
  const showHint = vi.fn();
  const map = {
    foliplus: {
      hint: { set: showHint, clear: vi.fn(), registerIcon: vi.fn() },
    },
  } as unknown as L.Map;
  return { store: new MeasureStore(map, makeControlEnv(), "layer-1"), showHint };
};

beforeEach(() => {
  storage.loadRecord.mockReset();
  // Versioned helpers: absent data falls through to the store's ?? [].
  storage.loadVersioned.mockReset();
  // Default success — a failure is an explicit per-test mock.
  storage.saveVersioned.mockReset();
  storage.saveVersioned.mockReturnValue(true);
  // createPersisted: return a binding whose schedule() calls the mocked
  // saveVersioned. This preserves the test's ability to assert on saveVersioned
  // call arguments and return values while going through the binding layer.
  storage.createPersisted.mockReset();
  storage.createPersisted.mockImplementation(
    ({
      save,
      onFlushError,
    }: {
      save: () => boolean;
      onFlushError?: (err: unknown) => void;
    }) => ({
      schedule: () => {
        const ok = save();
        if (!ok) onFlushError?.(new Error("persist write failed"));
      },
      flush: () => {},
      cancel: () => {},
    }),
  );
  events.emit.mockReset();
});

describe("MeasureStore — load", () => {
  it("returns the persisted array", () => {
    const data = [{ id: "a", type: "marker" }];
    storage.loadVersioned.mockReturnValue(data);
    const store = makeStore().store;
    expect(store.load()).toBe(data);
    expect(storage.loadVersioned).toHaveBeenCalledWith(CONST.STORAGE.KEY, {
      name: "MeasureControl",
      dataField: "items",
    });
  });

  it("falls back to [] when the envelope holds no item array", () => {
    // The helper rejects an envelope whose dataField is not an array, so
    // the store only ever has to defend against an absent record.
    storage.loadVersioned.mockReturnValue(null);
    expect(makeStore().store.load()).toEqual([]);
  });

  it("falls back to [] when storage is null", () => {
    storage.loadVersioned.mockReturnValue(null);
    expect(makeStore().store.load()).toEqual([]);
  });
});

describe("MeasureStore — hydrate + all + count", () => {
  it("hydrate replaces the backing array without persisting", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a" }, { id: "b" }]);
    expect(store.all()).toHaveLength(2);
    expect(store.count()).toBe(2);
    expect(storage.saveVersioned).not.toHaveBeenCalled();
  });

  it("all returns the live backing array reference", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a" }]);
    expect(store.all()).toBe(store.all());
  });

  it("hydrating the same data twice is idempotent and keeps the backing array", () => {
    const store = makeStore().store;
    const entries = [{ id: "a" }, { id: "b" }];
    store.hydrate(entries);
    const backing = store.all();
    store.hydrate(entries);
    expect(store.all()).toBe(backing);
    expect(store.all()).toEqual(entries);
  });

  it("starts empty", () => {
    const store = makeStore().store;
    expect(store.count()).toBe(0);
    expect(store.all()).toEqual([]);
  });
});

describe("MeasureStore — add", () => {
  it("appends a measurement, persists, and emits count", () => {
    const store = makeStore().store;
    store.add({ id: "a", type: "marker" });
    expect(store.all()).toHaveLength(1);
    expect(storage.saveVersioned).toHaveBeenCalledTimes(1);
    expect(events.emit).toHaveBeenCalledWith("foliplus:layer:item-count:change", {
      id: "layer-1",
    });
  });

  it("keeps order of insertion", () => {
    const store = makeStore().store;
    store.add({ id: "a", type: "marker" });
    store.add({ id: "b", type: "marker" });
    expect(store.all().map(m => m.id)).toEqual(["a", "b"]);
  });
});

describe("MeasureStore — remove", () => {
  it("filters out the id and persists", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a" }, { id: "b" }]);
    storage.saveVersioned.mockClear();
    events.emit.mockClear();
    store.remove("a");
    expect(store.all().map(m => m.id)).toEqual(["b"]);
    expect(storage.saveVersioned).toHaveBeenCalledTimes(1);
    expect(events.emit).toHaveBeenCalledTimes(1);
  });

  it("is a no-op persist when id is absent (still safe)", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a" }]);
    storage.saveVersioned.mockClear();
    store.remove("missing");
    expect(store.all()).toHaveLength(1);
    // persist runs unconditionally — the contract is "remove then persist"
    expect(storage.saveVersioned).toHaveBeenCalledTimes(1);
  });
});

describe("MeasureStore — update", () => {
  it("merges a patch into the matched measurement and persists", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a", type: "marker", lng: 1, lat: 2 }]);
    storage.saveVersioned.mockClear();
    events.emit.mockClear();
    store.update("a", { lat: 9, address: "x" });
    const m = store.all()[0];
    expect(m.lat).toBe(9);
    expect(m.address).toBe("x");
    expect(m.lng).toBe(1); // untouched
    expect(storage.saveVersioned).toHaveBeenCalledTimes(1);
    expect(events.emit).toHaveBeenCalledTimes(1);
  });

  it("is a no-op when id is not found (no persist)", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a" }]);
    storage.saveVersioned.mockClear();
    store.update("missing", { lat: 9 });
    expect(storage.saveVersioned).not.toHaveBeenCalled();
    expect(store.all()[0].lat).toBeUndefined();
  });
});

describe("MeasureStore — mutate", () => {
  it("applies fn to the matched measurement without persisting", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a", lng: 1, lat: 2 }] as any);
    storage.saveVersioned.mockClear();
    events.emit.mockClear();
    store.mutate("a", m => {
      m.lng = 99;
      m.lat = 98;
    });
    expect(store.all()[0].lng).toBe(99);
    expect(store.all()[0].lat).toBe(98);
    expect(storage.saveVersioned).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });

  it("is a no-op when id is not found (fn is not called)", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a" }] as any);
    const fn = vi.fn();
    store.mutate("missing", fn);
    expect(fn).not.toHaveBeenCalled();
    expect(storage.saveVersioned).not.toHaveBeenCalled();
  });
});

describe("MeasureStore — mutateAndPersist", () => {
  it("applies fn and persists + emits count", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a", lng: 1 }] as any);
    storage.saveVersioned.mockClear();
    events.emit.mockClear();
    store.mutateAndPersist("a", m => {
      m.lng = 42;
    });
    expect(store.all()[0].lng).toBe(42);
    expect(storage.saveVersioned).toHaveBeenCalledTimes(1);
    expect(events.emit).toHaveBeenCalledTimes(1);
  });

  it("is a no-op when id is not found (fn not called, no persist)", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a" }] as any);
    const fn = vi.fn();
    storage.saveVersioned.mockClear();
    store.mutateAndPersist("missing", fn);
    expect(fn).not.toHaveBeenCalled();
    expect(storage.saveVersioned).not.toHaveBeenCalled();
  });
});

describe("MeasureStore — persistence precision compatibility", () => {
  it("writes a loaded legacy-rounded record back verbatim (no re-rounding/rewrite)", () => {
    // Old records stored 6-decimal rounded coordinates. New records keep
    // full precision; a legacy value is a valid low-precision original and
    // must round-trip unchanged — the store serializes what it holds.
    const store = makeStore().store;
    const legacy = { id: "m_legacy", type: "marker", lng: 121.987654, lat: 31.123457 };
    store.hydrate([legacy]);
    storage.saveVersioned.mockClear();
    store.add({ id: "m_new", type: "marker", lng: 121.987654321, lat: 31.123456789 });

    expect(storage.saveVersioned).toHaveBeenCalledTimes(1);
    const [, envelope] = storage.saveVersioned.mock.calls[0];
    expect(envelope.data[0]).toEqual({
      id: "m_legacy",
      type: "marker",
      lng: 121.987654,
      lat: 31.123457,
    });
    expect(envelope.data[1]).toEqual({
      id: "m_new",
      type: "marker",
      lng: 121.987654321,
      lat: 31.123456789,
    });
  });
});

describe("MeasureStore — clear", () => {
  it("empties the list and persists", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a" }, { id: "b" }]);
    storage.saveVersioned.mockClear();
    events.emit.mockClear();
    store.clear();
    expect(store.all()).toEqual([]);
    expect(store.count()).toBe(0);
    expect(storage.saveVersioned).toHaveBeenCalledTimes(1);
    expect(events.emit).toHaveBeenCalledTimes(1);
  });
});

describe("MeasureStore — persist failure", () => {
  it("hints once when writes are rejected, and keeps emitting the count", () => {
    // The quota-exhausted state is environmental, so it is reported once rather
    // than on every click.
    storage.saveVersioned.mockReturnValue(false);
    const { store, showHint } = makeStore();
    store.add({ id: "a", type: "marker" });
    store.add({ id: "b", type: "marker" });

    // PERSIST: the hint stays until the user dismisses it rather than vanishing
    // mid-session, since the condition does not clear on its own.
    expect(showHint).toHaveBeenCalledTimes(1);
    expect(showHint).toHaveBeenCalledWith(
      "MeasureControl",
      "",
      "MeasureControl.err_not_saved",
      { duration: 0 },
    );
    // Every change still writes and still refreshes the LayerControl count column.
    expect(storage.saveVersioned).toHaveBeenCalledTimes(2);
    expect(events.emit).toHaveBeenCalledTimes(2);
  });

  it("does not hint when the write succeeds", () => {
    const { store, showHint } = makeStore();
    store.add({ id: "a", type: "marker" });
    expect(showHint).not.toHaveBeenCalled();
  });

  it("surfaces every failure path, not only add", () => {
    storage.saveVersioned.mockReturnValue(false);
    const { store, showHint } = makeStore();
    store.hydrate([{ id: "a" }] as any);

    storage.saveVersioned.mockClear();
    events.emit.mockClear();
    showHint.mockClear();
    store.remove("a");
    store.clear();
    store.update("missing", { lat: 1 });

    expect(showHint).toHaveBeenCalledTimes(1);
    expect(storage.saveVersioned).toHaveBeenCalledTimes(2);
    expect(events.emit).toHaveBeenCalledTimes(2);
  });

  it("re-hints on the next store once a new session starts", () => {
    // The flag is per store, not per module: a second layer panel on the same
    // page builds a fresh MeasureStore and must be able to warn too. A module
    // flag would suppress it forever.
    storage.saveVersioned.mockReturnValue(false);
    const first = makeStore();
    const second = makeStore();

    first.store.add({ id: "a" });
    second.store.add({ id: "a" });

    expect(first.showHint).toHaveBeenCalledTimes(1);
    expect(second.showHint).toHaveBeenCalledTimes(1);
  });

  it("does not throw when the map has no hint surface", () => {
    storage.saveVersioned.mockReturnValue(false);
    const store = new MeasureStore({} as unknown as L.Map, makeControlEnv(), "layer-1");
    expect(() => store.add({ id: "a", type: "marker" })).not.toThrow();
    expect(events.emit).toHaveBeenCalledTimes(1);
  });
});

describe("MeasureStore — emitCount", () => {
  it("emits without writing to storage", () => {
    const store = makeStore().store;
    store.emitCount();
    expect(events.emit).toHaveBeenCalledWith("foliplus:layer:item-count:change", {
      id: "layer-1",
    });
    expect(storage.saveVersioned).not.toHaveBeenCalled();
  });
});

describe("MeasureStore — hydrate reference stability", () => {
  it("keeps the all() reference stable across hydrate calls", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a" }] as any);
    const ref = store.all();
    store.hydrate([{ id: "b" }] as any);
    expect(store.all()).toBe(ref);
    expect(store.all()).toEqual([{ id: "b" }] as any);
  });
});

describe("MeasureStore — nextId", () => {
  it("increments the counter and embeds type + counter in the id", () => {
    const store = makeStore().store;
    const id1 = store.nextId("marker");
    const id2 = store.nextId("distance");
    expect(id1).toContain("marker");
    expect(id2).toContain("distance");
    expect(id1).not.toBe(id2);
  });

  it("uses the CONST.ID prefix", () => {
    const store = makeStore().store;
    expect(store.nextId("marker").startsWith(`${CONST.ID}_`)).toBe(true);
  });
});

describe("MeasureStore.persist — versioned envelope", () => {
  it("delegates every write to saveVersioned with (key, {data, version, name, dataField})", () => {
    const store = makeStore().store;
    store.add({ id: "a", type: "marker" } as any);

    expect(storage.saveVersioned).toHaveBeenCalledWith(CONST.STORAGE.KEY, {
      data: store.all(),
      version: CONST.RECORD_VERSION,
      name: "MeasureControl",
      dataField: "items",
    });
  });

  it("delegates an empty clear to saveVersioned with an empty list", () => {
    const store = makeStore().store;
    store.clear();
    expect(storage.saveVersioned).toHaveBeenCalledWith(CONST.STORAGE.KEY, {
      data: [],
      version: CONST.RECORD_VERSION,
      name: "MeasureControl",
      dataField: "items",
    });
  });
});

describe("MeasureStore.load — envelope + legacy bare array + corrupt", () => {
  it("reads whatever loadVersioned returns", () => {
    const items = [{ id: "a" }];
    storage.loadVersioned.mockReturnValue(items);
    expect(makeStore().store.load()).toBe(items);
  });

  it("tolerates an older/unknown version value without migrating", () => {
    // The envelope reader is tolerant forever: an old record stays readable
    // and is only re-wrapped on the next save.
    const items = [{ id: "a" }];
    storage.loadVersioned.mockReturnValue(items);
    expect(makeStore().store.load()).toBe(items);
  });

  it("falls back to [] when loadVersioned reports nothing", () => {
    storage.loadVersioned.mockReturnValue(null);
    expect(makeStore().store.load()).toEqual([]);
  });
});

describe("round-trip through the versioned envelope", () => {
  it("save then load returns the same measurements (envelope is transparent)", () => {
    const store = makeStore().store;
    store.add({ id: "a", type: "marker" } as any);
    store.add({ id: "b", type: "distance" } as any);
    expect(storage.saveVersioned).toHaveBeenCalledTimes(2);

    // A fresh store reads whatever the previous one wrote: the write-through
    // is transparent to callers, so load() surfaces the items list the writer
    // last handed to saveVersioned.
    const [key, opts] = storage.saveVersioned.mock.calls.at(-1)! as [
      string,
      { data: unknown; version: number; name: string; dataField: string },
    ];
    expect(key).toBe(CONST.STORAGE.KEY);
    expect(opts.version).toBe(CONST.RECORD_VERSION);
    expect(opts.name).toBe("MeasureControl");
    expect(opts.dataField).toBe("items");
    storage.loadVersioned.mockReturnValue(opts.data);
    expect(makeStore().store.load()).toHaveLength(2);
  });
});
