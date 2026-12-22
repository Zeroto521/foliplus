// test/js/core/layer/runtime/filterRuntime.isolation - a host callback fails
// alone: one throwing surface never escapes the runtime boundary, never skips
// the replay of the other surfaces on the same layer, and a broken diagnostic
// hook is harmless.
import { describe, expect, it, vi } from "vitest";
import {
  FILTER_HOST_CONTRACT_VERSION,
  type FilterRecord,
  type FilterSourceHost,
  LAYER_REASON,
  type LayerFilter,
} from "#core/layer/index.js";
import { bindFilterPersistence } from "#core/layer/runtime/filterRuntime.js";

type FilterRuntime = ReturnType<typeof bindFilterPersistence>;

type TestMap = {
  getContainer: () => { id: string };
  on: () => void;
  foliplus: {
    onError?: (event: string, error: unknown) => void;
  };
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

const runtimeOf = (map: TestMap): FilterRuntime =>
  bindFilterPersistence(map as never, memoryAdapter());

const makeMap = (id = "isolation-map"): TestMap => ({
  getContainer: () => ({ id }),
  on: () => undefined,
  foliplus: {},
});

const RANGE: LayerFilter = {
  kind: "atom",
  field: "score",
  op: "between",
  range: [1, 5],
};

const makeHost = (overrides: Partial<FilterSourceHost> = {}): FilterSourceHost => ({
  normalize: filter => filter,
  apply: vi.fn(),
  invalidate: vi.fn(),
  ...overrides,
});

const registration = (layerId: string, source: string, host: FilterSourceHost) => ({
  layerId,
  source,
  host,
  contractVersion: FILTER_HOST_CONTRACT_VERSION,
});

describe("filterRuntime - host failure isolation", () => {
  it("reports a throwing host on content invalidation and still replays the other hosts", () => {
    const map = makeMap();
    const onError = vi.fn();
    map.foliplus.onError = onError;
    const runtime = runtimeOf(map);
    const invalidateBoom = makeHost({
      invalidate: vi.fn(() => {
        throw new Error("invalidate boom");
      }),
    });
    const applyBoom = makeHost({
      apply: vi.fn(() => {
        throw new Error("apply boom");
      }),
    });
    const healthy = makeHost();
    runtime.registerFilterHost(registration("L1", "heatmap", invalidateBoom));
    runtime.registerFilterHost(registration("L1", "measure", applyBoom));
    runtime.registerFilterHost(registration("L1", "generic", healthy));
    runtime.restore("L1", "heatmap", RANGE);
    runtime.restore("L1", "measure", RANGE);
    runtime.restore("L1", "generic", RANGE);

    // The first host throws from invalidate(); the old walk aborts there.
    runtime.invalidateContent("L1");

    // Every host after the failing one still dropped its memo and replayed.
    expect(invalidateBoom.invalidate).toHaveBeenCalledTimes(1);
    expect(applyBoom.invalidate).toHaveBeenCalledTimes(1);
    expect(applyBoom.apply).toHaveBeenCalledWith(RANGE);
    expect(healthy.invalidate).toHaveBeenCalledTimes(1);
    expect(healthy.apply).toHaveBeenCalledWith(RANGE);
    // The first failure reaches the diagnostic hook with the public reason.
    expect(onError).toHaveBeenCalledWith(
      LAYER_REASON.filter.HOST_ERROR,
      expect.any(Error),
    );
  });

  it("keeps a throwing onError hook from escaping a rejected host registration", () => {
    const map = makeMap();
    map.foliplus.onError = () => {
      throw new Error("hook boom");
    };
    const runtime = runtimeOf(map);
    runtime.registerFilterHost(registration("L1", "p", makeHost()));
    // The second registration is a conflict: it reports through the hook.
    const refused = runtime.registerFilterHost(registration("L1", "p", makeHost()));
    expect(typeof refused).toBe("function");
    refused();
    // The refused registration never displaced the accepted host.
    expect(runtime.getFilterSlot("L1", "p")).not.toBeNull();
  });
});
