// Unit tests for core/layer/runtime/filterRuntime — the public LayerAPI filter
// slot implementation over the internal per-map store.
import { describe, expect, it, vi } from "vitest";
import {
  FILTER_HOST_CONTRACT_VERSION,
  type FilterHostRegistration,
  type FilterRecord,
  type FilterSourceHost,
  LAYER_REASON,
  type LayerFilter,
  type LayerFilterModel,
  type LayerFilterSlot,
  ensureLayerAPI,
} from "#core/layer/index.js";
import { bindFilterPersistence } from "#core/layer/runtime/filterRuntime.js";

/** The runtime handle the owner module hands back. Its type is not exported: a
 *  test-only import would make it a dead export. */
type FilterRuntime = ReturnType<typeof bindFilterPersistence>;

type TestMap = {
  getContainer: () => { id: string };
  on: () => void;
  foliplus: Record<string, unknown> & {
    onError?: (event: string, error: unknown) => void;
  };
};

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

const makeMap = (id = "runtime-map"): TestMap => ({
  getContainer: () => ({ id }),
  on: () => undefined,
  foliplus: {},
});

const frozenFixture = <T>(value: T): T => {
  const seen = new WeakSet<object>();
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    for (const item of Array.isArray(node) ? node : Object.values(node)) visit(item);
    Object.freeze(node);
  };
  visit(value);
  return value;
};

const RANGE: LayerFilter = frozenFixture({
  kind: "atom",
  field: "score",
  op: "between",
  range: [1, 5],
});
const USER_RANGE: LayerFilter = frozenFixture({
  kind: "atom",
  field: "score",
  op: "between",
  range: [2, 4],
});
const ENUM: LayerFilter = frozenFixture({
  kind: "enum",
  field: "kind",
  values: ["a"],
});

const makeHost = (overrides: Partial<FilterSourceHost> = {}): FilterSourceHost => ({
  normalize: filter => filter,
  apply: vi.fn(),
  invalidate: vi.fn(),
  publish: vi.fn(),
  dimensions: () => [{ kind: "range", field: "score", range: [0, 10], step: 1 }],
  counts: () => ({ kept: 3, total: 10 }),
  fields: () => [{ value: "score", label: "score", numeric: true }],
  ...overrides,
});

const registration = (
  layerId: string,
  source: string,
  host: FilterSourceHost,
  contractVersion = 1,
) => ({ layerId, source, host, contractVersion: contractVersion as 1 });

const alwaysExists = () => true;
const neverExists = () => false;

describe("filterRuntime — host lifecycle", () => {
  it("invalidateContent drops the host memo and replays its committed filter", () => {
    const runtime = runtimeOf(makeMap() as never);
    const host = makeHost();
    const release = runtime.registerFilterHost(registration("L1", "generic", host));
    runtime.restore("L1", "generic", RANGE);

    runtime.invalidateContent("L1");

    expect(host.invalidate).toHaveBeenCalledTimes(1);
    expect(host.apply).toHaveBeenCalledWith(RANGE);
    runtime.invalidateContent("");
    runtime.invalidateContent("ghost");
    expect(host.invalidate).toHaveBeenCalledTimes(1);
    release();
  });

  it("registers a host, reads a frozen pure-data model and disposer removes it", () => {
    const runtime = runtimeOf(makeMap() as never);
    const host = makeHost();
    const release = runtime.registerFilterHost(registration("L1", "generic", host));
    runtime.setDeclaration("L1", "generic", RANGE);

    const slot = runtime.getFilterSlot("L1", "generic") as LayerFilterSlot;
    expect(Object.isFrozen(slot)).toBe(true);
    expect(Object.isFrozen(slot.declared)).toBe(true);
    expect(
      Object.isFrozen((slot.declared as unknown as { range: number[] }).range),
    ).toBe(true);
    expect(slot.layerId).toBe("L1");
    expect(slot.source).toBe("generic");
    expect(slot.declared).toBe(RANGE);
    expect(slot.owned).toBe(false);
    expect(slot.value).toBe(RANGE);
    expect(slot.resolved).toBe(RANGE);
    // The read returns the stored AST reference — no copy.
    expect(runtime.getFilter("L1", "generic")).toBe(RANGE);

    const model = runtime.getFilterModel("L1", "generic") as LayerFilterModel;
    expect(model).toEqual({
      dimensions: [{ kind: "range", field: "score", range: [0, 10], step: 1 }],
      filter: RANGE,
      kept: 3,
      total: 10,
      fields: [{ value: "score", label: "score", numeric: true }],
    });
    expect(Object.isFrozen(model)).toBe(true);
    expect("onField" in model).toBe(false);

    release();
    release(); // idempotent
    expect(runtime.getFilterSlot("L1", "generic")).not.toBeNull(); // declaration still exists
    expect(runtime.getFilterModel("L1", "generic")).toBeNull();
  });

  it("returns null for an unknown slot and undefined for an unknown filter", () => {
    const runtime = runtimeOf(makeMap() as never);
    expect(runtime.getFilterSlot("ghost", "generic")).toBeNull();
    expect(runtime.getFilter("ghost", "generic")).toBeUndefined();
    expect(runtime.getFilterModel("ghost", "generic")).toBeNull();
    expect(runtime.getFilterSlot("", "generic")).toBeNull();
    expect(runtime.getFilter("ghost", "")).toBeUndefined();
    expect(runtime.getFilterModel("ghost", "")).toBeNull();
  });

  it("deep-freezes the normalized AST once and returns the stored frozen identity", () => {
    const runtime = runtimeOf(makeMap() as never);
    const mutable = {
      kind: "or",
      children: [
        { kind: "atom", field: "score", op: "between", range: [1, 5] },
        { kind: "enum", field: "kind", values: ["a"] },
      ],
    } as never;
    runtime.registerFilterHost(
      registration("L1", "p", makeHost({ normalize: () => mutable })),
    );
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: RANGE },
        alwaysExists,
      ),
    ).toEqual({ ok: true, changed: true });
    const stored = runtime.getFilter("L1", "p") as any;
    expect(stored).toBe(mutable);
    expect(Object.isFrozen(stored)).toBe(true);
    expect(Object.isFrozen(stored.children)).toBe(true);
    expect(Object.isFrozen(stored.children[0])).toBe(true);
    expect(Object.isFrozen(stored.children[0].range)).toBe(true);
    expect(Object.isFrozen(stored.children[1].values)).toBe(true);
    expect(runtime.getFilter("L1", "p")).toBe(stored);
    expect(() => stored.children.push({})).toThrow(TypeError);
  });

  it("deep-freezes declarations and detaches host model data into frozen copies", () => {
    const runtime = runtimeOf(makeMap() as never);
    const dimensions = [
      {
        kind: "enum",
        field: "kind",
        options: [{ value: "a", label: "A" }],
      },
    ];
    const fields = [{ value: "score", label: "score", numeric: true }];
    runtime.registerFilterHost(
      registration(
        "L1",
        "p",
        makeHost({
          dimensions: () => dimensions as never,
          fields: () => fields,
        }),
      ),
    );
    const declared = { kind: "enum", field: "kind", values: ["a"] } as any;
    runtime.setDeclaration("L1", "p", declared);
    expect(Object.isFrozen(declared)).toBe(true);
    expect(Object.isFrozen(declared.values)).toBe(true);
    const model = runtime.getFilterModel("L1", "p") as any;
    expect(Object.isFrozen(model)).toBe(true);
    expect(Object.isFrozen(model.dimensions)).toBe(true);
    expect(Object.isFrozen(model.dimensions[0])).toBe(true);
    expect(Object.isFrozen(model.dimensions[0].options)).toBe(true);
    expect(Object.isFrozen(model.dimensions[0].options[0])).toBe(true);
    expect(Object.isFrozen(model.fields)).toBe(true);
    expect(Object.isFrozen(model.fields[0])).toBe(true);
    expect(Object.isFrozen(model.filter)).toBe(true);
    // The host keeps its own mutable arrays; the public model is a detached copy.
    expect(model.dimensions).not.toBe(dimensions);
    expect(model.dimensions[0]).not.toBe(dimensions[0]);
    expect(model.fields).not.toBe(fields);
    expect(Object.isFrozen(dimensions)).toBe(false);
    expect(Object.isFrozen(dimensions[0].options)).toBe(false);
    expect(Object.isFrozen(fields[0])).toBe(false);
    expect(() => model.dimensions.push({})).toThrow(TypeError);
    expect(() => model.dimensions[0].options.push({})).toThrow(TypeError);
    expect(() => {
      model.fields[0].label = "mutated";
    }).toThrow(TypeError);
    expect(fields[0].label).toBe("score");
    // The slot exposes the same frozen AST identity, not a mutable copy.
    const slot = runtime.getFilterSlot("L1", "p");
    expect(slot?.value).toBe(declared);
    expect(Object.isFrozen(slot?.value)).toBe(true);
  });

  it("deep-freezes nested nodes even when the normalized root was already shallow-frozen", () => {
    const runtime = runtimeOf(makeMap("shallow-frozen") as never);
    const children = [{ kind: "atom", field: "score", op: "eq", value: 2 }];
    const shallow = Object.freeze({ kind: "or", children }) as never;
    runtime.registerFilterHost(
      registration("L1", "p", makeHost({ normalize: () => shallow })),
    );
    runtime.dispatchFilter(
      { kind: "filter", id: "L1", source: "p", value: RANGE },
      alwaysExists,
    );
    expect(runtime.getFilter("L1", "p")).toBe(shallow);
    expect(Object.isFrozen(children)).toBe(true);
    expect(Object.isFrozen(children[0])).toBe(true);
  });

  it("ignores malformed registrations and unsupported contract versions with a no-op disposer", () => {
    const map = makeMap();
    const runtime = runtimeOf(map as never);
    const host = makeHost();
    for (const bad of [
      registration("L1", "generic", host, 2),
      { layerId: "", source: "generic", host, contractVersion: 1 },
      { layerId: "L1", source: "", host, contractVersion: 1 },
      { layerId: "L1", source: "generic", host: null, contractVersion: 1 },
      {
        layerId: "L1",
        source: "generic",
        contractVersion: 1,
        host: { normalize: 1, apply: 1, invalidate: 1 },
      },
      undefined,
    ]) {
      const dispose = runtime.registerFilterHost(bad as never);
      expect(typeof dispose).toBe("function");
      dispose();
    }
    expect(runtime.getFilterSlot("L1", "generic")).toBeNull();
  });

  it("pins the host contract version as the literal 1", () => {
    const ok: FilterHostRegistration = {
      layerId: "L1",
      source: "p",
      host: makeHost(),
      contractVersion: FILTER_HOST_CONTRACT_VERSION,
    };
    expect(ok.contractVersion).toBe(1);
    // @ts-expect-error contractVersion is the literal type, not number: a bump
    // must change the constant (and every registration with it).
    const bumped: FilterHostRegistration = { ...ok, contractVersion: 2 };
    void bumped;
  });

  it("refuses a second host and keeps the first until it is released", () => {
    const onError = vi.fn();
    const map = makeMap();
    map.foliplus.onError = onError;
    const runtime = runtimeOf(map as never);
    const first = makeHost();
    const second = makeHost();
    const releaseFirst = runtime.registerFilterHost(registration("L1", "p", first));
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: RANGE },
        alwaysExists,
      ),
    ).toEqual({ ok: true, changed: true });
    const releaseSecond = runtime.registerFilterHost(registration("L1", "p", second));
    expect(runtime.getFilter("L1", "p")).toBe(RANGE);
    expect(onError.mock.calls[0]?.[0]).toBe(LAYER_REASON.filter.HOST_CONFLICT);
    const reported = onError.mock.calls[0]?.[1] as Error;
    expect(reported.message).toMatch(/^\[filterRuntime\] filter host conflict /);
    releaseSecond();
    expect(runtime.getFilterModel("L1", "p")).not.toBeNull();
    releaseFirst();
    expect(runtime.getFilterModel("L1", "p")).toBeNull();
    runtime.registerFilterHost(registration("L1", "p", second))();
  });

  it("releases every host of one layer on a whole-layer reset, idempotently", () => {
    const runtime = runtimeOf(makeMap() as never);
    const releaseP = runtime.registerFilterHost(registration("L1", "p", makeHost()));
    const releaseQ = runtime.registerFilterHost(registration("L1", "q", makeHost()));
    runtime.registerFilterHost(registration("L2", "p", makeHost()));
    expect(
      runtime.dispatchFilter({ kind: "filterReset", id: "L1" }, alwaysExists),
    ).toEqual({ ok: true });
    // Every source of the layer is gone; another layer keeps its host.
    expect(runtime.getFilterSlot("L1", "p")).toBeNull();
    expect(runtime.getFilterSlot("L1", "q")).toBeNull();
    expect(runtime.getFilterSlot("L2", "p")).not.toBeNull();
    // Released disposers are idempotent and cannot remove a replacement.
    releaseP();
    releaseP();
    const releaseAgain = runtime.registerFilterHost(
      registration("L1", "p", makeHost()),
    );
    releaseP();
    expect(runtime.getFilterSlot("L1", "p")).not.toBeNull();
    releaseQ();
    releaseAgain();
    expect(runtime.getFilterSlot("L1", "p")).toBeNull();
  });

  it("clears a declaration with undefined and returns null when only a tombstone remains", () => {
    const runtime = runtimeOf(makeMap() as never);
    const release = runtime.registerFilterHost(registration("L1", "p", makeHost()));
    runtime.setDeclaration("L1", "p", RANGE);
    expect(runtime.getFilterSlot("L1", "p")?.declared).toBe(RANGE);
    runtime.setDeclaration("L1", "p", undefined);
    // The registered host still answers the slot; only the declaration is gone.
    const cleared = runtime.getFilterSlot("L1", "p");
    expect(cleared).not.toBeNull();
    expect(cleared?.declared).toBeUndefined();
    expect(cleared?.owned).toBe(false);
    expect(cleared?.value).toBeUndefined();
    release();
    expect(runtime.getFilterSlot("L1", "p")).toBeNull();
    // Declaration-only slot: set -> visible, undefined -> null, invalid -> ignored.
    const bare = runtimeOf(makeMap() as never);
    bare.setDeclaration("L1", "p", RANGE);
    expect(bare.getFilterSlot("L1", "p")?.declared).toBe(RANGE);
    bare.setDeclaration("L1", "p", undefined);
    expect(bare.getFilterSlot("L1", "p")).toBeNull();
    bare.setDeclaration("", "p", RANGE);
    bare.setDeclaration("L1", "", RANGE);
    bare.setDeclaration("L1", "p", { bad: true } as never);
    expect(bare.getFilterSlot("L1", "p")).toBeNull();
  });
});

describe("filterRuntime — dispatch filter commands", () => {
  it("commits a filter through normalize/invalidate/apply and reports changed", () => {
    const map = makeMap();
    const runtime = runtimeOf(map as never);
    const host = makeHost({
      normalize: vi.fn((filter: LayerFilter) =>
        filter === RANGE ? USER_RANGE : filter,
      ),
    });
    runtime.registerFilterHost(registration("L1", "p", host));
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: RANGE },
        alwaysExists,
      ),
    ).toEqual({ ok: true, changed: true });
    expect(host.normalize).toHaveBeenCalledWith(RANGE);
    expect(host.invalidate).toHaveBeenCalledTimes(1);
    expect(host.apply).toHaveBeenCalledWith(USER_RANGE);
    expect(runtime.getFilter("L1", "p")).toBe(USER_RANGE);
    expect(runtime.getFilterSlot("L1", "p")?.owned).toBe(true);
    expect(runtime.getFilterSlot("L1", "p")?.declared).toBeUndefined();
    // Same value again is a no-op.
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: RANGE },
        alwaysExists,
      ),
    ).toEqual({ ok: true, changed: false });
    expect(host.apply).toHaveBeenCalledTimes(1);
  });

  it("accepts a declaration-only slot write without a host and rejects unknown sources", () => {
    const runtime = runtimeOf(makeMap() as never);
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: RANGE },
        alwaysExists,
      ),
    ).toEqual({ ok: false, reason: "filter.unknownSource" });
    runtime.setDeclaration("L1", "p", RANGE);
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: ENUM },
        alwaysExists,
      ),
    ).toEqual({ ok: true, changed: true });
    expect(runtime.getFilterSlot("L1", "p")?.owned).toBe(true);
    expect(runtime.getFilter("L1", "p")).toBe(ENUM);
    // Clearing back to the declaration value is a no-op only when nothing is owned.
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: ENUM },
        alwaysExists,
      ),
    ).toEqual({ ok: true, changed: false });
  });

  it("accepts the legal undefined value as a clear on a declared slot", () => {
    const runtime = runtimeOf(makeMap() as never);
    runtime.registerFilterHost(registration("L1", "p", makeHost()));
    runtime.setDeclaration("L1", "p", RANGE);
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: undefined },
        alwaysExists,
      ),
    ).toEqual({ ok: true, changed: true });
    expect(runtime.getFilter("L1", "p")).toBeUndefined();
    expect(runtime.getFilterSlot("L1", "p")?.owned).toBe(true);
  });

  it("keeps a registered host writable after its layer is no longer in the registry", () => {
    const runtime = runtimeOf(makeMap() as never);
    const host = makeHost();
    runtime.registerFilterHost(registration("L1", "p", host));
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: RANGE },
        neverExists,
      ),
    ).toEqual({ ok: true, changed: true });
    expect(runtime.getFilter("L1", "p")).toBe(RANGE);
    expect(host.apply).toHaveBeenCalledWith(RANGE);
  });

  it("resets a known source after its layer has left the registry", () => {
    const runtime = runtimeOf(makeMap() as never);
    const host = makeHost();
    runtime.registerFilterHost(registration("L1", "p", host));
    runtime.dispatchFilter(
      { kind: "filter", id: "L1", source: "p", value: RANGE },
      alwaysExists,
    );
    expect(
      runtime.dispatchFilter(
        { kind: "filterReset", id: "L1", source: "p" },
        neverExists,
      ),
    ).toEqual({ ok: true });
    expect(runtime.getFilter("L1", "p")).toBeUndefined();
    expect(runtime.getFilterSlot("L1", "p")?.owned).toBe(false);
    expect(host.apply).toHaveBeenLastCalledWith(undefined);
  });

  it("revalidates a host without its own callback as an unchanged no-op", () => {
    const runtime = runtimeOf(makeMap() as never);
    runtime.registerFilterHost(registration("L1", "p", makeHost()));
    runtime.setDeclaration("L1", "p", RANGE);
    expect(
      runtime.dispatchFilter(
        { kind: "filterRevalidate", id: "L1", source: "p" },
        alwaysExists,
      ),
    ).toEqual({ ok: true, changed: false });
  });

  it("clears declaration-only layers on whole-layer reset without calling host callbacks", () => {
    const declaredOnly = runtimeOf(makeMap("declared-only") as never);
    declaredOnly.setDeclaration("D1", "p", RANGE);
    expect(declaredOnly.getFilterSlot("D1", "p")).not.toBeNull();
    expect(
      declaredOnly.dispatchFilter({ kind: "filterReset", id: "D1" }, alwaysExists),
    ).toEqual({ ok: true });
    expect(declaredOnly.getFilterSlot("D1", "p")).toBeNull();
    expect(declaredOnly.getFilter("D1", "p")).toBeUndefined();

    const runtime = runtimeOf(makeMap("whole-reset") as never);
    const apply = vi.fn();
    const invalidate = vi.fn();
    runtime.registerFilterHost(
      registration("L1", "p", makeHost({ apply, invalidate })),
    );
    runtime.setDeclaration("L1", "p", RANGE);
    runtime.dispatchFilter(
      { kind: "filter", id: "L1", source: "p", value: USER_RANGE },
      alwaysExists,
    );
    apply.mockClear();
    invalidate.mockClear();
    expect(
      runtime.dispatchFilter({ kind: "filterReset", id: "L1" }, alwaysExists),
    ).toEqual({ ok: true });
    expect(runtime.getFilter("L1", "p")).toBeUndefined();
    // The whole-layer reset also releases the host registration: no stale host
    // answers a probe for the deleted layer, and a late write is rejected.
    expect(runtime.getFilterSlot("L1", "p")).toBeNull();
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: USER_RANGE },
        alwaysExists,
      ),
    ).toEqual({ ok: false, reason: "filter.unknownSource" });
    // A re-add registers a fresh host and does not resurrect the old value.
    runtime.registerFilterHost(registration("L1", "p", makeHost()));
    expect(runtime.getFilterSlot("L1", "p")?.owned).toBe(false);
    expect(runtime.getFilterSlot("L1", "p")?.value).toBeUndefined();
    // Whole-layer reset is repaint-free: the caller owns carrier teardown.
    expect(apply).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("drops stale owned and declaration-only state without a live host but rejects unknown slots", () => {
    const runtime = runtimeOf(makeMap("hostless-drop") as never);
    runtime.setDeclaration("L1", "p", RANGE);
    expect(runtime.getFilterSlot("L1", "p")?.owned).toBe(false);
    expect(
      runtime.dispatchFilter(
        { kind: "filterDrop", id: "L1", source: "p" },
        alwaysExists,
      ),
    ).toEqual({ ok: true });
    expect(runtime.getFilter("L1", "p")).toBeUndefined();
    expect(runtime.getFilterSlot("L1", "p")).toBeNull();

    runtime.restore("L1", "q", USER_RANGE);
    expect(runtime.getFilter("L1", "q")).toEqual(USER_RANGE);
    expect(runtime.getFilterSlot("L1", "q")?.owned).toBe(true);
    expect(
      runtime.dispatchFilter(
        { kind: "filterDrop", id: "L1", source: "q" },
        alwaysExists,
      ),
    ).toEqual({ ok: true });
    expect(runtime.getFilter("L1", "q")).toBeUndefined();
    expect(runtime.getFilterSlot("L1", "q")).toBeNull();

    expect(
      runtime.dispatchFilter(
        { kind: "filterDrop", id: "L1", source: "ghost" },
        alwaysExists,
      ),
    ).toEqual({ ok: false, reason: "filter.notHostOwner" });
    expect(
      runtime.dispatchFilter(
        { kind: "filterDrop", id: "gone", source: "ghost" },
        neverExists,
      ),
    ).toEqual({ ok: false, reason: "filter.unknownLayer" });
  });

  it("rejects unknown layers and invalid values with the unified filter reasons", () => {
    const runtime = runtimeOf(makeMap() as never);
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: RANGE },
        neverExists,
      ),
    ).toEqual({ ok: false, reason: "filter.unknownLayer" });
    runtime.registerFilterHost(registration("L1", "p", makeHost()));
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "", value: RANGE },
        alwaysExists,
      ),
    ).toEqual({ ok: false, reason: "filter.unknownSource" });
    for (const bad of [
      null,
      "x",
      { kind: "atom", field: "score", op: "between", range: [1] },
      { kind: "atom", field: "score", op: "between", range: [1, Number.NaN] },
      { kind: "atom", field: "score", op: "eq", value: "x" },
      { kind: "atom", field: "score", op: "in", values: ["x"] },
      { kind: "atom", field: "score", op: "bogus" },
      { kind: "atom", field: "", op: "eq", value: 1 },
      { kind: "enum", field: "kind", values: [1] },
      { kind: "enum", field: "", values: ["a"] },
      { kind: "and", children: [{}] },
      { kind: "bad" },
    ]) {
      expect(
        runtime.dispatchFilter(
          { kind: "filter", id: "L1", source: "p", value: bad as never },
          alwaysExists,
        ),
        JSON.stringify(bad),
      ).toEqual({ ok: false, reason: "filter.invalidValue" });
    }
    // Valid compound shapes pass validation and reach the host.
    expect(
      runtime.dispatchFilter(
        {
          kind: "filter",
          id: "L1",
          source: "p",
          value: {
            kind: "or",
            children: [
              { kind: "atom", field: "score", op: "eq", value: 1 },
              { kind: "atom", field: "score", op: "ne", value: 2 },
              { kind: "atom", field: "score", op: "in", values: [1, 2] },
              { kind: "and", children: [{ kind: "enum", field: "k", values: [] }] },
            ],
          },
        },
        alwaysExists,
      ),
    ).toEqual({ ok: true, changed: true });
  });

  it("reset clears one source's intent (declaration re-seeds) and the whole layer without source", () => {
    const host = makeHost();
    const runtime = runtimeOf(makeMap() as never);
    runtime.registerFilterHost(registration("L1", "p", host));
    runtime.registerFilterHost(registration("L1", "q", makeHost()));
    runtime.setDeclaration("L1", "p", RANGE);
    runtime.dispatchFilter(
      { kind: "filter", id: "L1", source: "p", value: USER_RANGE },
      alwaysExists,
    );
    runtime.dispatchFilter(
      { kind: "filter", id: "L1", source: "q", value: ENUM },
      alwaysExists,
    );
    expect(
      runtime.dispatchFilter(
        { kind: "filterReset", id: "L1", source: "p" },
        alwaysExists,
      ),
    ).toEqual({ ok: true });
    expect(host.apply).toHaveBeenLastCalledWith(RANGE);
    expect(runtime.getFilterSlot("L1", "p")?.owned).toBe(false);
    expect(runtime.getFilter("L1", "p")).toBe(RANGE);
    expect(runtime.getFilterSlot("L1", "q")?.owned).toBe(true);
    expect(
      runtime.dispatchFilter(
        { kind: "filterReset", id: "L1", source: "ghost" },
        alwaysExists,
      ),
    ).toEqual({ ok: false, reason: "filter.unknownSource" });
    expect(
      runtime.dispatchFilter(
        { kind: "filterReset", id: "L1", source: "" },
        alwaysExists,
      ),
    ).toEqual({
      ok: false,
      reason: "filter.unknownSource",
    });
    expect(
      runtime.dispatchFilter({ kind: "filterReset", id: "ghost" }, neverExists),
    ).toEqual({
      ok: false,
      reason: "filter.unknownLayer",
    });
    expect(
      runtime.dispatchFilter(
        { kind: "filterReset", id: "ghost", source: "p" },
        neverExists,
      ),
    ).toEqual({ ok: false, reason: "filter.unknownLayer" });
    expect(
      runtime.dispatchFilter({ kind: "filterReset", id: "L1" }, alwaysExists),
    ).toEqual({
      ok: true,
    });
    // The whole-layer reset released every host, so the slots are gone rather
    // than surviving with an empty value; a re-register starts from zero.
    expect(runtime.getFilterSlot("L1", "p")).toBeNull();
    expect(runtime.getFilterModel("L1", "q")).toBeNull();
    expect(runtime.getFilter("L1", "q")).toBeUndefined();
    runtime.registerFilterHost(registration("L1", "p", makeHost()));
    expect(runtime.getFilterSlot("L1", "p")?.owned).toBe(false);
    expect(runtime.getFilterSlot("L1", "p")?.value).toBeUndefined();
    expect(runtime.getFilterSlot("L1", "p")?.declared).toBeUndefined();
  });

  it("drop requires a live host, clears value + declaration + host and may run after the layer left", () => {
    const runtime = runtimeOf(makeMap() as never);
    runtime.registerFilterHost(registration("L1", "p", makeHost()));
    runtime.setDeclaration("L1", "p", RANGE);
    runtime.dispatchFilter(
      { kind: "filter", id: "L1", source: "p", value: USER_RANGE },
      alwaysExists,
    );
    expect(
      runtime.dispatchFilter(
        { kind: "filterDrop", id: "L1", source: "p" },
        alwaysExists,
      ),
    ).toEqual({ ok: true });
    expect(runtime.getFilterSlot("L1", "p")).toBeNull();
    expect(runtime.getFilter("L1", "p")).toBeUndefined();
    expect(runtime.getFilterModel("L1", "p")).toBeNull();
    expect(
      runtime.dispatchFilter(
        { kind: "filterDrop", id: "L1", source: "p" },
        alwaysExists,
      ),
    ).toEqual({ ok: false, reason: "filter.notHostOwner" });
    expect(
      runtime.dispatchFilter(
        { kind: "filterDrop", id: "ghost", source: "p" },
        neverExists,
      ),
    ).toEqual({ ok: false, reason: "filter.unknownLayer" });
    expect(
      runtime.dispatchFilter(
        { kind: "filterDrop", id: "L1", source: "" },
        alwaysExists,
      ),
    ).toEqual({ ok: false, reason: "filter.unknownSource" });
    // A host on a layer that has left the registry can still drop its source.
    runtime.registerFilterHost(registration("gone", "p", makeHost()));
    expect(
      runtime.dispatchFilter(
        { kind: "filterDrop", id: "gone", source: "p" },
        neverExists,
      ),
    ).toEqual({ ok: true });
  });

  it("revalidate runs the host transform, reports changed and enforces host ownership", () => {
    const host = makeHost({
      revalidate: vi.fn((current: LayerFilter) =>
        current === RANGE ? USER_RANGE : current,
      ),
    });
    const runtime = runtimeOf(makeMap() as never);
    expect(
      runtime.dispatchFilter(
        { kind: "filterRevalidate", id: "L1", source: "p" },
        alwaysExists,
      ),
    ).toEqual({ ok: false, reason: "filter.notHostOwner" });
    expect(
      runtime.dispatchFilter(
        { kind: "filterRevalidate", id: "ghost", source: "p" },
        neverExists,
      ),
    ).toEqual({ ok: false, reason: "filter.unknownLayer" });
    expect(
      runtime.dispatchFilter(
        { kind: "filterRevalidate", id: "L1", source: "" },
        alwaysExists,
      ),
    ).toEqual({ ok: false, reason: "filter.unknownSource" });
    runtime.registerFilterHost(registration("L1", "p", host));
    runtime.setDeclaration("L1", "p", RANGE);
    expect(
      runtime.dispatchFilter(
        { kind: "filterRevalidate", id: "L1", source: "p" },
        alwaysExists,
      ),
    ).toEqual({ ok: true, changed: true });
    expect(host.revalidate).toHaveBeenCalledWith(RANGE);
    expect(runtime.getFilter("L1", "p")).toBe(USER_RANGE);
    // A declaration-only slot gets its declaration updated in memory.
    expect(
      runtime.dispatchFilter(
        { kind: "filterRevalidate", id: "L1", source: "p" },
        alwaysExists,
      ),
    ).toEqual({ ok: true, changed: false });
    // A host without a revalidate hook is a no-op success.
    runtime.registerFilterHost(
      registration("L1", "q", makeHost({ revalidate: undefined })),
    );
    expect(
      runtime.dispatchFilter(
        { kind: "filterRevalidate", id: "L1", source: "q" },
        alwaysExists,
      ),
    ).toEqual({ ok: true, changed: false });
    // The default branch rejects unknown commands defensively.
    expect(runtime.dispatchFilter({ kind: "bogus" } as never, alwaysExists)).toEqual({
      ok: false,
      reason: "dispatch.unsupportedCommand",
    });
  });
});

describe("filterRuntime — host error isolation", () => {
  it("isolates normalize/apply throws: hostError result, onError hook, value rule", () => {
    const map = makeMap();
    const onError = vi.fn();
    map.foliplus.onError = onError;
    const runtime = runtimeOf(map as never);
    runtime.registerFilterHost(
      registration(
        "L1",
        "p",
        makeHost({
          normalize: () => {
            throw new Error("normalize boom");
          },
        }),
      ),
    );
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: RANGE },
        alwaysExists,
      ),
    ).toEqual({ ok: false, reason: "filter.hostError" });
    expect(onError).toHaveBeenCalledWith("filter.hostError", expect.any(Error));
    expect(runtime.getFilter("L1", "p")).toBeUndefined();

    runtime.registerFilterHost(
      registration(
        "L1",
        "q",
        makeHost({
          apply: () => {
            throw new Error("apply boom");
          },
        }),
      ),
    );
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "q", value: RANGE },
        alwaysExists,
      ),
    ).toEqual({ ok: false, reason: "filter.hostError" });
    // The stored value is kept even though apply threw after the commit.
    expect(runtime.getFilter("L1", "q")).toBe(RANGE);

    expect(onError).toHaveBeenCalledTimes(2);
  });

  it("isolates reads and reset/revalidate callbacks; a broken onError hook is harmless", () => {
    const map = makeMap();
    map.foliplus.onError = () => {
      throw new Error("hook boom");
    };
    const runtime = runtimeOf(map as never);
    runtime.registerFilterHost(
      registration(
        "L1",
        "p",
        makeHost({
          dimensions: () => {
            throw new Error("dims boom");
          },
        }),
      ),
    );
    expect(runtime.getFilterModel("L1", "p")).toBeNull();
    runtime.registerFilterHost(
      registration(
        "L1",
        "q",
        makeHost({
          normalize: filter => filter,
          apply: () => {},
          invalidate: () => {
            throw new Error("invalidate boom");
          },
        }),
      ),
    );
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "q", value: RANGE },
        alwaysExists,
      ),
    ).toEqual({ ok: false, reason: "filter.hostError" });
    runtime.registerFilterHost(
      registration(
        "L1",
        "r",
        makeHost({
          revalidate: () => {
            throw new Error("revalidate boom");
          },
        }),
      ),
    );
    runtime.setDeclaration("L1", "r", RANGE);
    expect(
      runtime.dispatchFilter(
        { kind: "filterRevalidate", id: "L1", source: "r" },
        alwaysExists,
      ),
    ).toEqual({ ok: false, reason: "filter.hostError" });
    // Reset's apply/publish throws are isolated too.
    runtime.registerFilterHost(
      registration(
        "L1",
        "s",
        makeHost({
          apply: () => {
            throw new Error("reset apply boom");
          },
        }),
      ),
    );
    runtime.setDeclaration("L1", "s", RANGE);
    runtime.dispatchFilter(
      { kind: "filter", id: "L1", source: "s", value: USER_RANGE },
      alwaysExists,
    );
    expect(
      runtime.dispatchFilter(
        { kind: "filterReset", id: "L1", source: "s" },
        alwaysExists,
      ),
    ).toEqual({ ok: false, reason: "filter.hostError" });
  });

  it("isolates counts/fields throws and a reset of a missing host is safe", () => {
    const runtime = runtimeOf(makeMap() as never);
    runtime.registerFilterHost(
      registration(
        "L1",
        "p",
        makeHost({
          counts: () => {
            throw new Error("counts boom");
          },
        }),
      ),
    );
    expect(runtime.getFilterModel("L1", "p")).toBeNull();
    runtime.registerFilterHost(
      registration(
        "L1",
        "q",
        makeHost({
          fields: () => {
            throw new Error("fields boom");
          },
        }),
      ),
    );
    expect(runtime.getFilterModel("L1", "q")).toBeNull();
    // Whole-layer reset with no records and no host callbacks is a safe success.
    expect(
      runtime.dispatchFilter({ kind: "filterReset", id: "L1" }, alwaysExists),
    ).toEqual({
      ok: true,
    });
  });
});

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
    expect(runtime.getFilterSlot("L1", "p")?.owned).toBe(true);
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
    const api = ensureLayerAPI(map as never);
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
    const api = ensureLayerAPI(map as never);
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
    const api = ensureLayerAPI(map as never);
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
    const api = ensureLayerAPI(map as never);
    api.registerFilterHost(registration("L1", "generic", makeHost()));
    bindFilterPersistence(map as never, controllerAdapter);
    expect(api.getFilterValue("L1", "generic")).toEqual(RANGE);
    expect(persisted).toBe(old);
  });
});
