// test/js/core/layer/styleCommit.test.ts
import { describe, expect, it, vi } from "vitest";
import { EVENTS, type EventBus, INTENT_VIA, ORIGIN_KIND } from "#core/event/index.js";
import { announceStyleChange } from "#core/layer/index.js";

const PANEL = { kind: ORIGIN_KIND.INTENT, via: INTENT_VIA.PANEL } as const;

const busOf = () =>
  ({ publish: vi.fn() }) as unknown as EventBus & {
    publish: ReturnType<typeof vi.fn>;
  };

describe("styleCommit", () => {
  it("announces one committed change with its origin", () => {
    const bus = busOf();
    announceStyleChange(bus, "L1", PANEL);
    expect(bus.publish).toHaveBeenCalledTimes(1);
    expect(bus.publish).toHaveBeenCalledWith(
      EVENTS.LAYER_STYLE_CHANGE,
      { id: "L1" },
      PANEL,
    );
  });

});
