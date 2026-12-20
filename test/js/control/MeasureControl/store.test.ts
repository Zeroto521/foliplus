import { makeControlEnv } from "../fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as CONST from "#control/MeasureControl/const.js";
import { MeasureStore } from "#control/MeasureControl/store.js";

// The generic kernel owns the storage adapter, so the store is exercised
// against the real jsdom localStorage (cleared before every test by the global
// setup) instead of a mocked helper. Only the event bus is stubbed: the store's
// own contract is array + id + persist/emit, not the settled-event wiring.
const events = vi.hoisted(() => ({
  emit: vi.fn(),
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

/** Store bound to a map carrying a spy on its hint channel. Pass `map` to put
 *  two stores on one map (the durable record is per map, not per instance). */
const makeStore = (sharedMap?: L.Map) => {
  const showHint = vi.fn();
  const map =
    sharedMap ??
    ({
      foliplus: {
        hint: { set: showHint, clear: vi.fn(), registerIcon: vi.fn() },
      },
    } as unknown as L.Map);
  return { store: new MeasureStore(map, makeControlEnv(), "layer-1"), showHint };
};

/** A fresh map object: a fresh kernel and a fresh owner count. */
const makeMap = (): L.Map =>
  ({
    foliplus: {
      hint: { set: vi.fn(), clear: vi.fn(), registerIcon: vi.fn() },
    },
  }) as unknown as L.Map;

/** Seed one stored envelope before a store mounts (the kernel reads once). */
const seedRecord = (items: unknown, version: number = CONST.RECORD_VERSION) =>
  window.localStorage.setItem(CONST.STORAGE.KEY, JSON.stringify({ version, items }));

/** The envelope of the last write, exactly as the kernel serialized it. */
const lastEnvelope = (): { version: number; items: MeasureData[] } =>
  JSON.parse(window.localStorage.getItem(CONST.STORAGE.KEY)!) as {
    version: number;
    items: MeasureData[];
  };

/** Spy the one storage primitive the kernel's port calls, and make it throw so
 *  the port reports a rejected write. */
const rejectWrites = () =>
  vi
    .spyOn(Object.getPrototypeOf(window.localStorage), "setItem")
    .mockImplementation(() => {
      throw new Error("quota");
    });

beforeEach(() => {
  events.emit.mockReset();
});

describe("MeasureStore — load", () => {
  it("returns the persisted array read at registration", () => {
    const data = [{ id: "a", type: "marker" }];
    seedRecord(data);
    const store = makeStore().store;
    expect(store.load()).toEqual(data);
  });

  it("falls back to [] when the record holds no item array", () => {
    seedRecord("not-an-array");
    expect(makeStore().store.load()).toEqual([]);
  });

  it("falls back to [] when the record is absent", () => {
    expect(makeStore().store.load()).toEqual([]);
  });

  it("discards a pre-envelope bare array instead of migrating it", () => {
    // No compatibility branch: the old shape is not a record of this
    // generation, so it is dropped once (release note) rather than re-wrapped.
    window.localStorage.setItem(CONST.STORAGE.KEY, JSON.stringify([{ id: "a" }]));
    expect(makeStore().store.load()).toEqual([]);
  });

  it("discards an older/unknown envelope version", () => {
    seedRecord([{ id: "a" }], CONST.RECORD_VERSION + 1);
    expect(makeStore().store.load()).toEqual([]);
  });

  it("discards a corrupt payload but writes nothing on read", () => {
    seedRecord({ not: "an array" });
    expect(makeStore().store.load()).toEqual([]);
    // A refused domain is dropped on the next write, not rewritten by a read.
    expect(window.localStorage.getItem(CONST.STORAGE.KEY)).toBe(
      JSON.stringify({ version: CONST.RECORD_VERSION, items: { not: "an array" } }),
    );
  });
});

describe("MeasureStore — hydrate + all + count", () => {
  it("hydrate replaces the backing array without persisting", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a" }, { id: "b" }] as MeasureData[]);
    expect(store.all()).toHaveLength(2);
    expect(store.count()).toBe(2);
    expect(window.localStorage.getItem(CONST.STORAGE.KEY)).toBeNull();
  });

  it("all returns the live backing array reference", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a" }] as MeasureData[]);
    expect(store.all()).toBe(store.all());
  });

  it("hydrating the same data twice is idempotent and keeps the backing array", () => {
    const store = makeStore().store;
    const entries = [{ id: "a" }, { id: "b" }] as MeasureData[];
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
    store.add({ id: "a", type: "marker" } as MeasureData);
    expect(store.all()).toHaveLength(1);
    expect(lastEnvelope().items).toHaveLength(1);
    expect(events.emit).toHaveBeenCalledWith("foliplus:layer:item-count:change", {
      id: "layer-1",
    });
  });

  it("keeps order of insertion", () => {
    const store = makeStore().store;
    store.add({ id: "a", type: "marker" } as MeasureData);
    store.add({ id: "b", type: "marker" } as MeasureData);
    expect(store.all().map(m => m.id)).toEqual(["a", "b"]);
  });
});

describe("MeasureStore — remove", () => {
  it("filters out the id and persists", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a" }, { id: "b" }] as MeasureData[]);
    events.emit.mockClear();
    store.remove("a");
    expect(store.all().map(m => m.id)).toEqual(["b"]);
    expect(lastEnvelope().items).toEqual([{ id: "b" }]);
    expect(events.emit).toHaveBeenCalledTimes(1);
  });

  it("is a no-op persist when id is absent (still safe)", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a" }] as MeasureData[]);
    store.remove("missing");
    expect(store.all()).toHaveLength(1);
    // persist runs unconditionally — the contract is "remove then persist"
    expect(lastEnvelope().items).toEqual([{ id: "a" }]);
  });
});

describe("MeasureStore — update", () => {
  it("merges a patch into the matched measurement and persists", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a", type: "marker", lng: 1, lat: 2 }] as MeasureData[]);
    events.emit.mockClear();
    store.update("a", { lat: 9, address: "x" });
    const m = store.all()[0];
    expect(m.lat).toBe(9);
    expect(m.address).toBe("x");
    expect(m.lng).toBe(1); // untouched
    expect(lastEnvelope().items[0]).toEqual({
      id: "a",
      type: "marker",
      lng: 1,
      lat: 9,
      address: "x",
    });
    expect(events.emit).toHaveBeenCalledTimes(1);
  });

  it("is a no-op when id is not found (no persist)", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a" }] as MeasureData[]);
    store.update("missing", { lat: 9 });
    expect(window.localStorage.getItem(CONST.STORAGE.KEY)).toBeNull();
    expect(store.all()[0].lat).toBeUndefined();
  });
});

describe("MeasureStore — mutate", () => {
  it("applies fn to the matched measurement without persisting", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a", lng: 1, lat: 2 }] as MeasureData[]);
    events.emit.mockClear();
    store.mutate("a", m => {
      m.lng = 99;
      m.lat = 98;
    });
    expect(store.all()[0].lng).toBe(99);
    expect(store.all()[0].lat).toBe(98);
    expect(window.localStorage.getItem(CONST.STORAGE.KEY)).toBeNull();
    expect(events.emit).not.toHaveBeenCalled();
  });

  it("is a no-op when id is not found (fn is not called)", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a" }] as MeasureData[]);
    const fn = vi.fn();
    store.mutate("missing", fn);
    expect(fn).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(CONST.STORAGE.KEY)).toBeNull();
  });
});

describe("MeasureStore — mutateAndPersist", () => {
  it("applies fn and persists + emits count", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a", lng: 1 }] as MeasureData[]);
    events.emit.mockClear();
    store.mutateAndPersist("a", m => {
      m.lng = 42;
    });
    expect(store.all()[0].lng).toBe(42);
    expect(lastEnvelope().items[0].lng).toBe(42);
    expect(events.emit).toHaveBeenCalledTimes(1);
  });

  it("is a no-op when id is not found (fn not called, no persist)", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a" }] as MeasureData[]);
    const fn = vi.fn();
    store.mutateAndPersist("missing", fn);
    expect(fn).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(CONST.STORAGE.KEY)).toBeNull();
  });
});

describe("MeasureStore — persistence precision compatibility", () => {
  it("writes a loaded legacy-rounded record back verbatim (no re-rounding/rewrite)", () => {
    // Old records stored 6-decimal rounded coordinates. New records keep
    // full precision; a legacy value is a valid low-precision original and
    // must round-trip unchanged — the record serializes what it holds.
    const legacy = { id: "m_legacy", type: "marker", lng: 121.987654, lat: 31.123457 };
    seedRecord([legacy]);
    const store = makeStore().store;
    store.hydrate(store.load());
    store.add({
      id: "m_new",
      type: "marker",
      lng: 121.987654321,
      lat: 31.123456789,
    } as MeasureData);

    const items = lastEnvelope().items;
    expect(items[0]).toEqual(legacy);
    expect(items[1]).toEqual({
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
    store.hydrate([{ id: "a" }, { id: "b" }] as MeasureData[]);
    events.emit.mockClear();
    store.clear();
    expect(store.all()).toEqual([]);
    expect(store.count()).toBe(0);
    expect(lastEnvelope().items).toEqual([]);
    expect(events.emit).toHaveBeenCalledTimes(1);
  });
});

describe("MeasureStore — persist failure", () => {
  beforeEach(() => {
    // A rejected write schedules the kernel's retry backoff; a fake clock
    // keeps that timer from firing into a later test.
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("hints once when writes are rejected, and keeps emitting the count", () => {
    rejectWrites();
    const { store, showHint } = makeStore();
    store.add({ id: "a", type: "marker" } as MeasureData);
    store.add({ id: "b", type: "marker" } as MeasureData);

    // PERSIST: the hint stays until the user dismisses it rather than vanishing
    // mid-session, since the condition does not clear on its own.
    expect(showHint).toHaveBeenCalledTimes(1);
    expect(showHint).toHaveBeenCalledWith(
      "MeasureControl",
      "",
      "MeasureControl.err_not_saved",
      { duration: 0 },
    );
    // Every change still attempts a write and still refreshes the count column.
    expect(events.emit).toHaveBeenCalledTimes(2);
  });

  it("does not hint when the write succeeds", () => {
    const { store, showHint } = makeStore();
    store.add({ id: "a", type: "marker" } as MeasureData);
    expect(showHint).not.toHaveBeenCalled();
  });

  it("surfaces every failure path, not only add", () => {
    rejectWrites();
    const { store, showHint } = makeStore();
    store.hydrate([{ id: "a" }] as MeasureData[]);

    events.emit.mockClear();
    showHint.mockClear();
    store.remove("a");
    store.clear();
    store.update("missing", { lat: 1 });

    expect(showHint).toHaveBeenCalledTimes(1);
    expect(events.emit).toHaveBeenCalledTimes(2);
  });

  it("re-hints on the next store once a new session starts", () => {
    // The flag is per store, not per module: a second layer panel on the same
    // page builds a fresh MeasureStore and must be able to warn too. A module
    // flag would suppress it forever.
    rejectWrites();
    const first = makeStore();
    const second = makeStore();

    first.store.add({ id: "a" } as MeasureData);
    second.store.add({ id: "a" } as MeasureData);

    expect(first.showHint).toHaveBeenCalledTimes(1);
    expect(second.showHint).toHaveBeenCalledTimes(1);
  });

  it("does not throw when the map has no hint surface", () => {
    rejectWrites();
    const store = new MeasureStore({} as unknown as L.Map, makeControlEnv(), "layer-1");
    expect(() => store.add({ id: "a", type: "marker" } as MeasureData)).not.toThrow();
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
    expect(window.localStorage.getItem(CONST.STORAGE.KEY)).toBeNull();
  });
});

describe("MeasureStore — hydrate reference stability", () => {
  it("keeps the all() reference stable across hydrate calls", () => {
    const store = makeStore().store;
    store.hydrate([{ id: "a" }] as MeasureData[]);
    const ref = store.all();
    store.hydrate([{ id: "b" }] as MeasureData[]);
    expect(store.all()).toBe(ref);
    expect(store.all()).toEqual([{ id: "b" }]);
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
  it("writes the one envelope (key, {version, items})", () => {
    const store = makeStore().store;
    store.add({ id: "a", type: "marker" } as MeasureData);

    expect(lastEnvelope()).toEqual({
      version: CONST.RECORD_VERSION,
      items: store.all(),
    });
  });

  it("writes an empty list on clear", () => {
    const store = makeStore().store;
    store.clear();
    expect(lastEnvelope()).toEqual({ version: CONST.RECORD_VERSION, items: [] });
  });
});

describe("round-trip through the versioned envelope", () => {
  it("save then load returns the same measurements (envelope is transparent)", () => {
    const store = makeStore().store;
    store.add({ id: "a", type: "marker" } as MeasureData);
    store.add({ id: "b", type: "distance" } as MeasureData);

    // A fresh store reads what the previous one wrote: the write-through is
    // transparent to callers.
    expect(makeStore().store.load()).toHaveLength(2);
  });
});

describe("MeasureStore — one record per map", () => {
  it("shares the authority and releases the record only with the last owner", () => {
    const map = makeMap();
    const first = makeStore(map).store;
    const second = makeStore(map).store;
    first.add({ id: "a", type: "marker" } as MeasureData);
    // The second instance reads the same authority, not a private copy.
    expect(second.load()).toHaveLength(1);
    first.dispose();
    // Still registered: the surviving owner keeps writing.
    second.hydrate(second.load());
    second.add({ id: "b", type: "marker" } as MeasureData);
    expect(lastEnvelope().items).toHaveLength(2);
    second.dispose();
    // The last owner released the codec; a remount parses the stored slice.
    const third = makeStore(map).store;
    expect(third.load()).toHaveLength(2);
    third.dispose();
  });
});
