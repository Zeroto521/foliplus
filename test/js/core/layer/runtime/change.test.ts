// test/js/core/layer/runtime/change - the core-owned LAYER_SHOWN_CHANGED /
// LAYER_VISIBILITY_INTENT_CHANGED channel: per-owner baseline, entry revision, the
// CHANGE -> INTENT order, layer-set entry and settled/supersede delivery.
import { describe, expect, it, vi } from "vitest";
import {
  EVENTS,
  EventBus,
  ORIGIN_KIND,
  PROGRAMMATIC_VIA,
  SYSTEM_VIA,
  SettledOperation,
} from "#core/event/index.js";
import {
  type LayerRecord,
  type VisibilityCommit,
  changeChannelOf,
} from "#core/layer/index.js";

const entry = (id = "a"): LayerRecord =>
  ({ id, kind: "vector" }) as unknown as LayerRecord;

const commit = (overrides: Partial<VisibilityCommit> = {}): VisibilityCommit => ({
  id: "a",
  kind: "vector",
  entry: entry(),
  hasWrittenVisible: true,
  hasIntentMoved: true,
  isIntentVisible: true,
  ...overrides,
});

const setup = () => {
  const bus = new EventBus();
  const channel = changeChannelOf({}, bus);
  return { bus, channel };
};

const payloadOf = (seen: ReturnType<typeof vi.fn>, call = 0) =>
  seen.mock.calls[call][0] as unknown;
const metaOf = (seen: ReturnType<typeof vi.fn>, call = 0) =>
  seen.mock.calls[call][1] as { origin?: unknown };

describe("LayerChangeChannel", () => {
  it("never moves on the first recorded pass", () => {
    const { channel } = setup();
    expect(channel.record("a", true)).toBe(false);
    expect(channel.record("a", true)).toBe(false);
    expect(channel.record("a", false)).toBe(true);
  });

  it("drops the baseline with the applied row", () => {
    const { channel } = setup();
    channel.record("a", true);
    channel.delete("a");
    // A dropped row is a first pass again, so it cannot announce a move.
    expect(channel.record("a", false)).toBe(false);
  });

  it("shares one channel per owner object", () => {
    const bus = new EventBus();
    const owner = {};
    expect(changeChannelOf(owner, bus)).toBe(changeChannelOf(owner, bus));
    expect(changeChannelOf({}, bus)).not.toBe(changeChannelOf({}, bus));
  });

  it("announces CHANGE then INTENT with the projection origin", () => {
    const { bus, channel } = setup();
    const order: string[] = [];
    const shown = vi.fn(() => order.push("change"));
    const intent = vi.fn(() => order.push("intent"));
    bus.on(EVENTS.LAYER_SHOWN_CHANGED, shown);
    bus.on(EVENTS.LAYER_VISIBILITY_INTENT_CHANGED, intent);
    expect(channel.announce(commit(), () => true)).toBeUndefined();
    expect(order).toEqual(["change", "intent"]);
    expect(payloadOf(shown)).toEqual({ id: "a", kind: "vector" });
    expect(metaOf(shown)).toEqual({
      revision: expect.any(Number),
      origin: { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.SELF },
    });
    expect(payloadOf(intent)).toEqual({
      id: "a",
      kind: "vector",
      intent: { visible: true },
    });
  });

  it("keeps the two halves independent", () => {
    const { bus, channel } = setup();
    const shown = vi.fn();
    const intent = vi.fn();
    bus.on(EVENTS.LAYER_SHOWN_CHANGED, shown);
    bus.on(EVENTS.LAYER_VISIBILITY_INTENT_CHANGED, intent);
    channel.announce(commit({ hasWrittenVisible: false }), () => true);
    expect(shown).not.toHaveBeenCalled();
    expect(intent).toHaveBeenCalledTimes(1);
    channel.announce(commit({ hasIntentMoved: false }), () => true);
    expect(shown).toHaveBeenCalledTimes(1);
    expect(intent).toHaveBeenCalledTimes(1);
  });

  it("delivers nothing for an entry that is no longer current", () => {
    const { bus, channel } = setup();
    const seen = vi.fn();
    bus.on(EVENTS.LAYER_SHOWN_CHANGED, seen);
    bus.on(EVENTS.LAYER_VISIBILITY_INTENT_CHANGED, seen);
    expect(channel.announce(commit(), () => false)).toBeUndefined();
    expect(seen).not.toHaveBeenCalled();
  });

  it("stops the INTENT half when the entry is retired inside CHANGE", () => {
    const { bus, channel } = setup();
    let current = true;
    const intent = vi.fn();
    bus.on(EVENTS.LAYER_SHOWN_CHANGED, () => {
      current = false;
    });
    bus.on(EVENTS.LAYER_VISIBILITY_INTENT_CHANGED, intent);
    channel.announce(commit(), () => current);
    expect(intent).not.toHaveBeenCalled();
  });

  it("drops an INTENT round superseded by a reentrant correction", () => {
    const { bus, channel } = setup();
    const intent = vi.fn();
    const layer = entry();
    let corrected = false;
    bus.on(EVENTS.LAYER_SHOWN_CHANGED, () => {
      if (corrected) return;
      corrected = true;
      // A subscriber corrects the same layer inside the CHANGE delivery: its
      // round claims a newer revision, so the outer INTENT duplicates the
      // final state and must be dropped.
      channel.announce(
        commit({ entry: layer, isIntentVisible: true, hasIntentMoved: true }),
        () => true,
      );
    });
    bus.on(EVENTS.LAYER_VISIBILITY_INTENT_CHANGED, intent);
    channel.announce(
      commit({ entry: layer, isIntentVisible: false, hasIntentMoved: true }),
      () => true,
    );
    expect(intent).toHaveBeenCalledTimes(1);
    expect(payloadOf(intent)).toEqual({
      id: "a",
      kind: "vector",
      intent: { visible: true },
    });
  });

  it("settles a throwing consumer and still attempts the rest", () => {
    const { bus, channel } = setup();
    const after = vi.fn();
    const intent = vi.fn();
    bus.on(EVENTS.LAYER_SHOWN_CHANGED, () => {
      throw new Error("consumer failed");
    });
    bus.on(EVENTS.LAYER_SHOWN_CHANGED, after);
    bus.on(EVENTS.LAYER_VISIBILITY_INTENT_CHANGED, intent);
    const failure = channel.announce(commit(), () => true);
    expect(failure?.error).toBeInstanceOf(Error);
    expect(after).toHaveBeenCalledTimes(1);
    expect(intent).toHaveBeenCalledTimes(1);
  });

  it("attempts every commit in a batch and returns the first failure", () => {
    const { bus, channel } = setup();
    const seen = vi.fn(() => {
      throw new Error("boom");
    });
    bus.on(EVENTS.LAYER_SHOWN_CHANGED, seen);
    const failure = channel.announceBatch(
      [
        commit({ id: "a" }),
        commit({ id: "b", entry: entry("b") }),
        commit({ id: "c", entry: entry("c") }),
      ],
      () => true,
    );
    expect(failure?.error).toBeInstanceOf(Error);
    expect(seen).toHaveBeenCalledTimes(3);
  });

  it("routes layer-set facts through the caller's operation", () => {
    const { bus, channel } = setup();
    const seen = vi.fn();
    const late = vi.fn();
    bus.on(EVENTS.LAYER_MEMBERSHIP_CHANGED, seen);
    bus.on(EVENTS.LAYER_MEMBERSHIP_CHANGED, () => {
      throw new Error("consumer failed");
    });
    bus.on(EVENTS.LAYER_MEMBERSHIP_CHANGED, late);
    const operation = new SettledOperation(bus);
    channel.announceMembership("a", "vector", operation);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(payloadOf(seen)).toEqual({ id: "a", kind: "vector" });
    expect(metaOf(seen)).toEqual({
      revision: expect.any(Number),
      origin: { kind: ORIGIN_KIND.SYSTEM, via: SYSTEM_VIA.TEARDOWN },
    });
    // Settled fan-out: the throwing consumer does not cut off the later one.
    expect(late).toHaveBeenCalledTimes(1);
    expect(() => operation.throwIfFailed()).toThrow("consumer failed");
  });
});
