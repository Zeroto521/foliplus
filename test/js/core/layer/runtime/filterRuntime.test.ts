// Unit tests for core/layer/runtime/filterRuntime — the public LayerApi filter
// slot implementation over the internal per-map store.
import { asDouble, asInvalidInput } from "#test/core/fixture.js";
import { describe, expect, it, vi } from "vitest";
import {
  BUILTIN_FILTER_HOST,
  FILTER_HOST_CONTRACT_VERSION,
  type FilterDimension,
  type FilterHostRegistration,
  type FilterRecord,
  type FilterSourceHost,
  LAYER_REASON,
  type LayerFilter,
  type LayerFilterCommandUnion,
  type LayerFilterModel,
  type LayerFilterSlot,
} from "#core/layer/index.js";
import { bindFilterPersistence } from "#core/layer/runtime/filterRuntime.js";

/** The runtime handle the owner module hands back. Its type is not exported: a
 *  test-only import would make it a dead export. */
type FilterRuntime = ReturnType<typeof bindFilterPersistence>;

/** The shared depth cap (MAX_FILTER_DEPTH in filterParse), restated because a
 *  test-only import would make the constant a dead production export. */
const DEPTH_CAP = 64;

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
  bindFilterPersistence(map, memoryAdapter());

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
  fields: () => [{ value: "score", label: "score", isNumeric: true }],
  ...overrides,
});

const registration = (
  layerId: string,
  source: string,
  host: FilterSourceHost,
  contractVersion = 1,
  /** First-party ownership of a reserved slot, as the built-in controls pass
   *  it. Default true keeps the mechanics tests focused; the reserved-name
   *  test opts out to model a third-party caller. */
  builtin = true,
) => ({
  layerId,
  source,
  host,
  contractVersion: contractVersion as 1,
  ...(builtin ? { [BUILTIN_FILTER_HOST]: true as const } : {}),
});

const alwaysExists = () => true;
const neverExists = () => false;

describe("filterRuntime — host lifecycle", () => {
  it("invalidateContent drops the host memo and replays its committed filter", () => {
    const runtime = runtimeOf(makeMap());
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
    const runtime = runtimeOf(makeMap());
    const host = makeHost();
    const release = runtime.registerFilterHost(registration("L1", "generic", host));
    runtime.setFilterDeclaration("L1", "generic", RANGE);

    const slot = runtime.getFilterSlot("L1", "generic") as LayerFilterSlot;
    expect(Object.isFrozen(slot)).toBe(true);
    expect(Object.isFrozen(slot.declared)).toBe(true);
    expect(slot.declared).toBe(RANGE);
    expect(Object.isFrozen(RANGE.kind === "atom" ? RANGE.range : undefined)).toBe(true);
    expect(slot.layerId).toBe("L1");
    expect(slot.source).toBe("generic");
    expect(slot.declared).toBe(RANGE);
    expect(slot.intentOwned).toBe(false);
    expect(slot.value).toBe(RANGE);
    // The read returns the stored AST reference — no copy.
    expect(runtime.getFilter("L1", "generic")).toBe(RANGE);

    const model = runtime.getFilterModel("L1", "generic") as LayerFilterModel;
    expect(model).toEqual({
      dimensions: [{ kind: "range", field: "score", range: [0, 10], step: 1 }],
      filter: RANGE,
      kept: 3,
      total: 10,
      fields: [{ value: "score", label: "score", isNumeric: true }],
    });
    expect(Object.isFrozen(model)).toBe(true);
    expect("onField" in model).toBe(false);

    release();
    release(); // idempotent
    expect(runtime.getFilterSlot("L1", "generic")).not.toBeNull(); // declaration still exists
    expect(runtime.getFilterModel("L1", "generic")).toBeNull();
  });

  it("returns null for an unknown slot and undefined for an unknown filter", () => {
    const runtime = runtimeOf(makeMap());
    expect(runtime.getFilterSlot("ghost", "generic")).toBeNull();
    expect(runtime.getFilter("ghost", "generic")).toBeUndefined();
    expect(runtime.getFilterModel("ghost", "generic")).toBeNull();
    expect(runtime.getFilterSlot("", "generic")).toBeNull();
    expect(runtime.getFilter("ghost", "")).toBeUndefined();
    expect(runtime.getFilterModel("ghost", "")).toBeNull();
  });

  it("deep-freezes the normalized AST once and returns the stored frozen identity", () => {
    const runtime = runtimeOf(makeMap());
    const mutable = {
      kind: "or",
      children: [
        { kind: "atom", field: "score", op: "between", range: [1, 5] },
        { kind: "enum", field: "kind", values: ["a"] },
      ],
    };
    runtime.registerFilterHost(
      registration(
        "L1",
        "p",
        makeHost({ normalize: () => asDouble<LayerFilter>(mutable) }),
      ),
    );
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: RANGE },
        alwaysExists,
      ),
    ).toEqual({ ok: true, isChanged: true });
    const stored = runtime.getFilter("L1", "p")!;
    expect(stored).toBe(mutable);
    expect(Object.isFrozen(stored)).toBe(true);
    expect(stored?.kind).toBe("or");
    if (stored?.kind !== "or") throw new Error("expected an or-expr");
    expect(Object.isFrozen(stored.children)).toBe(true);
    expect(Object.isFrozen(stored.children[0])).toBe(true);
    const first = stored.children[0]!;
    expect(first.kind === "atom" && Object.isFrozen(first.range)).toBe(true);
    const second = stored.children[1]!;
    expect(second.kind === "enum" && Object.isFrozen(second.values)).toBe(true);
    expect(runtime.getFilter("L1", "p")).toBe(stored);
    expect(() => (stored.children as unknown[]).push({})).toThrow(TypeError);
  });

  it("deep-freezes declarations and detaches host model data into frozen copies", () => {
    const runtime = runtimeOf(makeMap());
    const dimensions = [
      {
        kind: "enum",
        field: "kind",
        options: [{ value: "a", label: "A" }],
      },
    ];
    const fields = [{ value: "score", label: "score", isNumeric: true }];
    runtime.registerFilterHost(
      registration(
        "L1",
        "p",
        makeHost({
          dimensions: () => asDouble<FilterDimension[]>(dimensions),
          fields: () => fields,
        }),
      ),
    );
    const declared: LayerFilter = {
      kind: "enum",
      field: "kind",
      values: ["a"],
    };
    runtime.setFilterDeclaration("L1", "p", declared);
    expect(Object.isFrozen(declared)).toBe(true);
    expect(declared?.kind === "enum" && Object.isFrozen(declared.values)).toBe(true);
    const model = runtime.getFilterModel("L1", "p")!;
    expect(Object.isFrozen(model)).toBe(true);
    expect(Object.isFrozen(model.dimensions)).toBe(true);
    expect(Object.isFrozen(model.dimensions[0])).toBe(true);
    const dim0 = model.dimensions[0]!;
    expect(dim0.kind === "enum" && Object.isFrozen(dim0.options)).toBe(true);
    expect(dim0.kind === "enum" && Object.isFrozen(dim0.options[0])).toBe(true);
    expect(Object.isFrozen(model.fields!)).toBe(true);
    expect(Object.isFrozen(model.fields![0])).toBe(true);
    expect(Object.isFrozen(model.filter)).toBe(true);
    // The host keeps its own mutable arrays; the public model is a detached copy.
    expect(model.dimensions).not.toBe(dimensions);
    expect(model.dimensions[0]).not.toBe(dimensions[0]);
    expect(model.fields!).not.toBe(fields);
    expect(Object.isFrozen(dimensions)).toBe(false);
    expect(Object.isFrozen(dimensions[0].options)).toBe(false);
    expect(Object.isFrozen(fields[0])).toBe(false);
    expect(() => (model.dimensions as unknown[]).push({})).toThrow(TypeError);
    expect(() => {
      if (dim0.kind !== "enum") throw new Error("expected enum dimension");
      (dim0.options as unknown[]).push({});
    }).toThrow(TypeError);
    expect(() => {
      model.fields![0]!.label = "mutated";
    }).toThrow(TypeError);
    expect(fields[0].label).toBe("score");
    // The slot exposes the same frozen AST identity, not a mutable copy.
    const slot = runtime.getFilterSlot("L1", "p");
    expect(slot?.value).toBe(declared);
    expect(Object.isFrozen(slot?.value)).toBe(true);
  });

  it("deep-freezes nested nodes even when the normalized root was already shallow-frozen", () => {
    const runtime = runtimeOf(makeMap("shallow-frozen"));
    const children = [{ kind: "atom", field: "score", op: "eq", value: 2 }];
    const shallow = Object.freeze({ kind: "or", children });
    runtime.registerFilterHost(
      registration(
        "L1",
        "p",
        makeHost({ normalize: () => asDouble<LayerFilter>(shallow) }),
      ),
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
    const runtime = runtimeOf(map);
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
      const dispose = runtime.registerFilterHost(
        asInvalidInput<FilterHostRegistration>(bad),
      );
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

  it("refuses the reserved source names unless the built-in owner marks them", () => {
    const onError = vi.fn();
    const map = makeMap();
    map.foliplus.onError = onError;
    const runtime = runtimeOf(map);
    for (const source of ["generic", "measure"]) {
      const release = runtime.registerFilterHost(
        registration("L1", source, makeHost(), 1, false),
      );
      release();
    }
    // No third-party host took a reserved slot...
    expect(runtime.getFilterSlot("L1", "generic")).toBeNull();
    expect(runtime.getFilterSlot("L1", "measure")).toBeNull();
    expect(onError.mock.calls.map(([reason]) => reason)).toEqual([
      LAYER_REASON.filter.UNKNOWN_SOURCE,
      LAYER_REASON.filter.UNKNOWN_SOURCE,
    ]);
    // ...a dynamic source needs no mark...
    const dynamic = runtime.registerFilterHost(
      registration("L1", "points", makeHost(), 1, false),
    );
    expect(runtime.getFilterSlot("L1", "points")).not.toBeNull();
    dynamic();
    // ...and the built-in owner still registers its own slot.
    const builtin = runtime.registerFilterHost(
      registration("L1", "generic", makeHost()),
    );
    expect(runtime.getFilterSlot("L1", "generic")).not.toBeNull();
    builtin();
  });

  it("refuses a second host and keeps the first until it is released", () => {
    const onError = vi.fn();
    const map = makeMap();
    map.foliplus.onError = onError;
    const runtime = runtimeOf(map);
    const first = makeHost();
    const second = makeHost();
    const releaseFirst = runtime.registerFilterHost(registration("L1", "p", first));
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: RANGE },
        alwaysExists,
      ),
    ).toEqual({ ok: true, isChanged: true });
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
    const runtime = runtimeOf(makeMap());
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
    const runtime = runtimeOf(makeMap());
    const release = runtime.registerFilterHost(registration("L1", "p", makeHost()));
    runtime.setFilterDeclaration("L1", "p", RANGE);
    expect(runtime.getFilterSlot("L1", "p")?.declared).toBe(RANGE);
    runtime.setFilterDeclaration("L1", "p", undefined);
    // The registered host still answers the slot; only the declaration is gone.
    const cleared = runtime.getFilterSlot("L1", "p");
    expect(cleared).not.toBeNull();
    expect(cleared?.declared).toBeUndefined();
    expect(cleared?.intentOwned).toBe(false);
    expect(cleared?.value).toBeUndefined();
    release();
    expect(runtime.getFilterSlot("L1", "p")).toBeNull();
    // Declaration-only slot: set -> visible, undefined -> null, invalid -> ignored.
    const bare = runtimeOf(makeMap());
    bare.setFilterDeclaration("L1", "p", RANGE);
    expect(bare.getFilterSlot("L1", "p")?.declared).toBe(RANGE);
    bare.setFilterDeclaration("L1", "p", undefined);
    expect(bare.getFilterSlot("L1", "p")).toBeNull();
    bare.setFilterDeclaration("", "p", RANGE);
    bare.setFilterDeclaration("L1", "", RANGE);
    bare.setFilterDeclaration("L1", "p", asInvalidInput<LayerFilter>({ bad: true }));
    expect(bare.getFilterSlot("L1", "p")).toBeNull();
  });
});

describe("filterRuntime — dispatch filter commands", () => {
  it("commits a filter through normalize/invalidate/apply and reports changed", () => {
    const map = makeMap();
    const runtime = runtimeOf(map);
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
    ).toEqual({ ok: true, isChanged: true });
    expect(host.normalize).toHaveBeenCalledWith(RANGE);
    expect(host.invalidate).toHaveBeenCalledTimes(1);
    expect(host.apply).toHaveBeenCalledWith(USER_RANGE);
    expect(runtime.getFilter("L1", "p")).toBe(USER_RANGE);
    expect(runtime.getFilterSlot("L1", "p")?.intentOwned).toBe(true);
    expect(runtime.getFilterSlot("L1", "p")?.declared).toBeUndefined();
    // Same value again is a no-op.
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: RANGE },
        alwaysExists,
      ),
    ).toEqual({ ok: true, isChanged: false });
    expect(host.apply).toHaveBeenCalledTimes(1);
  });

  it("accepts a declaration-only slot write without a host and rejects unknown sources", () => {
    const runtime = runtimeOf(makeMap());
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: RANGE },
        alwaysExists,
      ),
    ).toEqual({ ok: false, reason: "filter.unknownSource" });
    runtime.setFilterDeclaration("L1", "p", RANGE);
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: ENUM },
        alwaysExists,
      ),
    ).toEqual({ ok: true, isChanged: true });
    expect(runtime.getFilterSlot("L1", "p")?.intentOwned).toBe(true);
    expect(runtime.getFilter("L1", "p")).toBe(ENUM);
    // Clearing back to the declaration value is a no-op only when nothing is owned.
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: ENUM },
        alwaysExists,
      ),
    ).toEqual({ ok: true, isChanged: false });
  });

  it("accepts the legal undefined value as a clear on a declared slot", () => {
    const runtime = runtimeOf(makeMap());
    runtime.registerFilterHost(registration("L1", "p", makeHost()));
    runtime.setFilterDeclaration("L1", "p", RANGE);
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: undefined },
        alwaysExists,
      ),
    ).toEqual({ ok: true, isChanged: true });
    expect(runtime.getFilter("L1", "p")).toBeUndefined();
    expect(runtime.getFilterSlot("L1", "p")?.intentOwned).toBe(true);
  });

  it("keeps a registered host writable after its layer is no longer in the registry", () => {
    const runtime = runtimeOf(makeMap());
    const host = makeHost();
    runtime.registerFilterHost(registration("L1", "p", host));
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: RANGE },
        neverExists,
      ),
    ).toEqual({ ok: true, isChanged: true });
    expect(runtime.getFilter("L1", "p")).toBe(RANGE);
    expect(host.apply).toHaveBeenCalledWith(RANGE);
  });

  it("resets a known source after its layer has left the registry", () => {
    const runtime = runtimeOf(makeMap());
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
    expect(runtime.getFilterSlot("L1", "p")?.intentOwned).toBe(false);
    expect(host.apply).toHaveBeenLastCalledWith(undefined);
  });

  it("revalidates a host without its own callback as an unchanged no-op", () => {
    const runtime = runtimeOf(makeMap());
    runtime.registerFilterHost(registration("L1", "p", makeHost()));
    runtime.setFilterDeclaration("L1", "p", RANGE);
    expect(
      runtime.dispatchFilter(
        { kind: "filterRevalidate", id: "L1", source: "p" },
        alwaysExists,
      ),
    ).toEqual({ ok: true, isChanged: false });
  });

  it("clears declaration-only layers on whole-layer reset without calling host callbacks", () => {
    const declaredOnly = runtimeOf(makeMap("declared-only"));
    declaredOnly.setFilterDeclaration("D1", "p", RANGE);
    expect(declaredOnly.getFilterSlot("D1", "p")).not.toBeNull();
    expect(
      declaredOnly.dispatchFilter({ kind: "filterReset", id: "D1" }, alwaysExists),
    ).toEqual({ ok: true });
    expect(declaredOnly.getFilterSlot("D1", "p")).toBeNull();
    expect(declaredOnly.getFilter("D1", "p")).toBeUndefined();

    const runtime = runtimeOf(makeMap("whole-reset"));
    const apply = vi.fn();
    const invalidate = vi.fn();
    runtime.registerFilterHost(
      registration("L1", "p", makeHost({ apply, invalidate })),
    );
    runtime.setFilterDeclaration("L1", "p", RANGE);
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
    expect(runtime.getFilterSlot("L1", "p")?.intentOwned).toBe(false);
    expect(runtime.getFilterSlot("L1", "p")?.value).toBeUndefined();
    // Whole-layer reset is repaint-free: the caller owns carrier teardown.
    expect(apply).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("drops stale owned and declaration-only state without a live host but rejects unknown slots", () => {
    const runtime = runtimeOf(makeMap("hostless-drop"));
    runtime.setFilterDeclaration("L1", "p", RANGE);
    expect(runtime.getFilterSlot("L1", "p")?.intentOwned).toBe(false);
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
    expect(runtime.getFilterSlot("L1", "q")?.intentOwned).toBe(true);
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
    const runtime = runtimeOf(makeMap());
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
      { kind: "atom", field: "score", op: "between", range: [5, 1] },
      { kind: "atom", field: "score", op: "eq", value: "x" },
      { kind: "atom", field: "score", op: "in", values: ["x"] },
      { kind: "atom", field: "score", op: "in", values: [] },
      { kind: "atom", field: "score", op: "bogus" },
      { kind: "atom", field: "", op: "eq", value: 1 },
      { kind: "enum", field: "kind", values: [1] },
      { kind: "enum", field: "kind", values: [] },
      { kind: "enum", field: "", values: ["a"] },
      { kind: "and", children: [{}] },
      { kind: "and", children: [] },
      { kind: "or", children: [] },
      { kind: "bad" },
    ]) {
      expect(
        runtime.dispatchFilter(
          {
            kind: "filter",
            id: "L1",
            source: "p",
            value: asInvalidInput<LayerFilter>(bad),
          },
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
              { kind: "and", children: [{ kind: "enum", field: "k", values: ["a"] }] },
            ],
          },
        },
        alwaysExists,
      ),
    ).toEqual({ ok: true, isChanged: true });
  });

  it("persists the canonical value the read gate returns (one schema, both sides)", () => {
    let record: FilterRecord | undefined;
    const runtime = bindFilterPersistence(makeMap("canonical-write"), {
      read: () => record,
      write: next => {
        record = next;
      },
    });
    runtime.registerFilterHost(registration("L1", "p", makeHost()));
    const child = { kind: "atom", field: "score", op: "eq", value: 1 } as const;
    const samples = [
      {
        input: { kind: "and", children: [child] },
        stored: child,
      },
      {
        input: { kind: "enum", field: "kind", values: ["a", "a", "b"] },
        stored: { kind: "enum", field: "kind", values: ["a", "b"] },
      },
    ];
    for (const { input, stored } of samples) {
      expect(
        runtime.dispatchFilter(
          {
            kind: "filter",
            id: "L1",
            source: "p",
            value: asDouble<LayerFilter>(input),
          },
          alwaysExists,
        ),
      ).toEqual({ ok: true, isChanged: true });
      expect(record?.L1?.["dynamic:p"]?.value).toEqual(stored);
    }
  });

  it("caps the AST depth with the same limit on the write boundary", () => {
    const runtime = runtimeOf(makeMap("depth-cap"));
    runtime.registerFilterHost(registration("L1", "p", makeHost()));
    const chain = (levels: number): LayerFilter => {
      let node: LayerFilter = { kind: "enum", field: "t", values: ["a"] };
      for (let i = 0; i < levels; i += 1) {
        node = {
          kind: "and",
          children: [{ kind: "enum", field: "t", values: ["a"] }, node],
        };
      }
      return node;
    };
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: chain(DEPTH_CAP) },
        alwaysExists,
      ),
    ).toEqual({ ok: true, isChanged: true });
    expect(
      runtime.dispatchFilter(
        { kind: "filter", id: "L1", source: "p", value: chain(DEPTH_CAP + 1) },
        alwaysExists,
      ),
    ).toEqual({ ok: false, reason: "filter.invalidValue" });
  });

  it("reset clears one source's intent (declaration re-seeds) and the whole layer without source", () => {
    const host = makeHost();
    const runtime = runtimeOf(makeMap());
    runtime.registerFilterHost(registration("L1", "p", host));
    runtime.registerFilterHost(registration("L1", "q", makeHost()));
    runtime.setFilterDeclaration("L1", "p", RANGE);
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
    expect(runtime.getFilterSlot("L1", "p")?.intentOwned).toBe(false);
    expect(runtime.getFilter("L1", "p")).toBe(RANGE);
    expect(runtime.getFilterSlot("L1", "q")?.intentOwned).toBe(true);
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
    expect(runtime.getFilterSlot("L1", "p")?.intentOwned).toBe(false);
    expect(runtime.getFilterSlot("L1", "p")?.value).toBeUndefined();
    expect(runtime.getFilterSlot("L1", "p")?.declared).toBeUndefined();
  });

  it("drop requires a live host, clears value + declaration + host and may run after the layer left", () => {
    const runtime = runtimeOf(makeMap());
    runtime.registerFilterHost(registration("L1", "p", makeHost()));
    runtime.setFilterDeclaration("L1", "p", RANGE);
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
    const runtime = runtimeOf(makeMap());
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
    runtime.setFilterDeclaration("L1", "p", RANGE);
    expect(
      runtime.dispatchFilter(
        { kind: "filterRevalidate", id: "L1", source: "p" },
        alwaysExists,
      ),
    ).toEqual({ ok: true, isChanged: true });
    expect(host.revalidate).toHaveBeenCalledWith(RANGE);
    expect(runtime.getFilter("L1", "p")).toBe(USER_RANGE);
    // A declaration-only slot gets its declaration updated in memory.
    expect(
      runtime.dispatchFilter(
        { kind: "filterRevalidate", id: "L1", source: "p" },
        alwaysExists,
      ),
    ).toEqual({ ok: true, isChanged: false });
    // A host without a revalidate hook is a no-op success.
    runtime.registerFilterHost(
      registration("L1", "q", makeHost({ revalidate: undefined })),
    );
    expect(
      runtime.dispatchFilter(
        { kind: "filterRevalidate", id: "L1", source: "q" },
        alwaysExists,
      ),
    ).toEqual({ ok: true, isChanged: false });
    // The default branch rejects unknown commands defensively.
    expect(
      runtime.dispatchFilter(
        asInvalidInput<LayerFilterCommandUnion>({ kind: "bogus" }),
        alwaysExists,
      ),
    ).toEqual({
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
    const runtime = runtimeOf(map);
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
    const runtime = runtimeOf(map);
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
    runtime.setFilterDeclaration("L1", "r", RANGE);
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
    runtime.setFilterDeclaration("L1", "s", RANGE);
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
    const runtime = runtimeOf(makeMap());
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
