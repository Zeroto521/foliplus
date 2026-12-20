// test/js/core/layer/runtime/presenceEvent.test.ts - the one REMOVED/DELETED funnel.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EVENTS,
  ORIGIN_KIND,
  SYSTEM_VIA,
  type SettledOperation,
} from "#core/event/index.js";
import { announceLayerDeleted, announceLayerRemoved } from "#core/layer/index.js";

const operationOf = (): {
  operation: SettledOperation;
  emit: ReturnType<typeof vi.fn>;
} => {
  const emit = vi.fn();
  return { operation: { emit } as unknown as SettledOperation, emit };
};

describe("presence announcement funnel", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("announces one REMOVED with the id and the system/teardown origin", () => {
    const { operation, emit } = operationOf();
    announceLayerRemoved("layer-a", operation);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(
      EVENTS.LAYER_REMOVED,
      { id: "layer-a" },
      { kind: ORIGIN_KIND.SYSTEM, via: SYSTEM_VIA.TEARDOWN },
    );
  });

  it("announces one DELETED with the id and the system/teardown origin", () => {
    const { operation, emit } = operationOf();
    announceLayerDeleted("layer-b", operation);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(
      EVENTS.LAYER_DELETED,
      { id: "layer-b" },
      { kind: ORIGIN_KIND.SYSTEM, via: SYSTEM_VIA.TEARDOWN },
    );
  });

  it("keeps one event per call, never a second one", () => {
    const { operation, emit } = operationOf();
    announceLayerRemoved("layer-a", operation);
    announceLayerRemoved("layer-a", operation);
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit.mock.calls.map(call => call[0])).toEqual([
      EVENTS.LAYER_REMOVED,
      EVENTS.LAYER_REMOVED,
    ]);
  });

  it("does not swallow a failed operation emit", () => {
    const operation = {
      emit: () => {
        throw new Error("operation failed");
      },
    } as unknown as SettledOperation;
    expect(() => announceLayerDeleted("layer-b", operation)).toThrow(
      "operation failed",
    );
  });
});
