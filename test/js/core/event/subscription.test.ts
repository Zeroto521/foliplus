import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS, ensureEvents, subscribe } from "#core/event/index.js";

// subscribe is the channel-agnostic primitive: filter by ids or a predicate,
// merge everything that lands in the same animation frame into one delivery,
// and hand back an idempotent unsubscribe. These tests read the bus's own
// listenerCount to prove the subscription is a view over it.

type UnloadMap = {
  on: (event: string, fn: () => void) => void;
  off: (event: string, fn: () => void) => void;
  fireUnload: () => void;
};

const makeMap = (): UnloadMap => {
  const unload: Array<() => void> = [];
  return {
    on: (event, fn) => {
      if (event === "unload") unload.push(fn);
    },
    off: (event, fn) => {
      if (event !== "unload") return;
      const idx = unload.indexOf(fn);
      if (idx >= 0) unload.splice(idx, 1);
    },
    fireUnload: () => {
      for (const fn of [...unload]) fn();
    },
  };
};

const layerChange = (id: string, kind = "vector") => ({
  id,
  kind: kind as "vector",
});

/** Let the stubbed frame run (rAF is a 0ms timeout in these tests). */
const nextFrame = () => new Promise<void>(resolve => setTimeout(resolve, 20));

describe("subscribe batch revision", () => {
  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => setTimeout(cb, 0));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("hands a merged batch the revision of each key's latest payload", async () => {
    const map = makeMap();
    const handler = vi.fn();
    subscribe(
      map as never,
      {
        events: [EVENTS.LAYER_SHOWN_CHANGED],
        // Equivalent to the retired preset's idOf(payload): only a string id
        // can be a member of the set; undefined is never included.
        match: payload => ["a", "b"].includes(payload.id),
      },
      handler,
    );
    const bus = ensureEvents(map as never);

    bus.emit(EVENTS.LAYER_SHOWN_CHANGED, layerChange("a"));
    bus.emit(EVENTS.LAYER_SHOWN_CHANGED, layerChange("a"));
    bus.emit(EVENTS.LAYER_SHOWN_CHANGED, layerChange("b"));
    await nextFrame();

    expect(handler).toHaveBeenCalledTimes(1);
    const batch = handler.mock.calls[0][0];
    expect(batch).toHaveLength(2);
    const revisions = batch.map(
      (d: { meta?: { revision: number } }) => d.meta!.revision,
    );
    // The two `a` emits collapse to the second one; `b` is the third dispatch.
    expect(revisions).toEqual([2, 3]);
    // The consumer contract is `delivery.revision > last applied revision`, not
    // equality: another dispatch may land between an emit and the flush, so the
    // newest stamp in the batch is at most the bus's current revision.
    expect(revisions[0]).toBeLessThan(revisions[1]);
    expect(Math.max(...revisions)).toBeLessThanOrEqual(bus.revision);
  });
});

describe("subscribe", () => {
  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => setTimeout(cb, 0));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("merges a non-layer event (MODE_CHANGE) into one delivery of the latest payload", async () => {
    const map = makeMap();
    const handler = vi.fn();
    subscribe(map as never, { events: [EVENTS.MODE_CHANGE] }, handler);

    const bus = ensureEvents(map as never);
    bus.publish(EVENTS.MODE_CHANGE, { component: "MeasureControl", mode: "distance" });
    bus.publish(EVENTS.MODE_CHANGE, { component: "MeasureControl", mode: "polygon" });
    await nextFrame();

    expect(handler).toHaveBeenCalledTimes(1);
    const batch = handler.mock.calls[0][0];
    expect(batch).toHaveLength(1);
    expect(batch[0].event).toBe(EVENTS.MODE_CHANGE);
    // No id on this payload: the key is the event alone, so the latest wins.
    expect(batch[0].payload).toEqual({
      component: "MeasureControl",
      mode: "polygon",
    });
  });

  it("merges a payload without an id per event, not per id", async () => {
    const map = makeMap();
    const handler = vi.fn();
    subscribe(map as never, { events: [EVENTS.EXPORT_STARTED] }, handler);

    const bus = ensureEvents(map as never);
    bus.publish(EVENTS.EXPORT_STARTED, { component: "ExportControl" });
    bus.publish(EVENTS.EXPORT_STARTED, { component: "LayerControl" });
    await nextFrame();

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0][0]).toHaveLength(1);
    expect(handler.mock.calls[0][0][0].payload).toEqual({
      component: "LayerControl",
    });
  });

  it("keeps payloads that carry a string id apart on the same event", async () => {
    const map = makeMap();
    const handler = vi.fn();
    subscribe(map as never, { events: [EVENTS.LAYER_STYLE_CHANGED] }, handler);

    const bus = ensureEvents(map as never);
    bus.publish(EVENTS.LAYER_STYLE_CHANGED, { id: "a" });
    bus.publish(EVENTS.LAYER_STYLE_CHANGED, { id: "b" });
    await nextFrame();

    expect(handler.mock.calls[0][0]).toHaveLength(2);
  });

  it("passes the event to the selector's match predicate", async () => {
    const map = makeMap();
    const handler = vi.fn();
    const seen: string[] = [];
    subscribe(
      map as never,
      {
        events: [EVENTS.LAYER_SHOWN_CHANGED, EVENTS.MODE_CHANGE],
        match: (_payload, event) => {
          seen.push(event);
          return event === EVENTS.MODE_CHANGE;
        },
      },
      handler,
    );

    const bus = ensureEvents(map as never);
    bus.publish(EVENTS.LAYER_SHOWN_CHANGED, layerChange("a"));
    bus.publish(EVENTS.MODE_CHANGE, { component: "MeasureControl", mode: "distance" });
    await nextFrame();

    expect(seen).toEqual([EVENTS.LAYER_SHOWN_CHANGED, EVENTS.MODE_CHANGE]);
    expect(handler.mock.calls[0][0]).toHaveLength(1);
    expect(handler.mock.calls[0][0][0].event).toBe(EVENTS.MODE_CHANGE);
  });
  it("tags each delivery with its event across a multi-event subscription", async () => {
    const map = makeMap();
    const handler = vi.fn();
    subscribe(
      map as never,
      { events: [EVENTS.LAYER_SHOWN_CHANGED, EVENTS.LAYER_VISIBILITY_INTENT_CHANGED] },
      handler,
    );

    const bus = ensureEvents(map as never);
    bus.emit(EVENTS.LAYER_SHOWN_CHANGED, layerChange("a"));
    bus.emit(EVENTS.LAYER_VISIBILITY_INTENT_CHANGED, {
      ...layerChange("a"),
      intent: { visible: false },
    });
    await nextFrame();

    expect(handler).toHaveBeenCalledTimes(1);
    const batch = handler.mock.calls[0][0];
    expect(batch).toHaveLength(2);
    expect(batch.map((d: { event: string }) => d.event)).toEqual([
      EVENTS.LAYER_SHOWN_CHANGED,
      EVENTS.LAYER_VISIBILITY_INTENT_CHANGED,
    ]);
  });

  it("unsubscribes idempotently and drops the bus listeners", async () => {
    const map = makeMap();
    const handler = vi.fn();
    const stop = subscribe(
      map as never,
      { events: [EVENTS.LAYER_SHOWN_CHANGED] },
      handler,
    );
    const bus = ensureEvents(map as never);
    expect(bus.listenerCount).toBe(1);

    stop();
    stop();
    expect(bus.listenerCount).toBe(0);

    bus.emit(EVENTS.LAYER_SHOWN_CHANGED, layerChange("a"));
    await nextFrame();
    expect(handler).not.toHaveBeenCalled();
  });

  it("cancels a frame that was already scheduled when unsubscribed", async () => {
    const map = makeMap();
    const handler = vi.fn();
    const stop = subscribe(
      map as never,
      { events: [EVENTS.LAYER_SHOWN_CHANGED] },
      handler,
    );
    const bus = ensureEvents(map as never);

    bus.emit(EVENTS.LAYER_SHOWN_CHANGED, layerChange("a"));
    stop();
    await nextFrame();
    expect(handler).not.toHaveBeenCalled();
  });

  it("stops delivering once the map unloads", async () => {
    const map = makeMap();
    const handler = vi.fn();
    subscribe(map as never, { events: [EVENTS.LAYER_SHOWN_CHANGED] }, handler);
    const bus = ensureEvents(map as never);

    bus.emit(EVENTS.LAYER_SHOWN_CHANGED, layerChange("a"));
    await nextFrame();
    expect(handler).toHaveBeenCalledTimes(1);

    map.fireUnload();
    bus.emit(EVENTS.LAYER_SHOWN_CHANGED, layerChange("a"));
    await nextFrame();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(bus.listenerCount).toBe(0);
  });

  it("works with a bare stub map that has no on/off hooks", async () => {
    const map = {} as never;
    const handler = vi.fn();
    const stop = subscribe(map, { events: [EVENTS.LAYER_SHOWN_CHANGED] }, handler);

    const bus = ensureEvents(map);
    bus.emit(EVENTS.LAYER_SHOWN_CHANGED, layerChange("a"));
    await nextFrame();

    expect(handler).toHaveBeenCalledTimes(1);
    // No map.off on this carrier: teardown must still drop the bus listeners.
    stop();
    expect(bus.listenerCount).toBe(0);
  });

  it("ignores a snapshot delivery that arrives after teardown", async () => {
    const map = makeMap();
    const bus = ensureEvents(map as never);
    const handler = vi.fn();
    const held: { stop?: () => void } = {};

    // A sibling subscriber (internal phase runs first) tears the layer
    // subscription down while this round is still walking the bus snapshot;
    // the captured listener must notice and stop.
    bus.on(EVENTS.LAYER_SHOWN_CHANGED, () => held.stop?.(), "internal");
    held.stop = subscribe(
      map as never,
      { events: [EVENTS.LAYER_SHOWN_CHANGED] },
      handler,
    );

    bus.emit(EVENTS.LAYER_SHOWN_CHANGED, layerChange("a"));
    await nextFrame();

    expect(handler).not.toHaveBeenCalled();
  });
});
