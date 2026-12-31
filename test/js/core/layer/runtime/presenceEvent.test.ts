// test/js/core/layer/runtime/presenceEvent.test.ts - the one RETIRED/DELETED funnel.
import { asDouble } from "#test/fixture.js";
import { describe, expect, it, vi } from "vitest";
import {
  EVENTS,
  ORIGIN_KIND,
  SYSTEM_VIA,
  type SettledOperation,
} from "#core/event/index.js";
import { announceLayerDeleted, announceLayerRetired } from "#core/layer/index.js";

const operationOf = (): {
  operation: SettledOperation;
  emit: ReturnType<typeof vi.fn>;
} => {
  const emit = vi.fn();
  return { operation: asDouble<SettledOperation>({ emit }), emit };
};

describe("presence announcement funnel", () => {
  it("announces one RETIRED with the id and the system/teardown origin", () => {
    const { operation, emit } = operationOf();
    announceLayerRetired("layer-a", operation);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(
      EVENTS.LAYER_RETIRED,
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
    announceLayerRetired("layer-a", operation);
    announceLayerRetired("layer-a", operation);
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit.mock.calls.map(call => call[0])).toEqual([
      EVENTS.LAYER_RETIRED,
      EVENTS.LAYER_RETIRED,
    ]);
  });

  it("does not swallow a failed operation emit", () => {
    const operation = asDouble<SettledOperation>({
      emit: () => {
        throw new Error("operation failed");
      },
    });
    expect(() => announceLayerDeleted("layer-b", operation)).toThrow(
      "operation failed",
    );
  });
});
