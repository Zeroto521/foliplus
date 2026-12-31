// test/js/core/layer/runtime/filterFrame.test.ts — the shared filter-frame host protocol.
import { describe, expect, it, vi } from "vitest";
import {
  type LayerDispatchResult,
  type LayerFilter,
  commitFilterFrame,
  disposeFilterFrame,
  flushFilterFrame,
  queueFilterFrame,
} from "#core/layer/index.js";

const hostOf = (result: LayerDispatchResult = { ok: true, isChanged: true }) => {
  const dispatch = vi.fn(() => result);
  const add = vi.fn();
  const flushNow = vi.fn();
  const dispose = vi.fn();
  return {
    layerId: "L1",
    layerApi: { dispatch },
    filterFrame: { add, flushNow, dispose },
    dispatch,
    add,
    flushNow,
    dispose,
  };
};

const enumFilter: LayerFilter = { kind: "enum", field: "t", values: ["a"] };

describe("filterFrame host protocol", () => {
  it("queues, flushes and disposes through the host's own frame", () => {
    const host = hostOf();
    queueFilterFrame(host, "p", enumFilter);
    expect(host.add).toHaveBeenCalledWith("p", enumFilter);
    flushFilterFrame(host);
    expect(host.flushNow).toHaveBeenCalledTimes(1);
    disposeFilterFrame(host);
    expect(host.dispose).toHaveBeenCalledTimes(1);
    // Disposal is idempotent at the frame: a second call is harmless.
    disposeFilterFrame(host);
    expect(host.dispose).toHaveBeenCalledTimes(2);
  });

  it("commits a value as one filter command and returns the answer unchanged", () => {
    const result = { ok: true, isChanged: false } as const;
    const host = hostOf(result);
    const filter: LayerFilter = { kind: "atom", field: "c", op: "eq", value: 1 };
    expect(commitFilterFrame(host, "p", filter)).toBe(result);
    expect(host.dispatch).toHaveBeenCalledExactlyOnceWith({
      kind: "filter",
      id: "L1",
      source: "p",
      value: filter,
    });
  });

  it("commits undefined as the explicit reset, not a skipped write", () => {
    const host = hostOf();
    commitFilterFrame(host, "generic", undefined);
    expect(host.dispatch).toHaveBeenCalledExactlyOnceWith({
      kind: "filterReset",
      id: "L1",
      source: "generic",
    });
  });

  it("passes a rejection straight back to the owner", () => {
    const rejection = { ok: false, reason: "filter.hostError" } as const;
    const host = hostOf(rejection);
    expect(commitFilterFrame(host, "p", undefined)).toBe(rejection);
  });
});
