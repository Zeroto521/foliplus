// test/js/core/layer/runtime/filterRuntime.change - the core runtime is the
// single LAYER_FILTER_CHANGED emitter: one notification per top-level changed
// command, none for a no-op/invalid/unchanged one, and one for a nested write.
import { describe, expect, it, vi } from "vitest";
import { EVENTS, ensureEvents } from "#core/event/index.js";
import {
  FILTER_HOST_CONTRACT_VERSION,
  type FilterRecord,
  type FilterSourceHost,
  type LayerFilter,
} from "#core/layer/index.js";
import { bindFilterPersistence } from "#core/layer/runtime/filterRuntime.js";

type FilterRuntime = ReturnType<typeof bindFilterPersistence>;

const RANGE: LayerFilter = {
  kind: "atom",
  field: "score",
  op: "between",
  range: [1, 5],
};

const memoryAdapter = () => {
  let record: FilterRecord | undefined;
  return {
    read: () => record,
    write: (next: FilterRecord | undefined) => {
      record = next;
    },
  };
};

const mapOf = () => ({
  getContainer: () => ({ id: "change-map" }),
  on: () => undefined,
  foliplus: {},
});

const runtimeOf = (map: ReturnType<typeof mapOf>): FilterRuntime =>
  bindFilterPersistence(map as never, memoryAdapter());

const hostOf = (overrides: Partial<FilterSourceHost> = {}): FilterSourceHost => ({
  normalize: filter => filter,
  apply: vi.fn(),
  invalidate: vi.fn(),
  ...overrides,
});

const register = (runtime: FilterRuntime, source: string, host: FilterSourceHost) =>
  runtime.registerFilterHost({
    layerId: "L1",
    source,
    host,
    contractVersion: FILTER_HOST_CONTRACT_VERSION,
  });

const alwaysExists = () => true;

const watch = (map: ReturnType<typeof mapOf>) => {
  const spy = vi.fn();
  ensureEvents(map as never).on(EVENTS.LAYER_FILTER_CHANGED, spy);
  return spy;
};

const filter = (source: string, value: LayerFilter | undefined) =>
  ({ kind: "filter", id: "L1", source, value }) as unknown as Parameters<
    FilterRuntime["dispatchFilter"]
  >[0];

const command = (kind: string, source?: string) =>
  ({
    kind,
    id: "L1",
    ...(source === undefined ? {} : { source }),
  }) as unknown as Parameters<FilterRuntime["dispatchFilter"]>[0];

describe("filterRuntime - one filter-change notification", () => {
  it("emits once for a changed write and never for a repeat, an invalid value or a no-op", () => {
    const map = mapOf();
    const runtime = runtimeOf(map);
    const spy = watch(map);
    register(runtime, "p", hostOf());
    expect(runtime.dispatchFilter(filter("p", RANGE), alwaysExists)).toEqual({
      ok: true,
      changed: true,
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenLastCalledWith(
      { id: "L1" },
      expect.objectContaining({ origin: { kind: "programmatic", via: "self" } }),
    );
    runtime.dispatchFilter(filter("p", RANGE), alwaysExists);
    expect(spy).toHaveBeenCalledTimes(1);
    runtime.dispatchFilter(filter("p", { kind: "atom" } as never), alwaysExists);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("emits for reset(source), reset(all) and drop exactly when state was cleared", () => {
    const map = mapOf();
    const runtime = runtimeOf(map);
    const spy = watch(map);
    register(runtime, "p", hostOf());
    runtime.dispatchFilter(filter("p", RANGE), alwaysExists);
    expect(spy).toHaveBeenCalledTimes(1);
    runtime.dispatchFilter(command("filterReset", "p"), alwaysExists);
    expect(spy).toHaveBeenCalledTimes(2);
    runtime.dispatchFilter(command("filterReset", "p"), alwaysExists);
    expect(spy).toHaveBeenCalledTimes(2);
    runtime.dispatchFilter(filter("p", RANGE), alwaysExists);
    runtime.dispatchFilter(command("filterReset"), alwaysExists);
    expect(spy).toHaveBeenCalledTimes(4);
    runtime.dispatchFilter(command("filterDrop", "p"), alwaysExists);
    expect(spy).toHaveBeenCalledTimes(4);
  });

  it("emits once when a nested dispatch runs inside the host apply", () => {
    const map = mapOf();
    const runtime = runtimeOf(map);
    const spy = watch(map);
    const nested = () => {
      runtime.dispatchFilter(command("filterRevalidate", "p"), alwaysExists);
    };
    register(runtime, "p", hostOf({ apply: nested, revalidate: () => RANGE }));
    runtime.setDeclaration("L1", "p", RANGE);
    runtime.dispatchFilter(filter("p", { ...RANGE, range: [2, 4] }), alwaysExists);
    // The outer write and the nested revalidate both changed state; the bus
    // sees the one notification the outer dispatch owes.
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("still emits when the host apply throws after the commit", () => {
    const map = mapOf();
    const runtime = runtimeOf(map);
    const spy = watch(map);
    register(
      runtime,
      "p",
      hostOf({
        apply: () => {
          throw new Error("apply boom");
        },
      }),
    );
    expect(runtime.dispatchFilter(filter("p", RANGE), alwaysExists)).toEqual({
      ok: false,
      reason: "filter.hostError",
    });
    expect(runtime.getFilter("L1", "p")).toEqual(RANGE);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("does not emit for a rejected host registration", () => {
    const map = mapOf();
    const runtime = runtimeOf(map);
    const spy = watch(map);
    register(runtime, "p", hostOf());
    register(runtime, "p", hostOf());
    runtime.dispatchFilter(filter("p", RANGE), alwaysExists);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
