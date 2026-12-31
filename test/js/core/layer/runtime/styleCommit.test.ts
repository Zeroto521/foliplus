// test/js/core/layer/runtime/styleCommit.test.ts
import { asDouble } from "#test/fixture.js";
import { describe, expect, it, vi } from "vitest";
import { EVENTS, EVENT_ORIGIN, type EventBus } from "#core/event/index.js";
import { commitStyle } from "#core/layer/index.js";

const busOf = () =>
  asDouble<EventBus & { publish: ReturnType<typeof vi.fn> }>({ publish: vi.fn() });

describe("styleCommit", () => {
  it("announces one committed change with its origin", () => {
    const bus = busOf();
    commitStyle(bus, "L1", () => true, EVENT_ORIGIN.PANEL);
    expect(bus.publish).toHaveBeenCalledTimes(1);
    expect(bus.publish).toHaveBeenCalledWith(
      EVENTS.LAYER_STYLE_CHANGED,
      { id: "L1" },
      EVENT_ORIGIN.PANEL,
    );
  });

  it("runs the write first and announces once when it changed", () => {
    const order: string[] = [];
    const bus = busOf();
    bus.publish.mockImplementation(() => order.push("announce"));

    const changed = commitStyle(
      bus,
      "L1",
      () => {
        order.push("write");
        return true;
      },
      EVENT_ORIGIN.PROGRAMMATIC,
    );

    expect(changed).toBe(true);
    expect(order).toEqual(["write", "announce"]);
    expect(bus.publish).toHaveBeenCalledWith(
      EVENTS.LAYER_STYLE_CHANGED,
      { id: "L1" },
      EVENT_ORIGIN.PROGRAMMATIC,
    );
  });

  it("does not announce a no-op", () => {
    const bus = busOf();
    const apply = vi.fn(() => false);
    expect(commitStyle(bus, "L1", apply, EVENT_ORIGIN.PANEL)).toBe(false);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(bus.publish).not.toHaveBeenCalled();
  });

  it("propagates a throw without announcing", () => {
    const bus = busOf();
    expect(() =>
      commitStyle(
        bus,
        "L1",
        () => {
          throw new Error("style boom");
        },
        EVENT_ORIGIN.PANEL,
      ),
    ).toThrow("style boom");
    expect(bus.publish).not.toHaveBeenCalled();
  });

  it("names the public origin vocabulary in one place", () => {
    expect(EVENT_ORIGIN.PANEL).toEqual({ kind: "intent", via: "panel" });
    expect(EVENT_ORIGIN.PROGRAMMATIC).toEqual({ kind: "programmatic", via: "self" });
  });
});
