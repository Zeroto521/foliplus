// test/js/core/layer/runtime/intentChange - the core-owned LAYER_INTENT_CHANGE
// emitter: per-owner baseline, entry revision, payload/origin and supersede.
import { describe, expect, it, vi } from "vitest";
import { EVENTS, EventBus, ORIGIN_KIND, PROGRAMMATIC_VIA } from "#core/event/index.js";
import { type LayerRecord, intentChangeChannelOf } from "#core/layer/index.js";

const entry = (id = "a"): LayerRecord =>
  ({ id, kind: "vector" }) as unknown as LayerRecord;

const setup = () => {
  const bus = new EventBus();
  const channel = intentChangeChannelOf({}, bus);
  return { bus, channel };
};

const payloadOf = (seen: ReturnType<typeof vi.fn>, call = 0) =>
  seen.mock.calls[call][0] as unknown;
const metaOf = (seen: ReturnType<typeof vi.fn>, call = 0) =>
  seen.mock.calls[call][1] as { origin?: unknown };

describe("IntentChangeChannel", () => {
  it("never moves on the first recorded pass", () => {
    const { channel } = setup();
    expect(channel.record("a", true)).toBe(false);
    expect(channel.record("a", true)).toBe(false);
    expect(channel.record("a", false)).toBe(true);
  });

  it("publishes the payload and the programmatic origin once", () => {
    const { bus, channel } = setup();
    const seen = vi.fn();
    bus.on(EVENTS.LAYER_INTENT_CHANGE, seen);
    const layer = entry();
    channel.record("a", true);
    expect(channel.record("a", false)).toBe(true);
    const revision = channel.claim(layer);
    expect(channel.publish(layer, "a", "vector", false, revision)).toBeUndefined();
    expect(seen).toHaveBeenCalledTimes(1);
    expect(payloadOf(seen)).toEqual({
      id: "a",
      kind: "vector",
      intent: { visible: false },
    });
    expect(metaOf(seen)).toEqual({
      revision: expect.any(Number),
      origin: { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.SELF },
    });
  });

  it("drops a round superseded by a newer revision", () => {
    const { bus, channel } = setup();
    const seen = vi.fn();
    bus.on(EVENTS.LAYER_INTENT_CHANGE, seen);
    const layer = entry();
    channel.record("a", true);
    channel.record("a", false);
    const stale = channel.claim(layer);
    const fresh = channel.claim(layer);
    channel.publish(layer, "a", "vector", true, stale);
    expect(seen).not.toHaveBeenCalled();
    channel.publish(layer, "a", "vector", true, fresh);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(payloadOf(seen)).toEqual({
      id: "a",
      kind: "vector",
      intent: { visible: true },
    });
  });

  it("starts every registry entry at its own revision", () => {
    const { channel } = setup();
    const first = entry();
    const replacement = entry();
    expect(channel.claim(first)).toBe(1);
    // A same-id replacement does not inherit the retired entry's counter.
    expect(channel.claim(replacement)).toBe(1);
  });

  it("drops the baseline with the applied row", () => {
    const { channel } = setup();
    channel.record("a", true);
    channel.drop("a");
    // A dropped row is a first pass again, so it cannot announce a move.
    expect(channel.record("a", false)).toBe(false);
  });

  it("shares one channel per owner object", () => {
    const bus = new EventBus();
    const owner = {};
    expect(intentChangeChannelOf(owner, bus)).toBe(intentChangeChannelOf(owner, bus));
    expect(intentChangeChannelOf({}, bus)).not.toBe(intentChangeChannelOf({}, bus));
  });
});
