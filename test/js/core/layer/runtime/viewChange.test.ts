// test/js/core/layer/command/viewChange - the core-owned LAYER_VIEW_CHANGED
// emitter: version dedupe, listener fast path, payload/origin and the pending
// context an announcement installs around one projection-only apply.
import { describe, expect, it, vi } from "vitest";
import {
  EVENTS,
  EventBus,
  ORIGIN_KIND,
  PROGRAMMATIC_VIA,
  SYSTEM_VIA,
  SettledOperation,
  VIEW_CHANGE_HINT_KIND,
  type ViewChangeHint,
} from "#core/event/index.js";
import { ViewChangeChannel } from "#core/layer/index.js";

const HINT: ViewChangeHint = { kind: VIEW_CHANGE_HINT_KIND.VIEW, key: "layer:a" };
const OTHER: ViewChangeHint = {
  kind: VIEW_CHANGE_HINT_KIND.ORDER,
  key: "layer:b",
};

const setup = (applyProjection: () => void = () => undefined) => {
  const bus = new EventBus();
  const channel = new ViewChangeChannel({ events: bus, applyProjection });
  return { bus, channel };
};

const payloadOf = (seen: ReturnType<typeof vi.fn>, call = 0) =>
  seen.mock.calls[call][0] as { version: number; changes: readonly ViewChangeHint[] };
const metaOf = (seen: ReturnType<typeof vi.fn>, call = 0) =>
  seen.mock.calls[call][1] as { origin?: unknown };

describe("ViewChangeChannel", () => {
  it("publishes one versioned payload with the default programmatic origin", () => {
    const { bus, channel } = setup();
    const seen = vi.fn();
    bus.on(EVENTS.LAYER_VIEW_CHANGED, seen);
    expect(channel.hasListeners()).toBe(true);
    channel.publish(3, [HINT]);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(payloadOf(seen)).toEqual({ version: 3, changes: [HINT] });
    expect(metaOf(seen)).toEqual({
      revision: expect.any(Number),
      origin: { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.SELF },
    });
  });

  it("never announces the same version twice", () => {
    const { bus, channel } = setup();
    const seen = vi.fn();
    bus.on(EVENTS.LAYER_VIEW_CHANGED, seen);
    channel.publish(3, [HINT]);
    channel.publish(3, [OTHER]);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(payloadOf(seen).changes).toEqual([HINT]);
    channel.publish(4, [OTHER]);
    expect(seen).toHaveBeenCalledTimes(2);
    expect(payloadOf(seen, 1)).toEqual({ version: 4, changes: [OTHER] });
  });

  it("consumes a version even when nobody listens, so a late subscriber is not fed it twice", () => {
    const { bus, channel } = setup();
    expect(channel.hasListeners()).toBe(false);
    channel.publish(3, [HINT]);
    const seen = vi.fn();
    bus.on(EVENTS.LAYER_VIEW_CHANGED, seen);
    channel.publish(3, [HINT]);
    expect(seen).not.toHaveBeenCalled();
    channel.publish(4, [HINT]);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("keeps delivering the rest of a notification fan-out when a consumer throws", () => {
    const { bus, channel } = setup();
    const after = vi.fn();
    bus.on(EVENTS.LAYER_VIEW_CHANGED, after);
    bus.on(EVENTS.LAYER_VIEW_CHANGED, () => {
      throw new Error("consumer failure");
    });
    channel.publish(1, [HINT]);
    // A notification resolves the failure to the diagnostic log; the consumer
    // behind the thrower still ran, which is the contract this asserts.
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("announces through one forced apply with pending hints, operation and origin", () => {
    const operation = { current: null as SettledOperation | null };
    const { bus, channel } = setup(() => {
      channel.publish(7, [OTHER]);
    });
    operation.current = new SettledOperation(bus);
    const seen = vi.fn();
    bus.on(EVENTS.LAYER_VIEW_CHANGED, seen);
    channel.announce([HINT], operation.current, {
      kind: ORIGIN_KIND.SYSTEM,
      via: SYSTEM_VIA.TEARDOWN,
    });
    expect(seen).toHaveBeenCalledTimes(1);
    // The pending hints win over the apply's own hints; the origin is the
    // announcement's, not the default.
    expect(payloadOf(seen)).toEqual({ version: 7, changes: [HINT] });
    expect(metaOf(seen)).toEqual({
      revision: expect.any(Number),
      origin: { kind: ORIGIN_KIND.SYSTEM, via: SYSTEM_VIA.TEARDOWN },
    });
    operation.current.throwIfFailed();
    // The context is restored: the next publication is back on the defaults.
    channel.publish(8, [OTHER]);
    expect(payloadOf(seen, 1)).toEqual({ version: 8, changes: [OTHER] });
    expect(metaOf(seen, 1).origin).toEqual({
      kind: ORIGIN_KIND.PROGRAMMATIC,
      via: PROGRAMMATIC_VIA.SELF,
    });
  });

  it("restores the outer context after a nested announcement", () => {
    const seen = vi.fn();
    const bus = new EventBus();
    const innerOperation = new SettledOperation(bus);
    const outerOperation = new SettledOperation(bus);
    let depth = 0;
    const channel = new ViewChangeChannel({
      events: bus,
      applyProjection: () => {
        depth += 1;
        if (depth === 1) {
          // Outer apply: nest an announcement, then publish the outer round.
          channel.announce([OTHER], innerOperation, {
            kind: ORIGIN_KIND.SYSTEM,
            via: SYSTEM_VIA.RESET,
          });
          channel.publish(2, []);
          return;
        }
        // Inner apply: must see the inner pending context, not the outer one.
        channel.publish(1, []);
      },
    });
    bus.on(EVENTS.LAYER_VIEW_CHANGED, seen);
    channel.announce([HINT], outerOperation, {
      kind: ORIGIN_KIND.PROGRAMMATIC,
      via: PROGRAMMATIC_VIA.REFRESH,
    });
    expect(seen).toHaveBeenCalledTimes(2);
    expect(payloadOf(seen, 0)).toEqual({ version: 1, changes: [OTHER] });
    expect(metaOf(seen, 0).origin).toEqual({
      kind: ORIGIN_KIND.SYSTEM,
      via: SYSTEM_VIA.RESET,
    });
    expect(payloadOf(seen, 1)).toEqual({ version: 2, changes: [HINT] });
    expect(metaOf(seen, 1).origin).toEqual({
      kind: ORIGIN_KIND.PROGRAMMATIC,
      via: PROGRAMMATIC_VIA.REFRESH,
    });
  });

  it("restores the pending context when the projection apply throws", () => {
    const operation = new SettledOperation(new EventBus());
    const { bus, channel } = setup(() => {
      throw new Error("apply failed");
    });
    const seen = vi.fn();
    bus.on(EVENTS.LAYER_VIEW_CHANGED, seen);
    expect(() =>
      channel.announce([HINT], operation, {
        kind: ORIGIN_KIND.SYSTEM,
        via: SYSTEM_VIA.TEARDOWN,
      }),
    ).toThrow("apply failed");
    channel.publish(9, [OTHER]);
    expect(payloadOf(seen)).toEqual({ version: 9, changes: [OTHER] });
    expect(metaOf(seen).origin).toEqual({
      kind: ORIGIN_KIND.PROGRAMMATIC,
      via: PROGRAMMATIC_VIA.SELF,
    });
  });
});
