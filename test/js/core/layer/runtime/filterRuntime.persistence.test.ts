// test/js/core/layer/runtime/filterRuntime.persistence.test.ts — per-map
// ownership and the persistence adapter binding of the filter runtime.
import { describe, expect, it } from "vitest";
import {
  BUILTIN_FILTER_HOST,
  FILTER_HOST_CONTRACT_VERSION,
  type FilterRecord,
  type FilterSourceHost,
  ensureLayerApi,
} from "#core/layer/index.js";
import { bindFilterPersistence } from "#core/layer/runtime/filterRuntime.js";

/** The runtime handle the owner module hands back. Its type is not exported: a
 *  test-only import would make it a dead export. */
type FilterRuntime = ReturnType<typeof bindFilterPersistence>;

type TestMap = {
  getContainer: () => { id: string };
  on: () => void;
  foliplus: Record<string, unknown>;
};

const makeMap = (id = "runtime-persistence-map"): TestMap => ({
  getContainer: () => ({ id }),
  on: () => undefined,
  foliplus: {},
});

const memoryAdapter = (): Parameters<FilterRuntime["bindAdapter"]>[0] => {
  let record: FilterRecord | undefined;
  return {
    read: () => record,
    write: next => {
      record = next;
    },
  };
};

const runtimeOf = (map: TestMap): FilterRuntime =>
  bindFilterPersistence(map as never, memoryAdapter());

const RANGE = {
  kind: "atom",
  field: "score",
  op: "between",
  range: [1, 5],
} as const;
const USER_RANGE = {
  kind: "atom",
  field: "score",
  op: "between",
  range: [2, 4],
} as const;

const makeHost = (): FilterSourceHost => ({
  normalize: filter => filter,
  apply: () => undefined,
  invalidate: () => undefined,
  publish: () => undefined,
});

const registration = (layerId: string, source: string, host: FilterSourceHost) => ({
  layerId,
  source,
  host,
  contractVersion: FILTER_HOST_CONTRACT_VERSION,
  // The first-party owners of the reserved slots pass this mark.
  [BUILTIN_FILTER_HOST]: true as const,
});

const alwaysExists = () => true;

describe("filterRuntime — per-map ownership and persistence adapter", () => {
  it("keeps one runtime and one raw store per map; distinct maps are isolated", () => {
    const mapA = makeMap("a");
    const mapB = makeMap("b");
    const a = runtimeOf(mapA as never);
    expect(runtimeOf(mapA as never)).toBe(a);
    expect(runtimeOf(mapB as never)).not.toBe(a);
    expect(a.sources("ghost")).toEqual([]);
    expect(runtimeOf(mapB as never).getFilter("ghost", "p")).toBeUndefined();
  });

  it("bindFilterPersistence writes through the bound adapter and release falls back to memory", () => {
    const map = makeMap("persist");
    const writes: Array<{ layerId: string; value: unknown }> = [];
    const runtime: FilterRuntime = bindFilterPersistence(map as never, {
      read: () => undefined,
      write: (next, layerId) => writes.push({ layerId, value: next }),
    });
    runtime.registerFilterHost(registration("L1", "p", makeHost()));
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: RANGE },
        alwaysExists,
      ),
    ).toEqual({ ok: true, changed: true });
    expect(writes).toHaveLength(1);
    expect(writes[0].layerId).toBe("L1");
  });

  it("stops persisting after the bound adapter is released by identity", () => {
    const map = makeMap("release");
    let stored: unknown;
    const adapter: Parameters<FilterRuntime["bindAdapter"]>[0] = {
      read: () => stored as never,
      write: next => {
        stored = next;
      },
    };
    const runtime = bindFilterPersistence(map as never, adapter);
    runtime.registerFilterHost(registration("L1", "p", makeHost()));
    runtime.dispatchFilter(
      { kind: "filter", id: "L1", source: "p", value: RANGE },
      alwaysExists,
    );
    const persisted = stored;
    expect(persisted).toBeDefined();
    runtime.releaseAdapter(adapter);
    runtime.dispatchFilter(
      { kind: "filter", id: "L1", source: "p", value: USER_RANGE },
      alwaysExists,
    );
    expect(stored).toBe(persisted);
    expect(runtime.getFilter("L1", "p")).toBe(USER_RANGE);
    // Releasing a stale adapter identity is a no-op.
    runtime.releaseAdapter({ read: () => undefined, write: () => {} });
  });

  it("restores the fixture-owned value through the internal seam without a host", () => {
    const runtime = runtimeOf(makeMap("restore") as never);
    runtime.restore("L1", "p", RANGE);
    expect(runtime.getFilter("L1", "p")).toBe(RANGE);
    expect(runtime.getFilterSlot("L1", "p")?.intentOwned).toBe(true);
    expect(runtime.sources("L1")).toContain("p");
  });

  it("reports layer state for hosts, declarations and records only", () => {
    const runtime = runtimeOf(makeMap("layer-state") as never);
    expect(runtime.hasLayerState("L1")).toBe(false);
    runtime.registerFilterHost(registration("L1", "p", makeHost()));
    expect(runtime.hasLayerState("L1")).toBe(true);
    const declaredOnly = runtimeOf(makeMap("layer-state-declared") as never);
    declaredOnly.setDeclaration("D1", "p", RANGE);
    expect(declaredOnly.hasLayerState("D1")).toBe(true);
    expect(declaredOnly.hasLayerState("ghost")).toBe(false);
    const recorded = runtimeOf(makeMap("layer-state-record") as never);
    recorded.restore("R1", "p", USER_RANGE);
    expect(recorded.hasLayerState("R1")).toBe(true);
    expect(recorded.hasLayerState("L1")).toBe(false);
  });

  it("counts only real filter state and rejects an empty layer id", () => {
    const runtime = runtimeOf(makeMap("filter-state") as never);
    // A malformed record under the empty id is never droppable state.
    const malformed = bindFilterPersistence(makeMap("filter-state-empty") as never, {
      read: () => ({ "": { generic: { touched: true, value: RANGE } } }),
      write: () => {},
    });
    expect(malformed.hasFilterState("")).toBe(false);
    expect(runtime.hasFilterState("ghost")).toBe(false);
    // A bare registered host is not droppable state.
    runtime.registerFilterHost(registration("L1", "p", makeHost()));
    expect(runtime.hasFilterState("L1")).toBe(false);
    runtime.setDeclaration("L1", "p", RANGE);
    expect(runtime.hasFilterState("L1")).toBe(true);
    const written = runtimeOf(makeMap("filter-state-written") as never);
    written.restore("R1", "p", USER_RANGE);
    expect(written.hasFilterState("R1")).toBe(true);
  });

  it("propagates a non-host persistence failure unchanged from the adapter", () => {
    const map = makeMap("adapter-throws");
    const runtime = bindFilterPersistence(map as never, {
      read: () => undefined,
      write: () => {
        throw new Error("adapter boom");
      },
    });
    runtime.registerFilterHost(registration("L1", "p", makeHost()));
    expect(() =>
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: RANGE },
        alwaysExists,
      ),
    ).toThrow("adapter boom");
  });

  it("overwrites an existing controller doc when standalone wrote and then cleared all filters", () => {
    const map = makeMap("standalone-reset-bind");
    let persisted: FilterRecord | undefined = {
      L1: { generic: { touched: true, value: USER_RANGE } },
    };
    const controllerAdapter = {
      read: () => persisted,
      write: (next: FilterRecord | undefined) => {
        persisted = next;
      },
    };
    const api = ensureLayerApi(map as never);
    api.registerFilterHost(registration("L1", "generic", makeHost()));
    expect(
      api.dispatch({
        kind: "filter",
        id: "L1",
        source: "generic",
        value: USER_RANGE,
      }),
    ).toEqual({ ok: true, changed: true });
    expect(api.dispatch({ kind: "filterReset", id: "L1" })).toEqual({ ok: true });
    expect(api.getFilterValue("L1", "generic")).toBeUndefined();
    bindFilterPersistence(map as never, controllerAdapter);
    expect(persisted).toBeUndefined();
    expect(api.getFilterValue("L1", "generic")).toBeUndefined();
  });

  it("standalone whole-layer clear removes only that layer from an existing controller doc", () => {
    const map = makeMap("standalone-clear-preserves-other-layer");
    const oldOther: FilterRecord = {
      OTHER: { generic: { touched: true, value: RANGE } },
    };
    let persisted: FilterRecord | undefined = {
      L1: { generic: { touched: true, value: USER_RANGE } },
      ...oldOther,
    };
    const controllerAdapter = {
      read: () => persisted,
      write: (next: FilterRecord | undefined) => {
        persisted = next;
      },
    };
    const api = ensureLayerApi(map as never);
    api.registerFilterHost(registration("L1", "generic", makeHost()));
    api.dispatch({
      kind: "filter",
      id: "L1",
      source: "generic",
      value: USER_RANGE,
    });
    api.dispatch({ kind: "filterReset", id: "L1" });
    bindFilterPersistence(map as never, controllerAdapter);
    expect(persisted).toEqual(oldOther);
    expect(api.getFilterValue("L1", "generic")).toBeUndefined();
    expect(api.getFilterValue("OTHER", "generic")).toEqual(RANGE);
  });

  it("standalone source-level clear removes only that namespace from an existing controller doc", () => {
    const map = makeMap("standalone-source-clear-preserves-siblings");
    let persisted: FilterRecord | undefined = {
      L1: {
        generic: { touched: true, value: USER_RANGE },
        measure: { touched: true, value: USER_RANGE },
      },
      OTHER: { generic: { touched: true, value: RANGE } },
    };
    const controllerAdapter = {
      read: () => persisted,
      write: (next: FilterRecord | undefined) => {
        persisted = next;
      },
    };
    const api = ensureLayerApi(map as never);
    api.registerFilterHost(registration("L1", "generic", makeHost()));
    api.dispatch({
      kind: "filter",
      id: "L1",
      source: "generic",
      value: USER_RANGE,
    });
    api.dispatch({ kind: "filterReset", id: "L1", source: "generic" });
    bindFilterPersistence(map as never, controllerAdapter);
    expect(persisted).toEqual({
      L1: { measure: { touched: true, value: USER_RANGE } },
      OTHER: { generic: { touched: true, value: RANGE } },
    });
    expect(api.getFilterValue("L1", "measure")).toEqual(USER_RANGE);
    expect(api.getFilterValue("L1", "generic")).toBeUndefined();
  });

  it("loads an existing controller doc when a cold standalone runtime bound without mutations", () => {
    const map = makeMap("cold-bind");
    const old: FilterRecord = {
      L1: { generic: { touched: true, value: RANGE } },
    };
    let persisted: FilterRecord | undefined = old;
    const controllerAdapter = {
      read: () => persisted,
      write: (next: FilterRecord | undefined) => {
        persisted = next;
      },
    };
    const api = ensureLayerApi(map as never);
    api.registerFilterHost(registration("L1", "generic", makeHost()));
    bindFilterPersistence(map as never, controllerAdapter);
    expect(api.getFilterValue("L1", "generic")).toEqual(RANGE);
    expect(persisted).toBe(old);
  });
});
