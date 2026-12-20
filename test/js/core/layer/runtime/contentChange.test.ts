// test/js/core/layer/runtime/contentChange — one content fact, one revision,
// one terminal event; reentrant reports queue instead of nesting.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS, ensureEvents } from "#core/event/index.js";
import {
  contentChangeOf,
  ensureLayerAPI,
  layerKeyOf,
  revisionStore,
} from "#core/layer/index.js";

const makeMap = (): L.Map =>
  ({
    on: vi.fn(),
    off: vi.fn(),
    getContainer: () => ({ id: "content-map" }),
    addLayer: vi.fn(),
    removeLayer: vi.fn(),
    hasLayer: vi.fn(() => false),
    eachLayer: vi.fn(),
    getSize: () => ({ x: 800, y: 600 }),
    latLngToContainerPoint: () => ({ x: 0, y: 0 }),
  }) as unknown as L.Map;

describe("ContentChangeChannel", () => {
  beforeEach(() => revisionStore.clear());

  it("bumps once and publishes once with the core origin", () => {
    const map = makeMap();
    const bus = ensureEvents(map);
    const handler = vi.fn();
    bus.on(EVENTS.LAYER_ITEM_CONTENT_CHANGE, handler);

    contentChangeOf(map).notify("a");

    expect(revisionStore.get(layerKeyOf("a"), map)).toBe(1);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(
      { id: "a" },
      {
        origin: { kind: "programmatic", via: "self" },
        revision: expect.any(Number),
      },
    );
  });

  it("keeps revisions isolated per map", () => {
    const first = makeMap();
    const second = makeMap();
    contentChangeOf(first).notify("a");
    contentChangeOf(first).notify("a");
    contentChangeOf(second).notify("a");
    expect(contentChangeOf(first).revisionOf("a")).toBe(2);
    expect(contentChangeOf(second).revisionOf("a")).toBe(1);
  });

  it("runs the invalidator before the event", () => {
    const map = makeMap();
    const order: string[] = [];
    const channel = contentChangeOf(map);
    channel.onInvalidate(id => order.push(`invalidate:${id}`));
    ensureEvents(map).on(EVENTS.LAYER_ITEM_CONTENT_CHANGE, ({ id }) =>
      order.push(`event:${id}`),
    );

    channel.notify("a");

    expect(order).toEqual(["invalidate:a", "event:a"]);
  });

  it("queues reentrant reports, coalescing the same id", () => {
    const map = makeMap();
    const order: string[] = [];
    const channel = contentChangeOf(map);
    let reentered = false;
    ensureEvents(map).on(EVENTS.LAYER_ITEM_CONTENT_CHANGE, ({ id }) => {
      order.push(`event:${id}`);
      if (reentered) return;
      reentered = true;
      channel.notify("b");
      channel.notify("a");
    });

    channel.notify("a");

    expect(order).toEqual(["event:a", "event:b"]);
    expect(channel.revisionOf("a")).toBe(1);
    expect(channel.revisionOf("b")).toBe(1);
  });

  it("restores the fallback when the mounted hook unbinds", () => {
    const map = makeMap();
    const hook = vi.fn();
    const fallback = vi.fn();
    const channel = contentChangeOf(map);
    channel.setFallbackInvalidator(fallback);
    const unbind = channel.onInvalidate(hook);

    channel.notify("a");
    unbind();
    channel.notify("b");

    expect(hook).toHaveBeenCalledTimes(1);
    expect(hook).toHaveBeenCalledWith("a");
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(fallback).toHaveBeenCalledWith("b");
  });

  it("does not bump or publish when the invalidator throws", () => {
    const map = makeMap();
    const bus = ensureEvents(map);
    const handler = vi.fn();
    bus.on(EVENTS.LAYER_ITEM_CONTENT_CHANGE, handler);
    contentChangeOf(map).onInvalidate(() => {
      throw new Error("invalidate boom");
    });

    expect(() => contentChangeOf(map).notify("a")).toThrow("invalidate boom");
    expect(handler).not.toHaveBeenCalled();
    expect(revisionStore.get(layerKeyOf("a"), map)).toBe(0);
  });

  it("uses the fallback invalidator and finishes the queue after a failure", () => {
    const map = makeMap();
    const order: string[] = [];
    const channel = contentChangeOf(map);
    channel.setFallbackInvalidator(id => order.push(`fallback:${id}`));
    const unbind = channel.onInvalidate(id => order.push(`hook:${id}`));
    unbind();
    ensureEvents(map).on(EVENTS.LAYER_ITEM_CONTENT_CHANGE, ({ id }) => {
      order.push(`event:${id}`);
      if (id === "a") {
        channel.notify("b");
        throw new Error("dispatch boom");
      }
    });

    expect(() => channel.notify("a")).toThrow("dispatch boom");

    expect(order).toEqual(["fallback:a", "event:a", "fallback:b", "event:b"]);
    expect(channel.revisionOf("a")).toBe(1);
    expect(channel.revisionOf("b")).toBe(1);
  });

  it("ignores empty and unknown ids on the standalone LayerAPI", () => {
    const map = makeMap();
    const bus = ensureEvents(map);
    const handler = vi.fn();
    bus.on(EVENTS.LAYER_ITEM_CONTENT_CHANGE, handler);
    const api = ensureLayerAPI(map);

    api.dataChanged("");
    api.dataChanged("ghost");

    expect(handler).not.toHaveBeenCalled();
    expect(revisionStore.get(layerKeyOf("ghost"), map)).toBe(0);
  });

  it("reports a registered standalone layer through the public API", () => {
    const map = makeMap();
    const bus = ensureEvents(map);
    const handler = vi.fn();
    bus.on(EVENTS.LAYER_ITEM_CONTENT_CHANGE, handler);
    const api = ensureLayerAPI(map);
    const layers = api.createLayers({ id: "known", name: "Known", panes: [] });
    layers.register();

    api.dataChanged("known");

    expect(handler).toHaveBeenCalledTimes(1);
    expect(revisionStore.get(layerKeyOf("known"), map)).toBe(1);
    layers.unregister();
  });
});
