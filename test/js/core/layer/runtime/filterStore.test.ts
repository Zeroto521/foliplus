// Unit tests for core/layer/runtime/filterStore — the single per-layer, multi-source
// filter host orchestration. Persistence is injected: the controller owns
// LayerDoc.layers[id].filter[source] and hands the store read/write closures, so these tests use
// an in-memory adapter and assert on the exact doc record the store writes.
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  FILTER_SOURCE,
  type FilterRecord,
  type FilterSourceHost,
  type FilterValue,
  type LayerFilter,
} from "#core/layer/index.js";
import {
  FilterHostFailure,
  createFilterStore,
  memoryAdapter,
} from "#core/layer/runtime/filterStore.js";

const fakeMap = (id = "test-map"): { getContainer: () => { id: string } } => ({
  getContainer: () => ({ id }),
});

/** An OrderDoc-shaped memory adapter. `writes` records the funnel calls so a
 *  no-op write is distinguishable from a real one without a storage key. */
const createMemoryStore = () => {
  const map = fakeMap();
  let filters: FilterRecord | undefined;
  const writes: { filters: FilterRecord | undefined; layerId: string }[] = [];
  const store = createFilterStore(map as never, {
    read: () => filters,
    write: (next, layerId) => {
      filters = next;
      writes.push({ filters: next, layerId });
    },
  });
  return {
    map,
    store,
    snapshot: () => filters,
    writes,
    seed: (next: FilterRecord | undefined) => {
      filters = next;
    },
    /** The working copy as the next controller would persist it: bind a
     *  recording adapter and read what the standalone session hands it.
     *  Consumes the session, so use it at the end of a test. */
    persist: () => {
      const next = adapterWith();
      store.setAdapter(next.adapter);
      return next.record();
    },
  };
};

/** A plain adapter that records every write, so a carry is observable as the
 *  exact record the next controller would receive. */
const adapterWith = (initial?: FilterRecord) => {
  let record = initial;
  const writes: (FilterRecord | undefined)[] = [];
  return {
    adapter: {
      read: () => record,
      write: (next: FilterRecord | undefined) => {
        record = next;
        writes.push(next);
      },
    },
    record: () => record,
    writes,
  };
};

const makeEnumHost = (domain: readonly string[]): FilterSourceHost => {
  const allowed = new Set(domain);
  return {
    normalize(filter) {
      if (filter?.kind !== "enum" || filter.field !== "type") return undefined;
      const values = filter.values.filter(v => allowed.has(v));
      return values.length > 0 ? { kind: "enum", field: "type", values } : undefined;
    },
    apply: vi.fn(),
    invalidate: vi.fn(),
    publish: vi.fn(),
  };
};

const enumFilter = (...values: string[]): LayerFilter => ({
  kind: "enum",
  field: "type",
  values,
});

describe("filterStore — no public mount (v7)", () => {
  it("never mounts a map.foliplus.filterStore reader or write face", () => {
    const { map, store } = createMemoryStore();
    store.registerHost("L1", "points", makeEnumHost(["marker"]));
    store.setDeclaration("L1", "points", enumFilter("marker"));
    expect((map as { foliplus?: unknown }).foliplus).toBeUndefined();
    expect(store.getFilter("L1", "points")).toEqual(enumFilter("marker"));
  });
});

describe("filterStore — write funnel", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("registered surfaces are reported in registration order", () => {
    const { store } = createMemoryStore();
    store.registerHost("L1", FILTER_SOURCE.GENERIC, makeEnumHost(["marker"]));
    store.registerHost("L1", "measure", makeEnumHost(["distance"]));
    expect(store.sources("L1")).toEqual([FILTER_SOURCE.GENERIC, "measure"]);
  });

  it("re-registers the exact same host idempotently", () => {
    const { store } = createMemoryStore();
    const host = makeEnumHost(["marker"]);
    const release = vi.fn(() =>
      store.unregisterHost("L1", FILTER_SOURCE.GENERIC, host),
    );
    const first = store.registerHost("L1", FILTER_SOURCE.GENERIC, host, release);
    const second = store.registerHost("L1", FILTER_SOURCE.GENERIC, host);
    expect(second).toBe(first);
    second?.();
    expect(release).toHaveBeenCalledTimes(1);
    expect(store.hasHost("L1", FILTER_SOURCE.GENERIC)).toBe(false);
  });

  it("a user write takes the slot: normalized value applied, doc written, ownership set", () => {
    const { store, persist } = createMemoryStore();
    const host = makeEnumHost(["marker", "distance"]);
    store.registerHost("L1", FILTER_SOURCE.GENERIC, host);
    const changed = store.setFilter(
      "L1",
      FILTER_SOURCE.GENERIC,
      enumFilter("marker", "ghost"),
    );
    expect(changed).toBe(true);
    expect(store.getFilter("L1", FILTER_SOURCE.GENERIC)).toEqual(enumFilter("marker"));
    expect(store.isOwned("L1", FILTER_SOURCE.GENERIC)).toBe(true);
    expect(host.apply).toHaveBeenCalledWith(enumFilter("marker"));
    expect(host.publish).not.toHaveBeenCalled();
    // The working copy is what the next controller persists (a whole-record write).
    expect(persist()).toEqual({
      L1: { [FILTER_SOURCE.GENERIC]: { touched: true, value: enumFilter("marker") } },
    });
  });

  it("invalidates the leaf-set cache inside the commit, before apply", () => {
    const { store } = createMemoryStore();
    const calls: string[] = [];
    store.registerHost("L1", FILTER_SOURCE.GENERIC, {
      normalize: filter => filter,
      invalidate: () => calls.push("invalidate"),
      apply: () => calls.push("apply"),
    });
    expect(store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"))).toBe(
      true,
    );
    expect(calls).toEqual(["invalidate", "apply"]);
  });

  it("invalidates before re-applying a declaration on reset", () => {
    const { store } = createMemoryStore();
    const calls: string[] = [];
    store.registerHost("L1", FILTER_SOURCE.GENERIC, {
      normalize: filter => filter,
      invalidate: () => calls.push("invalidate"),
      apply: () => calls.push("apply"),
    });
    store.setDeclaration("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"));
    store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"));
    calls.length = 0;
    store.reset("L1", FILTER_SOURCE.GENERIC);
    expect(calls).toEqual(["invalidate", "apply"]);
  });

  it("replays every host when one host throws, then surfaces the first failure", () => {
    const { store } = createMemoryStore();
    const healthy = makeEnumHost(["marker"]);
    const failing: FilterSourceHost = {
      normalize: filter => filter,
      invalidate: () => {
        throw new Error("invalidate boom");
      },
      apply: vi.fn(),
    };
    store.registerHost("L1", "heatmap", failing);
    store.registerHost("L1", "measure", healthy);
    store.restore("L1", "heatmap", enumFilter("marker"));
    store.restore("L1", "measure", enumFilter("marker"));
    // The failure is still surfaced (the runtime reports it), but only after
    // the remaining hosts on the layer were replayed.
    expect(() => store.invalidateLayer("L1")).toThrow(FilterHostFailure);
    expect(healthy.invalidate).toHaveBeenCalledTimes(1);
    expect(healthy.apply).toHaveBeenCalledWith(enumFilter("marker"));
  });

  it("propagates a non-host failure from the invalidate walk instead of isolating it", () => {
    // The walk isolates host callbacks only: a persistence read failure is a
    // real error the caller must see, not a reportable host failure.
    const store = createFilterStore(
      fakeMap("invalidate-read-boom") as never,
      memoryAdapter(),
    );
    store.registerHost("L1", "heatmap", makeEnumHost(["marker"]));
    // The bind reads once; the walk's own read is the one that fails.
    let reads = 0;
    store.setAdapter({
      read: () => {
        reads += 1;
        if (reads === 2) throw new Error("read boom");
        return undefined;
      },
      write: () => undefined,
    });
    expect(() => store.invalidateLayer("L1")).toThrow("read boom");
  });

  it("reset(layerId, source) clears only that namespace and leaves siblings", () => {
    const { store } = createMemoryStore();
    store.registerHost("L1", FILTER_SOURCE.GENERIC, makeEnumHost(["marker"]));
    store.registerHost("L1", "measure", makeEnumHost(["distance"]));
    store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"));
    store.setFilter("L1", "measure", enumFilter("distance"));
    store.reset("L1", FILTER_SOURCE.GENERIC);
    expect(store.isOwned("L1", FILTER_SOURCE.GENERIC)).toBe(false);
    expect(store.getFilter("L1", FILTER_SOURCE.GENERIC)).toBeUndefined();
    expect(store.isOwned("L1", "measure")).toBe(true);
    expect(store.getFilter("L1", "measure")).toEqual(enumFilter("distance"));
  });

  it("reset(layerId) drops the whole layer's intents (a layer delete)", () => {
    const { store, persist } = createMemoryStore();
    store.registerHost("L1", FILTER_SOURCE.GENERIC, makeEnumHost(["marker"]));
    store.registerHost(
      "L2",
      FILTER_SOURCE.GENERIC,
      makeEnumHost(["marker", "distance"]),
    );
    store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"));
    store.setFilter("L2", FILTER_SOURCE.GENERIC, enumFilter("distance"));
    store.reset("L1");
    expect(store.isOwned("L1", FILTER_SOURCE.GENERIC)).toBe(false);
    expect(persist()).toEqual({
      L2: { [FILTER_SOURCE.GENERIC]: { touched: true, value: enumFilter("distance") } },
    });
  });

  it("never routes persistence through a host callback (no clearPersist channel)", () => {
    const { store } = createMemoryStore();
    const persist = vi.fn();
    const clearPersist = vi.fn();
    const host = {
      ...makeEnumHost(["marker"]),
      persist,
      clearPersist,
    };
    store.registerHost("L1", FILTER_SOURCE.GENERIC, host);
    store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"));
    store.reset("L1", FILTER_SOURCE.GENERIC);
    store.reset("L1");
    expect(persist).not.toHaveBeenCalled();
    expect(clearPersist).not.toHaveBeenCalled();
  });

  it("never calls a host publish side effect (core owns the event)", () => {
    const { store } = createMemoryStore();
    const controller = adapterWith();
    store.setAdapter(controller.adapter);
    const rogueHost: FilterSourceHost = {
      ...makeEnumHost(["marker"]),
      publish: () => {
        window.localStorage.setItem("foliplus_measure_filter_L1", "{}");
      },
    };
    store.registerHost("L1", FILTER_SOURCE.GENERIC, rogueHost);
    store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"));
    store.reset("L1", FILTER_SOURCE.GENERIC);
    expect(store.getFilter("L1", FILTER_SOURCE.GENERIC)).toBeUndefined();
    expect(controller.writes.length).toBe(2);
    expect(window.localStorage.getItem("foliplus_measure_filter_L1")).toBeNull();
  });
});

describe("filterStore — invariants", () => {
  it("a measure slot restores from the declaration and resets back to it", () => {
    const { store } = createMemoryStore();
    store.registerHost("L1", "measure", makeEnumHost(["distance", "time"]));
    const declared = enumFilter("distance");
    expect(store.resolve("L1", "measure", declared)).toEqual(declared);
    expect(store.setFilter("L1", "measure", enumFilter("time"))).toBe(true);
    expect(store.isOwned("L1", "measure")).toBe(true);
    store.reset("L1", "measure");
    expect(store.isOwned("L1", "measure")).toBe(false);
    expect(store.resolve("L1", "measure", declared)).toEqual(declared);
  });

  it("setFilter on an unregistered source is a no-op that writes nothing", () => {
    const { store, writes } = createMemoryStore();
    expect(store.setFilter("L1", "ghost", enumFilter("marker"))).toBe(false);
    expect(writes).toEqual([]);
  });

  it("re-affirming an owned slot writes nothing new", () => {
    const { store } = createMemoryStore();
    const controller = adapterWith();
    store.setAdapter(controller.adapter);
    store.registerHost("L1", FILTER_SOURCE.GENERIC, makeEnumHost(["marker"]));
    store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"));
    expect(store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"))).toBe(
      false,
    );
    expect(controller.writes).toHaveLength(1);
  });

  it("a tombstone reads as no filter while ownership stays true", () => {
    const { store, persist } = createMemoryStore();
    store.registerHost("L1", FILTER_SOURCE.GENERIC, makeEnumHost(["marker"]));
    store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"));
    store.setFilter("L1", FILTER_SOURCE.GENERIC, undefined);
    expect(store.isOwned("L1", FILTER_SOURCE.GENERIC)).toBe(true);
    expect(store.getFilter("L1", FILTER_SOURCE.GENERIC)).toBeUndefined();
    expect(persist()?.L1[FILTER_SOURCE.GENERIC].value).toBeNull();
  });

  it("clearing an empty un-owned slot is a no-op so the declaration can seed", () => {
    const { store, writes } = createMemoryStore();
    store.registerHost("L1", FILTER_SOURCE.GENERIC, makeEnumHost(["marker"]));
    expect(store.setFilter("L1", FILTER_SOURCE.GENERIC, undefined)).toBe(false);
    expect(store.isOwned("L1", FILTER_SOURCE.GENERIC)).toBe(false);
    expect(writes).toEqual([]);
  });

  it("reset of a layer that was never written is a safe no-op", () => {
    const { store, writes } = createMemoryStore();
    store.registerHost("L1", FILTER_SOURCE.GENERIC, makeEnumHost(["marker"]));
    expect(() => store.reset("L1")).not.toThrow();
    expect(() => store.reset("L1", FILTER_SOURCE.GENERIC)).not.toThrow();
    expect(writes).toEqual([]);
  });

  it("reset of an unregistered source on a known layer is a no-op", () => {
    const { store } = createMemoryStore();
    store.registerHost("L1", FILTER_SOURCE.GENERIC, makeEnumHost(["marker"]));
    store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"));
    expect(() => store.reset("L1", "ghost")).not.toThrow();
    expect(store.isOwned("L1", FILTER_SOURCE.GENERIC)).toBe(true);
  });

  it("a captured declaration re-seeds a reset slot immediately", () => {
    const { store } = createMemoryStore();
    store.registerHost("L1", "measure", makeEnumHost(["distance", "time"]));
    store.setDeclaration("L1", "measure", enumFilter("distance"));
    expect(store.getFilter("L1", "measure")).toEqual(enumFilter("distance"));
    expect(store.isOwned("L1", "measure")).toBe(false);
    store.setFilter("L1", "measure", enumFilter("time"));
    store.reset("L1", "measure");
    expect(store.getFilter("L1", "measure")).toEqual(enumFilter("distance"));
    expect(store.isOwned("L1", "measure")).toBe(false);
  });

  it("reset of a layer clears its declarations too (a layer delete)", () => {
    const { store } = createMemoryStore();
    store.registerHost("L1", "measure", makeEnumHost(["distance", "time"]));
    store.setDeclaration("L1", "measure", enumFilter("distance"));
    store.setFilter("L1", "measure", enumFilter("time"));
    store.reset("L1");
    expect(store.getFilter("L1", "measure")).toBeUndefined();
    store.setDeclaration("L1", "measure", enumFilter("distance"));
    expect(store.resolve("L1", "measure", enumFilter("distance"))).toEqual(
      enumFilter("distance"),
    );
  });

  it("filterModel carries host dimensions and kept/total; ghost degrades to empty", () => {
    const { store } = createMemoryStore();
    store.registerHost("L1", FILTER_SOURCE.GENERIC, {
      ...makeEnumHost(["marker"]),
      dimensions: () => [{ key: "type", caption: "type" }] as never,
      counts: () => ({ kept: 3, total: 7 }),
    });
    store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"));
    expect(store.filterModel("L1", FILTER_SOURCE.GENERIC)).toEqual({
      dimensions: [{ key: "type", caption: "type" }],
      filter: enumFilter("marker"),
      kept: 3,
      total: 7,
    });
    expect(store.filterModel("L1", "ghost")).toEqual({
      dimensions: [],
      filter: undefined,
      kept: 0,
      total: 0,
    });
  });

  it("restore writes value and ownership without normalising or applying", () => {
    const { store } = createMemoryStore();
    const applied: Array<LayerFilter | undefined> = [];
    store.registerHost("L1", FILTER_SOURCE.GENERIC, {
      ...makeEnumHost(["marker"]),
      apply: filter => applied.push(filter),
    });
    store.restore("L1", FILTER_SOURCE.GENERIC, enumFilter("marker", "ghost"));
    expect(store.getFilter("L1", FILTER_SOURCE.GENERIC)).toEqual(
      enumFilter("marker", "ghost"),
    );
    expect(store.isOwned("L1", FILTER_SOURCE.GENERIC)).toBe(true);
    expect(applied).toEqual([]);
  });

  it("a declaration is never written to the doc by an unrelated save", () => {
    const { store, persist } = createMemoryStore();
    store.registerHost("L1", "measure", makeEnumHost(["distance", "time"]));
    store.registerHost("L1", FILTER_SOURCE.GENERIC, makeEnumHost(["marker"]));
    store.setDeclaration("L1", "measure", enumFilter("distance"));
    expect(store.getFilter("L1", "measure")).toEqual(enumFilter("distance"));
    expect(store.isOwned("L1", "measure")).toBe(false);
    store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"));
    // Only the owned write is in the working copy: the declaration never is.
    expect(persist()).toEqual({
      L1: { [FILTER_SOURCE.GENERIC]: { touched: true, value: enumFilter("marker") } },
    });
  });

  it("same name on different layers never cross-affects", () => {
    const { store } = createMemoryStore();
    store.registerHost("H1", "points", makeEnumHost(["marker", "distance"]));
    store.registerHost("H2", "points", makeEnumHost(["marker", "distance"]));
    store.setFilter("H1", "points", enumFilter("marker"));
    expect(store.getFilter("H1", "points")).toEqual(enumFilter("marker"));
    expect(store.isOwned("H2", "points")).toBe(false);
    expect(store.sources("H1")).toEqual(["points"]);
    expect(store.sources("H2")).toEqual(["points"]);
  });

  it("a prefix-similar layer id is not another layer's host", () => {
    // Hosts are nested by layer id: "L1" must not match "L10"'s host or
    // record through a bare string prefix.
    const { store } = createMemoryStore();
    const host = makeEnumHost(["marker"]);
    store.registerHost("L10", "points", host);
    expect(store.hasLayerState("L10")).toBe(true);
    expect(store.hasLayerState("L1")).toBe(false);
    store.setFilter("L10", "points", enumFilter("marker"));
    expect(store.getFilter("L10", "points")).toEqual(enumFilter("marker"));
    expect(store.getFilter("L1", "points")).toBeUndefined();
    expect(store.sources("L1")).toEqual([]);
    store.unregisterHost("L10", "points", host);
    expect(store.hasLayerState("L1")).toBe(false);
    // The host is gone but its persisted record still owns L10's state.
    expect(store.hasLayerState("L10")).toBe(true);
  });

  it("keeps NUL-bearing layer ids and sources as distinct structured keys", () => {
    // A joined key cannot tell ("a\0b", "c") from ("a", "b\0c"); the nested
    // table can, and no caller-supplied id needs escaping.
    const { store } = createMemoryStore();
    const first = makeEnumHost(["marker"]);
    const second = makeEnumHost(["marker"]);
    store.registerHost("a\0b", "c", first);
    store.registerHost("a", "b\0c", second);
    expect(store.sources("a\0b")).toEqual(["c"]);
    expect(store.sources("a")).toEqual(["b\0c"]);
    expect(store.setFilter("a\0b", "c", enumFilter("marker"))).toBe(true);
    expect(store.getFilter("a", "b\0c")).toBeUndefined();
    store.unregisterHost("a\0b", "c", first);
    expect(store.hasLayerState("a\0b")).toBe(true); // the persisted record stays
    expect(store.sources("a")).toEqual(["b\0c"]);
  });

  it("a dynamic source is namespaced in the doc but reads back as its raw name", () => {
    const { store, persist } = createMemoryStore();
    store.registerHost("L1", "points", makeEnumHost(["marker"]));
    store.setFilter("L1", "points", enumFilter("marker"));
    expect(store.sources("L1")).toEqual(["points"]);
    expect(store.getFilter("L1", "points")).toEqual(enumFilter("marker"));
    expect(Object.keys(persist()?.L1 ?? {})).toEqual(["dynamic:points"]);
  });

  it("re-registering the same (layerId, name) is idempotent and keeps the value", () => {
    const { store } = createMemoryStore();
    store.registerHost("L1", FILTER_SOURCE.GENERIC, makeEnumHost(["marker"]));
    store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"));
    store.registerHost(
      "L1",
      FILTER_SOURCE.GENERIC,
      makeEnumHost(["marker", "distance"]),
    );
    expect(store.getFilter("L1", FILTER_SOURCE.GENERIC)).toEqual(enumFilter("marker"));
    expect(store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("distance"))).toBe(
      true,
    );
  });

  it("revalidate transforms a committed value without applying or publishing", () => {
    const { store } = createMemoryStore();
    const applied: Array<LayerFilter | undefined> = [];
    const published: Array<LayerFilter | undefined> = [];
    store.registerHost("L1", FILTER_SOURCE.GENERIC, {
      ...makeEnumHost(["marker", "distance"]),
      apply: filter => applied.push(filter),
      publish: filter => published.push(filter),
    });
    store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"));
    applied.length = 0;
    published.length = 0;
    expect(
      store.revalidate("L1", FILTER_SOURCE.GENERIC, filter =>
        filter?.kind === "enum"
          ? { ...filter, values: ["marker", "distance"] }
          : filter,
      ),
    ).toBe(true);
    expect(store.getFilter("L1", FILTER_SOURCE.GENERIC)).toEqual(
      enumFilter("marker", "distance"),
    );
    expect(applied).toEqual([]);
    expect(published).toEqual([]);
  });

  it("revalidate on an un-owned slot follows the declaration without persisting", () => {
    const { store, writes } = createMemoryStore();
    store.registerHost("L1", "measure", makeEnumHost(["distance", "time"]));
    store.setDeclaration("L1", "measure", enumFilter("distance"));
    expect(
      store.revalidate("L1", "measure", filter => (filter ? { ...filter } : filter)),
    ).toBe(false);
    expect(store.isOwned("L1", "measure")).toBe(false);
    expect(writes).toEqual([]);
    expect(store.revalidate("L1", "measure", () => enumFilter("time"))).toBe(true);
    expect(store.getFilter("L1", "measure")).toEqual(enumFilter("time"));
    expect(store.isOwned("L1", "measure")).toBe(false);
    expect(writes).toEqual([]);
  });

  it("revalidate dropping a declaration clears it so the seed can re-establish", () => {
    const { store } = createMemoryStore();
    store.registerHost("L1", "measure", makeEnumHost(["distance", "time"]));
    store.setDeclaration("L1", "measure", enumFilter("distance"));
    expect(store.revalidate("L1", "measure", () => undefined)).toBe(true);
    expect(store.resolve("L1", "measure", enumFilter("distance"))).toEqual(
      enumFilter("distance"),
    );
  });

  it("drop removes the intent and host without applying or publishing", () => {
    const { store } = createMemoryStore();
    const applied: unknown[] = [];
    const published: unknown[] = [];
    store.registerHost("L1", FILTER_SOURCE.GENERIC, {
      ...makeEnumHost(["marker", "distance"]),
      apply: filter => applied.push(filter),
      publish: filter => published.push(filter),
    });
    store.setDeclaration("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"));
    store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("distance"));
    applied.length = 0;
    published.length = 0;
    store.drop("L1", FILTER_SOURCE.GENERIC);
    expect(store.isOwned("L1", FILTER_SOURCE.GENERIC)).toBe(false);
    expect(store.getFilter("L1", FILTER_SOURCE.GENERIC)).toBeUndefined();
    expect(store.resolve("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"))).toEqual(
      enumFilter("marker"),
    );
    expect(applied).toEqual([]);
    expect(published).toEqual([]);
    expect(store.sources("L1")).toEqual([]);
  });

  it("drop is a no-op on an unregistered or empty source", () => {
    const { store, writes } = createMemoryStore();
    expect(store.drop("L1", "ghost")).toBe(false);
    expect(store.sources("L1")).toEqual([]);
    expect(writes).toEqual([]);
  });

  it("reset(source) does not write a second time when the record is cleared between its reads", () => {
    // While a controller is bound the working copy is its document, which can
    // change between reset's ownership check and the shared dropSource read.
    // dropSource must not write a second time, while the host still returns to
    // its declaration (the reset contract).
    const markerValue = enumFilter("marker") as FilterValue;
    const owned: FilterRecord = {
      L1: { [FILTER_SOURCE.GENERIC]: { touched: true, value: markerValue } },
    };
    let reads = 0;
    const writes: { filters: FilterRecord | undefined; layerId: string }[] = [];
    const host = makeEnumHost(["marker"]);
    const store = createFilterStore(fakeMap() as never, memoryAdapter());
    store.setAdapter({
      // 0 = the bind's base read; 1 = reset's check; 2 = dropSource's re-read.
      read: () => {
        const n = reads++;
        return n <= 1 ? owned : {};
      },
      write: (filters, layerId) => writes.push({ filters, layerId }),
    });
    store.registerHost("L1", FILTER_SOURCE.GENERIC, host);
    store.setDeclaration("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"));

    store.reset("L1", FILTER_SOURCE.GENERIC);

    expect(reads).toBe(3);
    expect(writes).toEqual([]);
    expect(host.apply).toHaveBeenCalledWith(enumFilter("marker"));
    expect(host.publish).not.toHaveBeenCalled();
  });

  it("drop leaves a sibling host registered", () => {
    const { store } = createMemoryStore();
    store.registerHost("L1", FILTER_SOURCE.GENERIC, makeEnumHost(["marker"]));
    store.registerHost("L1", "measure", makeEnumHost(["distance"]));
    store.drop("L1", FILTER_SOURCE.GENERIC);
    expect(store.sources("L1")).toEqual(["measure"]);
    expect(store.filterModel("L1", "measure").dimensions).toEqual([]);
  });

  it("drop runs the registration's teardown, as a whole-layer reset does", () => {
    const { store } = createMemoryStore();
    const dispose = vi.fn();
    store.registerHost("L1", FILTER_SOURCE.GENERIC, makeEnumHost(["marker"]), dispose);
    store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"));
    expect(store.drop("L1", FILTER_SOURCE.GENERIC)).toBe(true);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(store.hasHost("L1", FILTER_SOURCE.GENERIC)).toBe(false);
  });

  it("an idempotent re-registration can supply the teardown the first one lacked", () => {
    const { store } = createMemoryStore();
    const host = makeEnumHost(["marker"]);
    expect(store.registerHost("L1", FILTER_SOURCE.GENERIC, host)).toBeUndefined();
    const dispose = vi.fn();
    expect(store.registerHost("L1", FILTER_SOURCE.GENERIC, host, dispose)).toBe(
      dispose,
    );
    store.drop("L1", FILTER_SOURCE.GENERIC);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("hasFields stays optional and the store never calls it", () => {
    const { store } = createMemoryStore();
    store.registerHost("L1", FILTER_SOURCE.GENERIC, makeEnumHost(["marker"]));
    expect(store.filterModel("L1", FILTER_SOURCE.GENERIC).dimensions).toEqual([]);
    expect(store.getFilter("L1", FILTER_SOURCE.GENERIC)).toBeUndefined();
  });

  it("eager registration never touches the doc", () => {
    const { store, writes, snapshot } = createMemoryStore();
    const apply = vi.fn();
    store.registerHost("L1", FILTER_SOURCE.GENERIC, {
      ...makeEnumHost(["marker"]),
      apply,
    });
    expect(apply).not.toHaveBeenCalled();
    expect(store.sources("L1")).toEqual([FILTER_SOURCE.GENERIC]);
    expect(writes).toEqual([]);
    expect(snapshot()).toBeUndefined();
  });

  it("whole-layer reset keeps sibling layers", () => {
    const { store, persist } = createMemoryStore();
    store.registerHost("L1", FILTER_SOURCE.GENERIC, makeEnumHost(["marker"]));
    store.registerHost(
      "L2",
      FILTER_SOURCE.GENERIC,
      makeEnumHost(["marker", "distance"]),
    );
    store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"));
    store.setFilter("L2", FILTER_SOURCE.GENERIC, enumFilter("distance"));
    store.reset("L1");
    expect(store.isOwned("L1", FILTER_SOURCE.GENERIC)).toBe(false);
    expect(store.getFilter("L2", FILTER_SOURCE.GENERIC)).toEqual(
      enumFilter("distance"),
    );
    expect(Object.keys(persist() ?? {})).toEqual(["L2"]);
  });

  it("unregisterHost removes only the host, keeping the doc intent", () => {
    const { store } = createMemoryStore();
    const oldHost = makeEnumHost(["marker", "distance"]);
    oldHost.dimensions = () => [{ key: "old", caption: "old" }] as never;
    store.registerHost("L1", FILTER_SOURCE.GENERIC, oldHost);
    store.setDeclaration("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"));
    store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("distance"));

    store.unregisterHost("L1", FILTER_SOURCE.GENERIC);

    expect(store.sources("L1")).toEqual([FILTER_SOURCE.GENERIC]);
    expect(store.filterModel("L1", FILTER_SOURCE.GENERIC).dimensions).toEqual([]);
    expect(store.isOwned("L1", FILTER_SOURCE.GENERIC)).toBe(true);
    expect(store.getFilter("L1", FILTER_SOURCE.GENERIC)).toEqual(
      enumFilter("distance"),
    );
    const freshHost = makeEnumHost(["marker"]);
    freshHost.dimensions = () => [{ key: "fresh", caption: "fresh" }] as never;
    store.registerHost("L1", FILTER_SOURCE.GENERIC, freshHost);
    expect(store.filterModel("L1", FILTER_SOURCE.GENERIC).dimensions).toEqual([
      { key: "fresh", caption: "fresh" },
    ]);
  });

  it("unregisterHost is idempotent and leaves sibling hosts intact", () => {
    const { store } = createMemoryStore();
    store.registerHost("L1", FILTER_SOURCE.GENERIC, makeEnumHost(["marker"]));
    store.registerHost("L1", "measure", makeEnumHost(["distance"]));
    expect(() => store.unregisterHost("L1", FILTER_SOURCE.GENERIC)).not.toThrow();
    expect(() => store.unregisterHost("L1", FILTER_SOURCE.GENERIC)).not.toThrow();
    expect(store.sources("L1")).toEqual(["measure"]);
  });

  it("setAdapter rebinds a second controller's doc without losing hosts", () => {
    const a = createMemoryStore();
    const b = createMemoryStore();
    a.store.registerHost(
      "L1",
      FILTER_SOURCE.GENERIC,
      makeEnumHost(["marker", "distance"]),
    );
    a.store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"));
    a.store.setAdapter({
      read: () => b.snapshot(),
      write: (filters, layerId) => {
        b.seed(filters);
        b.writes.push({ filters, layerId });
      },
    });
    // The standalone record is carried into the first controller document.
    expect(a.store.getFilter("L1", FILTER_SOURCE.GENERIC)).toEqual(
      enumFilter("marker"),
    );
    expect(a.store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("distance"))).toBe(
      true,
    );
    expect(b.snapshot()).toEqual({
      L1: { [FILTER_SOURCE.GENERIC]: { touched: true, value: enumFilter("distance") } },
    });
  });

  it("releaseAdapter pops the current adapter and restores the one below it", () => {
    const a = createMemoryStore();
    const b = createMemoryStore();
    a.store.registerHost(
      "L1",
      FILTER_SOURCE.GENERIC,
      makeEnumHost(["marker", "distance"]),
    );
    const adapterA = {
      read: () => a.snapshot(),
      write: (filters: FilterRecord | undefined, layerId: string) => {
        a.seed(filters);
        a.writes.push({ filters, layerId });
      },
    };
    const adapterB = {
      read: () => b.snapshot(),
      write: (filters: FilterRecord | undefined, layerId: string) => {
        b.seed(filters);
        b.writes.push({ filters, layerId });
      },
    };
    a.store.setAdapter(adapterA);
    a.store.setAdapter(adapterB);
    // Releasing the current adapter restores the one below it: the older
    // controller's persistence comes back, not the in-memory seam.
    a.store.releaseAdapter(adapterB);
    a.store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("distance"));
    expect(b.writes).toHaveLength(0);
    expect(a.writes).toHaveLength(1);
    expect(a.store.getFilter("L1", FILTER_SOURCE.GENERIC)).toEqual(
      enumFilter("distance"),
    );
  });

  it("releaseAdapter removes by identity and hands the document to the session", () => {
    const { store } = createMemoryStore();
    store.registerHost(
      "L1",
      FILTER_SOURCE.GENERIC,
      makeEnumHost(["marker", "distance"]),
    );
    store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"));
    const writes: string[] = [];
    const adapterA = {
      read: () => undefined,
      write: (_filters: FilterRecord | undefined, layerId: string) => {
        writes.push(`A:${layerId}`);
      },
    };
    let bRecord: FilterRecord | undefined;
    const adapterB = {
      read: () => bRecord,
      write: (filters: FilterRecord | undefined, layerId: string) => {
        bRecord = filters;
        writes.push(`B:${layerId}`);
      },
    };
    store.setAdapter(adapterA);
    store.setAdapter(adapterB);
    // A stale release removes A from the stack without touching the current B.
    store.releaseAdapter(adapterA);
    store.releaseAdapter({ read: () => undefined, write: () => undefined });
    store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("distance"));
    // Binding A carried the standalone record into A's document; the stale
    // release of A and the unknown release leave the current B alone.
    expect(writes).toEqual(["A:", "B:L1"]);
    // The last release hands B's document to the standalone session: it is the
    // latest truth, not the pre-binding record.
    store.releaseAdapter(adapterB);
    expect(store.getFilter("L1", FILTER_SOURCE.GENERIC)).toEqual(
      enumFilter("distance"),
    );
    // ...and the next binding receives it as an authoritative replacement.
    const next = adapterWith();
    store.setAdapter(next.adapter);
    expect(next.record()).toEqual({
      L1: { [FILTER_SOURCE.GENERIC]: { touched: true, value: enumFilter("distance") } },
    });
  });

  it("generic and measure sources on the same layer never cross-affect", () => {
    const { store } = createMemoryStore();
    store.registerHost("L1", FILTER_SOURCE.GENERIC, {
      normalize: filter => filter,
      invalidate: vi.fn(),
      apply: vi.fn(),
      publish: vi.fn(),
    });
    store.registerHost(
      "L1",
      FILTER_SOURCE.MEASURE,
      makeEnumHost(["marker", "distance"]),
    );
    const generic = {
      kind: "atom",
      field: "mag",
      op: "between",
      range: [2, 8],
    } as LayerFilter;
    store.setFilter("L1", FILTER_SOURCE.GENERIC, generic);
    expect(store.getFilter("L1", FILTER_SOURCE.GENERIC)).toEqual(generic);
    expect(store.getFilter("L1", FILTER_SOURCE.MEASURE)).toBeUndefined();
    store.setFilter("L1", FILTER_SOURCE.MEASURE, enumFilter("marker"));
    expect(store.getFilter("L1", FILTER_SOURCE.GENERIC)).toEqual(generic);
    expect(store.sources("L1")).toEqual([FILTER_SOURCE.GENERIC, FILTER_SOURCE.MEASURE]);
  });

  it("a generic reset clears only the generic namespace and keeps the declaration", () => {
    const { store } = createMemoryStore();
    const apply = vi.fn();
    store.registerHost("L1", FILTER_SOURCE.GENERIC, {
      normalize: filter => filter,
      invalidate: vi.fn(),
      apply,
      publish: vi.fn(),
    });
    store.setDeclaration("L1", FILTER_SOURCE.GENERIC, enumFilter("distance"));
    store.setFilter("L1", FILTER_SOURCE.GENERIC, {
      kind: "atom",
      field: "mag",
      op: "between",
      range: [2, 8],
    } as LayerFilter);
    store.reset("L1", FILTER_SOURCE.GENERIC);
    expect(store.getFilter("L1", FILTER_SOURCE.GENERIC)).toEqual(
      enumFilter("distance"),
    );
    expect(store.isOwned("L1", FILTER_SOURCE.GENERIC)).toBe(false);
    expect(apply).toHaveBeenCalledWith(enumFilter("distance"));
  });

  it("a store with only the memory adapter keeps intents in memory only", () => {
    window.localStorage.clear();
    const store = createFilterStore(
      fakeMap("standalone-map") as never,
      memoryAdapter(),
    );
    store.registerHost("L1", FILTER_SOURCE.GENERIC, makeEnumHost(["marker"]));
    expect(store.setFilter("L1", FILTER_SOURCE.GENERIC, enumFilter("marker"))).toBe(
      true,
    );
    expect(store.getFilter("L1", FILTER_SOURCE.GENERIC)).toEqual(enumFilter("marker"));
    // The fallback is explicitly not persistence: nothing reaches storage.
    expect(window.localStorage.length).toBe(0);
  });
});

describe("filterStore — adapter lifecycle and transient carries", () => {
  /** A non-optional enum value for seeded persisted records. */
  const enumValue = (...values: string[]): NonNullable<LayerFilter> => ({
    kind: "enum",
    field: "type",
    values,
  });

  it("hasLayerState ignores another layer's host before the matching one", () => {
    const { store } = createMemoryStore();
    store.registerHost("other", "p", makeEnumHost(["marker"]));
    store.registerHost("L1", "p", makeEnumHost(["marker"]));
    expect(store.hasLayerState("L1")).toBe(true);
    expect(store.hasLayerState("ghost")).toBe(false);
  });

  it("a released controller's record is authoritative when the next controller binds", () => {
    const store = createFilterStore(
      fakeMap("authoritative-bind") as never,
      memoryAdapter(),
    );
    const first = adapterWith();
    store.setAdapter(first.adapter);
    store.registerHost("L1", "p", makeEnumHost(["marker"]));
    store.setFilter("L1", "p", enumFilter("marker"));
    store.releaseAdapter(first.adapter);
    // A stale record already sitting in the next controller's document must be
    // replaced, not merged: the released controller's document is the truth.
    const second = adapterWith({
      EXTRA: { generic: { touched: true, value: enumValue("marker") } },
    });
    store.setAdapter(second.adapter);
    expect(second.record()).toEqual(first.record());
    expect(second.record()?.EXTRA).toBeUndefined();
  });

  it("binds an empty transient session over an empty controller document", () => {
    const store = createFilterStore(fakeMap("empty-bind") as never, memoryAdapter());
    store.registerHost("L1", "p", makeEnumHost(["marker"]));
    store.setFilter("L1", "p", enumFilter("marker"));
    store.reset("L1");
    const next = adapterWith();
    store.setAdapter(next.adapter);
    expect(next.writes).toEqual([undefined]);
  });

  it("keeps a later standalone write over an earlier whole-layer clear", () => {
    const store = createFilterStore(
      fakeMap("rewrite-after-clear") as never,
      memoryAdapter(),
    );
    store.registerHost("L1", "p", makeEnumHost(["marker", "park"]));
    store.setFilter("L1", "p", enumFilter("marker"));
    store.reset("L1");
    // A whole-layer reset is a layer delete: it releases the host too, so a
    // later write needs a re-add first (N1). The transient tracking below is
    // what this test pins.
    store.registerHost("L1", "p", makeEnumHost(["marker", "park"]));
    store.setFilter("L1", "p", enumFilter("park"));
    const next = adapterWith({
      L1: {
        "dynamic:p": { touched: true, value: enumValue("marker") },
        measure: { touched: true, value: enumValue("marker") },
      },
      OTHER: { generic: { touched: true, value: enumValue("marker") } },
    });
    store.setAdapter(next.adapter);
    // The whole-layer clear replaces the old layer: its other namespaces go.
    expect(next.record()?.L1).toEqual({
      "dynamic:p": { touched: true, value: enumFilter("park") },
    });
    // Untouched layers already stored in the controller's document survive.
    expect(next.record()?.OTHER).toBeDefined();
  });

  it("clears a source the standalone record no longer owns", () => {
    const store = createFilterStore(fakeMap("source-clear") as never, memoryAdapter());
    store.registerHost("L1", "p", makeEnumHost(["marker"]));
    store.setFilter("L1", "p", enumFilter("marker"));
    store.reset("L1", "p");
    const next = adapterWith({
      L1: { "dynamic:p": { touched: true, value: enumValue("marker") } },
    });
    store.setAdapter(next.adapter);
    expect(next.writes).toEqual([undefined]);
  });

  it("the creation adapter only seeds the session and is never written", () => {
    const seed = memoryAdapter();
    seed.write(
      {
        SEED: {
          generic: { touched: true, value: enumFilter("marker") as FilterValue },
        },
      },
      "",
    );
    const seedWrite = vi.spyOn(seed, "write");
    const store = createFilterStore(fakeMap("seed") as never, seed);
    // The creation adapter's record is the session's first working copy.
    expect(store.getFilter("SEED", "generic")).toEqual(enumFilter("marker"));
    store.registerHost("L1", "p", makeEnumHost(["marker", "park"]));
    store.setFilter("L1", "p", enumFilter("marker"));
    // Writes go to the session, never back to the adapter that seeded it.
    expect(seedWrite).not.toHaveBeenCalled();
    // It is not a binding either: releasing it is a no-op.
    store.releaseAdapter(seed);
    expect(store.getFilter("L1", "p")).toEqual(enumFilter("marker"));
  });
});

describe("filterStore — session convergence", () => {
  const enumValue = (...values: string[]): NonNullable<LayerFilter> => ({
    kind: "enum",
    field: "type",
    values,
  });
  const marker = enumValue("marker");
  const park = enumValue("park");
  const slot = (value: NonNullable<LayerFilter>) => ({ touched: true as const, value });

  it("writes an empty carried record verbatim when the session is authoritative", () => {
    const floor = memoryAdapter();
    const store = createFilterStore(fakeMap("authoritative-empty") as never, floor);
    const first = adapterWith({});
    store.setAdapter(first.adapter);
    store.releaseAdapter(first.adapter);
    // The released document is `{}`, not "nothing": authoritative writes it as-is.
    const second = adapterWith();
    store.setAdapter(second.adapter);
    expect(second.writes).toEqual([{}]);
  });

  it("deletes a whole-cleared layer and keeps the other layers", () => {
    const store = createFilterStore(fakeMap("whole-clear") as never, memoryAdapter());
    store.registerHost("L1", "p", makeEnumHost(["marker"]));
    store.setFilter("L1", "p", marker);
    store.reset("L1");
    const next = adapterWith({
      L1: { measure: slot(marker) },
      OTHER: { generic: slot(marker) },
    });
    store.setAdapter(next.adapter);
    expect(next.record()).toEqual({ OTHER: { generic: slot(marker) } });
  });

  it("leaves the document alone when a touched source is not in it", () => {
    const store = createFilterStore(fakeMap("source-absent") as never, memoryAdapter());
    store.registerHost("L1", "p", makeEnumHost(["marker"]));
    store.setFilter("L1", "p", marker);
    store.reset("L1", "p");
    const seeded = { L1: { "dynamic:q": slot(park) } };
    const next = adapterWith(seeded);
    store.setAdapter(next.adapter);
    expect(next.writes).toEqual([seeded]);
  });

  it("stays on the previous binding when the next adapter read throws", () => {
    const floor = memoryAdapter();
    const store = createFilterStore(fakeMap("atomic-read") as never, floor);
    store.registerHost("L1", "p", makeEnumHost(["marker", "park"]));
    store.setFilter("L1", "p", marker);
    const bad = {
      read: () => {
        throw new Error("read boom");
      },
      write: vi.fn(),
    };
    expect(() => store.setAdapter(bad)).toThrow("read boom");
    // The failed binding is not on the stack: reads and writes still use the session.
    expect(store.getFilter("L1", "p")).toEqual(marker);
    expect(store.setFilter("L1", "p", park)).toBe(true);
    expect(bad.write).not.toHaveBeenCalled();
  });

  it("stays on the previous binding when the next adapter write throws", () => {
    const floor = memoryAdapter();
    const store = createFilterStore(fakeMap("atomic-write") as never, floor);
    store.registerHost("L1", "p", makeEnumHost(["marker", "park"]));
    store.setFilter("L1", "p", marker);
    const bad = {
      read: () => ({}),
      write: () => {
        throw new Error("write boom");
      },
    };
    expect(() => store.setAdapter(bad)).toThrow("write boom");
    expect(store.getFilter("L1", "p")).toEqual(marker);
  });

  it("does not carry a consumed session into a second controller", () => {
    const store = createFilterStore(
      fakeMap("no-cross-carry") as never,
      memoryAdapter(),
    );
    const first = adapterWith({ L1: { "dynamic:p": slot(marker) } });
    store.setAdapter(first.adapter);
    store.releaseAdapter(first.adapter);
    // Binding consumes the released snapshot and empties the session.
    const second = adapterWith();
    store.setAdapter(second.adapter);
    expect(second.record()).toEqual(first.record());
    // A second controller bound above it must keep its own document.
    const third = adapterWith({ KEEP: { generic: slot(marker) } });
    store.setAdapter(third.adapter);
    expect(third.record()).toEqual({ KEEP: { generic: slot(marker) } });
  });

  it("binding with an empty session writes nothing", () => {
    const store = createFilterStore(fakeMap("cold-bind") as never, memoryAdapter());
    const next = adapterWith();
    store.setAdapter(next.adapter);
    expect(next.writes).toEqual([]);
  });

  it("binding writes the carried record once, as a whole-record write", () => {
    const store = createFilterStore(fakeMap("one-write") as never, memoryAdapter());
    store.registerHost("L1", "p", makeEnumHost(["marker"]));
    store.setFilter("L1", "p", marker);
    const writes: { filters: FilterRecord | undefined; layerId: string }[] = [];
    store.setAdapter({
      read: () => undefined,
      write: (filters, layerId) => writes.push({ filters, layerId }),
    });
    expect(writes).toEqual([
      { filters: { L1: { "dynamic:p": slot(marker) } }, layerId: "" },
    ]);
  });

  it("an authoritative empty session clears the next controller's stale document", () => {
    const store = createFilterStore(
      fakeMap("authoritative-empty-b") as never,
      memoryAdapter(),
    );
    const first = adapterWith();
    store.setAdapter(first.adapter);
    store.releaseAdapter(first.adapter);
    // The released document is empty and authoritative: it replaces, not merges.
    const second = adapterWith({ EXTRA: { generic: slot(marker) } });
    store.setAdapter(second.adapter);
    expect(second.record()).toBeUndefined();
  });
});
