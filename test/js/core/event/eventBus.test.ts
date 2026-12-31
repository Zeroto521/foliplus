import { asDouble } from "#test/fixture.js";
import * as RealLeaflet from "leaflet";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EVENTS,
  EVENT_POLICY,
  EVENT_POLICY_KIND,
  EventBus,
  type EventSubscriptionAPI,
  SettledOperation,
  ensureEvents,
} from "#core/event/index.js";

/** Genuine maps for the ensureEvents cases: the entry points take a full
 *  L.Map, so run them on a real instance. Containers detach per case (a
 *  genuine map's remove() reaches for handler DOM jsdom never built). */
const liveContainers: HTMLElement[] = [];
const makeMap = (): RealLeaflet.Map => {
  const el = document.createElement("div");
  Object.defineProperties(el, {
    clientWidth: { value: 800, configurable: true },
    clientHeight: { value: 600, configurable: true },
  });
  el.getBoundingClientRect = () =>
    ({
      width: 800,
      height: 600,
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 800,
      bottom: 600,
      toJSON: () => ({}),
    }) as DOMRect;
  document.body.appendChild(el);
  liveContainers.push(el);
  return RealLeaflet.map(el, {
    zoomAnimation: false,
    fadeAnimation: false,
    markerZoomAnimation: false,
  }).setView([0, 0], 2);
};
afterEach(() => {
  for (const el of liveContainers.splice(0)) el.remove();
});

/** Total in-flight supersede tokens across every event entry (token-leak
 *  checks). Tokens now live per event, so the leak surface is the union of
 *  every entry's in-flight map. */
const supersedingSize = (bus: EventBus): number => {
  const entries = asDouble<{ entries: Map<string, { inFlight: Map<string, object> }> }>(
    bus,
  ).entries;
  let n = 0;
  for (const entry of entries.values()) n += entry.inFlight.size;
  return n;
};

describe("EventBus", () => {
  it("subscribes and receives emitted events", () => {
    const bus = new EventBus();
    const handler = vi.fn();
    bus.on("evt", handler);
    bus.emit("evt", 1);
    expect(handler).toHaveBeenCalledWith(1, { revision: 1 });
  });

  it("rejects an omitted payload on a data-bearing event (typed emit contract)", () => {
    // Compile-time contract for the typed emit overload: a data-bearing event
    // cannot be emitted without its payload. The rest-tuple form
    // (`...args: EventPayloadMap[K] extends void ? [] : [payload]`) is what
    // makes this a real error rather than a soft fallthrough — a separate
    // `emit<K>(event: K): void` overload would accept every K, silently
    // dropping the payload requirement. `@ts-expect-error` fails the build if
    // the hole ever comes back.
    const bus = new EventBus();
    // @ts-expect-error a data-bearing event's payload is required
    bus.emit(EVENTS.LAYER_RETIRED);
    // @ts-expect-error LAYER_SHOWN_CHANGED's payload is required
    bus.emit(EVENTS.LAYER_SHOWN_CHANGED);
    // A void-payload event takes no argument — this line MUST compile.
    // CONTROL_OVERLAY_CLEAR is a notification, so its only legal no-payload arm is publish.
    bus.publish(EVENTS.CONTROL_OVERLAY_CLEAR);
  });

  it("off removes a specific handler", () => {
    const bus = new EventBus();
    const a = vi.fn();
    const b = vi.fn();
    bus.on("evt", a);
    bus.on("evt", b);
    bus.off("evt", a);
    bus.emit("evt");
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
  });

  it("on returns an unsubscribe function", () => {
    const bus = new EventBus();
    const handler = vi.fn();
    const unsubscribe = bus.on("evt", handler);
    unsubscribe();
    bus.emit("evt");
    expect(handler).not.toHaveBeenCalled();
  });

  it("handlers may subscribe/unsubscribe during emit (copy-before-iterate)", () => {
    const bus = new EventBus();
    const seen: number[] = [];
    const late = vi.fn(() => seen.push(2));
    const early = vi.fn(() => {
      seen.push(1);
      bus.on("evt", late); // added during emit — must NOT fire this round
    });
    bus.on("evt", early);
    bus.emit("evt");
    expect(seen).toEqual([1]);
    bus.emit("evt");
    expect(seen).toEqual([1, 1, 2]); // late fires from the second emit
  });

  it("clear removes all listeners", () => {
    const bus = new EventBus();
    const a = vi.fn();
    const b = vi.fn();
    bus.on("x", a);
    bus.on("y", b);
    bus.clear();
    bus.emit("x");
    bus.emit("y");
    expect(a).not.toHaveBeenCalled();
    expect(b).not.toHaveBeenCalled();
    expect(bus.eventCount).toBe(0);
  });

  it("binds a claim and its release to the owner namespace", () => {
    // The claim records who holds it (namespace + runtime id). A release from a
    // different namespace is a no-op, and a second namespace cannot take a held
    // claim over.
    const bus = new EventBus();
    const policy = { kind: EVENT_POLICY_KIND.TERMINAL };
    const first = { ownerId: 1, namespace: "acme.one" };
    const second = { ownerId: 2, namespace: "acme.two" };
    expect(bus.claimEvent(EVENTS.EXPORT_FINISHED, policy, first)).toEqual({
      ok: true,
    });
    bus.unclaimEvent(EVENTS.EXPORT_FINISHED, second);
    expect(bus.claimEvent(EVENTS.EXPORT_FINISHED, policy, second)).toEqual({
      ok: false,
      holder: first,
    });
    bus.unclaimEvent(EVENTS.EXPORT_FINISHED, first);
    expect(bus.claimEvent(EVENTS.EXPORT_FINISHED, policy, second)).toEqual({
      ok: true,
    });
    bus.unclaimEvent(EVENTS.EXPORT_FINISHED, second);
  });

  it("emitSuperseding stops an in-flight delivery a newer write supersedes", () => {
    // The first handler rewrites the value synchronously inside its own
    // delivery. The fresh round delivers to everyone, and the *older* round —
    // still walking its handlers when the rewrite happened — stops at the
    // reentry point: the handler behind it never receives a value the rewrite
    // has already replaced.
    const bus = new EventBus();
    const key = "layer-a";
    const seen: string[] = [];
    const value = (payload: unknown): string => (payload as { value: string }).value;
    bus.on("evt", payload => {
      if (value(payload) === "old") bus.emitSuperseding("evt", key, { value: "new" });
    });
    bus.on("evt", payload => {
      seen.push(value(payload));
    });

    bus.emitSuperseding("evt", key, { value: "old" });

    // The fresh round delivers to everyone; the stale "old" never reaches the
    // second handler — a plain emit would have delivered ["old", "new"].
    expect(seen).toEqual(["new"]);
  });

  it("emitSuperseding delivers normally without a superseding rewrite", () => {
    const bus = new EventBus();
    const seen: string[] = [];
    const value = (payload: unknown): string => (payload as { value: string }).value;
    bus.on("evt", payload => {
      seen.push(value(payload));
    });
    bus.on("evt", payload => {
      seen.push(value(payload));
    });
    bus.emitSuperseding("evt", "layer-a", { value: "v" });
    expect(seen).toEqual(["v", "v"]);
  });

  it("emitSuperseding is a no-op when nobody listens", () => {
    const bus = new EventBus();
    expect(() =>
      bus.emitSuperseding("silent", "layer-a", { value: "v" }),
    ).not.toThrow();
    // And an event with listeners stays untouched by the silent key.
    const seen: string[] = [];
    bus.on("evt", payload => {
      seen.push((payload as { value: string }).value);
    });
    bus.emitSuperseding("silent", "layer-a", { value: "v" });
    expect(seen).toEqual([]);
  });

  it("a throwing handler does not strand the supersede token", () => {
    // Exceptions propagate to the emitter by contract; the token the delivery
    // held must still be released, or every (event, id) that ever threw would
    // grow the map forever.
    const bus = new EventBus();
    bus.on("evt", () => {
      throw new Error("consumer boom");
    });
    expect(() => bus.emitSuperseding("evt", "layer-a", { value: "v" })).toThrow(
      "consumer boom",
    );
    expect(supersedingSize(bus)).toBe(0);
  });

  it("the outer finally leaves the inner supersede token to its owner", () => {
    // The first handler rewrites the value mid-delivery. The outer delivery
    // stops at the reentry point and its finally must NOT delete the inner's
    // token — the inner owns it and clears it when it finishes.
    const bus = new EventBus();
    const key = "layer-a";
    bus.on("evt", payload => {
      if ((payload as { value: string }).value === "old") {
        bus.emitSuperseding("evt", key, { value: "new" });
      }
    });
    bus.emitSuperseding("evt", key, { value: "old" });
    expect(supersedingSize(bus)).toBe(0);
  });

  it("emitSupersedingSettled keeps delivering after a throwing handler", () => {
    // A state broadcast has independent consumers and none of them owns the
    // others. The first one throws; the rest still see the round, and the
    // first failure comes back to the emitter for it to raise after its own
    // fan-out. A plain emit would have stopped at the throw and taken the
    // notification from every consumer behind it.
    const bus = new EventBus();
    const first = new Error("first boom");
    const second = new Error("second boom");
    const delivered: string[] = [];
    bus.on("evt", () => {
      throw first;
    });
    bus.on("evt", () => {
      throw second;
    });
    bus.on("evt", () => {
      delivered.push("last");
    });

    const failure = bus.emitSupersedingSettled("evt", "layer-a", { value: "v" });

    expect(failure?.error).toBe(first); // first failure, not an aggregate
    expect(delivered).toEqual(["last"]);
  });

  it("emitSupersedingSettled returns undefined when every handler succeeds", () => {
    const bus = new EventBus();
    const seen: string[] = [];
    bus.on("evt", payload => {
      seen.push((payload as { value: string }).value);
    });
    expect(
      bus.emitSupersedingSettled("evt", "layer-a", { value: "v" }),
    ).toBeUndefined();
    expect(seen).toEqual(["v"]);
  });

  it("emitSupersedingSettled distinguishes a thrown undefined from success", () => {
    // `throw undefined` is legal JS. A bare `unknown` return would read it as
    // "nothing failed"; the failure wrapper keeps the two cases apart.
    const bus = new EventBus();
    // Through an `unknown` binding: the throw itself is the point, and the
    // lint rule against literal throws would otherwise hide the case.
    const thrown: unknown = undefined;
    bus.on("evt", () => {
      throw thrown;
    });
    const failure = bus.emitSupersedingSettled("evt", "layer-a", { value: "v" });
    expect(failure).toBeDefined();
    expect(failure?.error).toBeUndefined();
  });

  it("emitSupersedingSettled is a no-op when nobody listens", () => {
    const bus = new EventBus();
    expect(
      bus.emitSupersedingSettled("silent", "layer-a", { value: "v" }),
    ).toBeUndefined();
    expect(supersedingSize(bus)).toBe(0);
  });

  it("a newer round stops an older settled delivery", () => {
    const bus = new EventBus();
    const key = "layer-a";
    const seen: string[] = [];
    const value = (payload: unknown): string => (payload as { value: string }).value;
    bus.on("evt", payload => {
      if (value(payload) === "old") {
        bus.emitSupersedingSettled("evt", key, { value: "new" });
      }
    });
    bus.on("evt", payload => {
      seen.push(value(payload));
    });

    bus.emitSupersedingSettled("evt", key, { value: "old" });

    // The stale "old" never reaches the second handler; the correction own
    // round is the only one it sees.
    expect(seen).toEqual(["new"]);
  });

  it("a settled round returns a failure it observed before being superseded", () => {
    // Superseding stops delivery; it does not un-throw what already threw.
    // The handler that raised did raise, and its round is the only one that
    // saw it — dropping the failure because a later handler corrected the
    // value would hide the consumer bug behind an unrelated write.
    const bus = new EventBus();
    const key = "layer-a";
    const boom = new Error("boom");
    const seen: string[] = [];
    const value = (payload: unknown): string => (payload as { value: string }).value;
    bus.on("evt", payload => {
      if (value(payload) !== "old") return;
      bus.emitSupersedingSettled("evt", key, { value: "new" });
      throw boom;
    });
    bus.on("evt", payload => {
      seen.push(value(payload));
    });

    const failure = bus.emitSupersedingSettled("evt", key, { value: "old" });

    expect(failure?.error).toBe(boom);
    expect(seen).toEqual(["new"]);
  });

  it("a throwing settled handler does not strand the supersede token", () => {
    const bus = new EventBus();
    bus.on("evt", () => {
      throw new Error("consumer boom");
    });
    bus.emitSupersedingSettled("evt", "layer-a", { value: "v" });
    expect(supersedingSize(bus)).toBe(0);
  });

  it("clear during a settled delivery stops the handlers behind it", () => {
    // clear() takes the in-flight token with it, so the snapshot still in the
    // loop cannot deliver the rest of the round on a bus that was torn down.
    const bus = new EventBus();
    const later = vi.fn();
    bus.on("evt", () => bus.clear());
    bus.on("evt", later);

    expect(
      bus.emitSupersedingSettled("evt", "layer-a", { value: "v" }),
    ).toBeUndefined();
    expect(later).not.toHaveBeenCalled();
    expect(supersedingSize(bus)).toBe(0);
  });

  it("emitSettled keeps delivering after a throwing handler and returns the first failure", () => {
    const bus = new EventBus();
    const first = new Error("first boom");
    const delivered: string[] = [];
    bus.on("evt", () => {
      throw first;
    });
    bus.on("evt", () => {
      delivered.push("last");
    });

    const failure = bus.emitSettled("evt", { value: "v" });

    expect(failure?.error).toBe(first);
    expect(delivered).toEqual(["last"]);
  });

  it("emitSettled stops after clear()", () => {
    const bus = new EventBus();
    const later = vi.fn();
    bus.on("evt", () => bus.clear());
    bus.on("evt", later);

    expect(bus.emitSettled("evt", { value: "v" })).toBeUndefined();
    expect(later).not.toHaveBeenCalled();
  });

  it("SettledOperation finishes every queued event before raising the first failure", () => {
    const bus = new EventBus();
    const seen: string[] = [];
    bus.on("first", () => {
      throw new Error("first boom");
    });
    bus.on("second", payload => {
      seen.push((payload as { id: string }).id);
    });

    const operation = new SettledOperation(bus);
    operation.emit("first", { id: "a", kind: "vector" as const });
    operation.emit("second", { id: "b" });

    // Both events were attempted; the failure surfaces only at the boundary.
    expect(seen).toEqual(["b"]);
    expect(() => operation.throwIfFailed()).toThrow("first boom");
  });

  it("SettledOperation absorbs a batch failure into the same boundary", () => {
    const operation = new SettledOperation(new EventBus());
    const boom = new Error("batch boom");
    operation.absorb({ error: boom });
    operation.absorb({ error: new Error("second boom") });
    expect(() => operation.throwIfFailed()).toThrow("batch boom");
  });

  it("clear releases listeners and any supersede tokens", () => {
    const bus = new EventBus();
    // Simulate a delivery interrupted mid-flight (a handler that threw would
    // now release its own token, so park one directly for the clear test).
    const entries = asDouble<{
      entries: Map<string, { inFlight: Map<string, object> }>;
    }>(bus).entries;
    bus.on("evt", vi.fn());
    entries.get("evt")!.inFlight.set("layer-a", {});
    bus.clear();
    expect(bus.eventCount).toBe(0);
    expect(supersedingSize(bus)).toBe(0);
  });

  it("eventCount tracks the number of events with listeners", () => {
    const bus = new EventBus();
    bus.on("a", vi.fn());
    bus.on("b", vi.fn());
    expect(bus.eventCount).toBe(2);
    bus.off("a", vi.fn()); // unknown handler — no change
    expect(bus.eventCount).toBe(2);
  });

  it("internal listeners run before external ones regardless of subscription order", () => {
    // A third party subscribing early must never read half-cleared state
    // before the owner handled the event.
    const bus = new EventBus();
    const seen: string[] = [];
    bus.on("evt", () => seen.push("external"));
    bus.on("evt", () => seen.push("internal-1"), "internal");
    bus.on("evt", () => seen.push("internal-2"), "internal");
    bus.emit("evt");
    expect(seen).toEqual(["internal-1", "internal-2", "external"]);
  });

  it("duplicate subscriptions collapse to one", () => {
    const bus = new EventBus();
    const handler = vi.fn();
    const u1 = bus.on("evt", handler);
    const u2 = bus.on("evt", handler);
    bus.emit("evt");
    expect(handler).toHaveBeenCalledTimes(1);
    u1();
    u2();
    bus.emit("evt");
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("notification failures are reported to the per-map onError hook", () => {
    const onError = vi.fn();
    const map = { foliplus: { onError } };
    const bus = new EventBus(map);
    bus.on(EVENTS.MODE_CHANGED, () => {
      throw new Error("mode boom");
    });

    expect(() =>
      bus.publish(EVENTS.MODE_CHANGED, {
        component: "MeasureControl",
        mode: "distance",
      }),
    ).not.toThrow();

    expect(onError).toHaveBeenCalledWith(EVENTS.MODE_CHANGED, expect.any(Error));
  });

  it("a throwing onError hook cannot take the bus down", () => {
    const map = {
      foliplus: {
        onError: vi.fn(() => {
          throw new Error("hook boom");
        }),
      },
    };
    const bus = new EventBus(map);
    bus.on(EVENTS.MODE_CHANGED, () => {
      throw new Error("mode boom");
    });

    expect(() =>
      bus.publish(EVENTS.MODE_CHANGED, {
        component: "MeasureControl",
        mode: "distance",
      }),
    ).not.toThrow();
  });

  it("resolves a notification policy after the entry is removed mid-delivery", () => {
    // A subscriber that unsubscribes itself (the only listener, so the entry
    // is dropped) and then throws must still be resolved by the *declared*
    // policy — consumeByPolicy falls back to the table, not to a stale entry.
    const bus = new EventBus();
    let unsubscribe: () => void = () => {};
    unsubscribe = bus.on(EVENTS.MODE_CHANGED, () => {
      unsubscribe();
      throw new Error("mode boom");
    });

    expect(() =>
      bus.publish(EVENTS.MODE_CHANGED, {
        component: "MeasureControl",
        mode: "distance",
      }),
    ).not.toThrow();
  });

  it("SettledOperation cannot bypass a notification policy", () => {
    // The same event must never get two exception contracts: publishing
    // MODE_CHANGED through an operation logs it, it does not raise it.
    const bus = new EventBus();
    bus.on(EVENTS.MODE_CHANGED, () => {
      throw new Error("mode boom");
    });
    const operation = new SettledOperation(bus);
    operation.emit(EVENTS.MODE_CHANGED, {
      component: "MeasureControl",
      mode: "distance",
    });
    expect(() => operation.throwIfFailed()).not.toThrow();
  });

  it("emit rejects a notification event (fail-fast is the wrong contract)", () => {
    const bus = new EventBus();
    bus.on(EVENTS.MODE_CHANGED, vi.fn());
    expect(() =>
      bus.emit(EVENTS.MODE_CHANGED, { component: "MeasureControl", mode: "distance" }),
    ).toThrow(/notification/);
  });

  it("emitSuperseding rejects a notification event", () => {
    const bus = new EventBus();
    bus.on(EVENTS.MODE_CHANGED, vi.fn());
    expect(() =>
      bus.emitSuperseding(EVENTS.MODE_CHANGED, "layer-a", {
        component: "MeasureControl",
        mode: "distance",
      }),
    ).toThrow(/notification/);
  });

  it("absorb resolves by policy when the event is given", () => {
    const bus = new EventBus();
    // Notification event -> consumed, not raised.
    const notification = new SettledOperation(bus);
    notification.absorb({ error: new Error("n") }, EVENTS.MODE_CHANGED);
    expect(() => notification.throwIfFailed()).not.toThrow();
    // Terminal event -> kept and raised.
    const terminal = new SettledOperation(bus);
    terminal.absorb({ error: new Error("t") }, EVENTS.LAYER_SHOWN_CHANGED);
    expect(() => terminal.throwIfFailed()).toThrow("t");
    // No event -> kept unconditionally (the projection contract).
    const bare = new SettledOperation(bus);
    bare.absorb({ error: new Error("x") });
    expect(() => bare.throwIfFailed()).toThrow("x");
  });

  it("re-on with a different phase upgrades the registration", () => {
    const bus = new EventBus();
    const seen: string[] = [];
    const fn = () => seen.push("fn");
    bus.on("evt", () => seen.push("ext"));
    bus.on("evt", fn, "external");
    bus.on("evt", fn, "internal"); // upgrade — must not stay behind the observer
    bus.emit("evt");
    expect(seen).toEqual(["fn", "ext"]);
  });

  it("a void event carries no payload (the void contract)", () => {
    // The no-payload rest-arg branch of every emit variant: an unregistered
    // terminal event name covers the mechanics; the one typed void event left
    // (CONTROL_OVERLAY_CLEAR) is a notification, so only publish is legal for it.
    const bus = new EventBus();
    const voidName = "test:void";
    const handlers = [vi.fn(), vi.fn(), vi.fn()];
    bus.on(voidName, handlers[0]);
    bus.on(voidName, handlers[1], "external");
    bus.on(voidName, handlers[2], "external");
    const typedVoid = vi.fn();
    bus.on(EVENTS.CONTROL_OVERLAY_CLEAR, typedVoid, "external");
    bus.emit(voidName);
    bus.emitSuperseding(voidName, "clear");
    bus.emitSettled(voidName);
    bus.emitSupersedingSettled(voidName, "clear");
    bus.publish(EVENTS.CONTROL_OVERLAY_CLEAR);
    handlers.forEach(h => {
      expect(h).toHaveBeenCalledTimes(4);
      h.mock.calls.forEach((call, round) => {
        expect(call[0]).toBeUndefined();
        expect(call[1]).toEqual({ revision: round + 1 });
      });
    });
    expect(typedVoid).toHaveBeenCalledTimes(1);
    expect(typedVoid.mock.calls[0][0]).toBeUndefined();
  });

  it("a terminal payload event keeps its payload in every settled variant", () => {
    // The former void+terminal split is now two contracts: LAYER_RETIRED
    // proves the terminal fail-fast path still delivers its payload whole.
    const bus = new EventBus();
    const handlers = [vi.fn(), vi.fn(), vi.fn()];
    bus.on(EVENTS.LAYER_RETIRED, handlers[0]);
    bus.on(EVENTS.LAYER_RETIRED, handlers[1], "external");
    bus.on(EVENTS.LAYER_RETIRED, handlers[2], "external");
    bus.emit(EVENTS.LAYER_RETIRED, { id: "a" });
    bus.emitSuperseding(EVENTS.LAYER_RETIRED, "a", { id: "a" });
    bus.emitSettled(EVENTS.LAYER_RETIRED, { id: "a" });
    handlers.forEach(h => {
      expect(h).toHaveBeenCalledTimes(3);
      h.mock.calls.forEach(call => expect(call[0]).toEqual({ id: "a" }));
    });
  });

  it("a payload-only emit (no origin) leaves the origin slot empty", () => {
    // The origin branch of every emit variant when only the payload is
    // given: the delivery meta carries no origin.
    const bus = new EventBus();
    const seen: unknown[] = [];
    const readOrigin = (_payload: unknown, meta?: { origin?: unknown }) =>
      seen.push(meta?.origin);
    bus.on("evt", readOrigin);
    bus.on("evt", readOrigin, "external");
    bus.emit("evt", 1);
    bus.emitSuperseding("evt", "layer-a", 1);
    bus.emitSettled("evt", 1);
    bus.emitSupersedingSettled("evt", "layer-a", 1);
    bus.publish("evt", 1);
    expect(seen).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it("a void event carries its origin in the meta when one is given", () => {
    // The void+origin arm: a void event's single rest arg is read as the
    // origin (there is no payload slot to fill). CONTROL_OVERLAY_CLEAR is a
    // notification, so publish is its legal dispatcher for this arm.
    const bus = new EventBus();
    const seen: unknown[] = [];
    const readMeta = (_payload: unknown, meta?: { origin?: unknown }) =>
      seen.push(meta?.origin);
    const origin = { kind: "intent", via: "panel" } as const;
    bus.on(EVENTS.CONTROL_OVERLAY_CLEAR, readMeta);
    bus.on(
      EVENTS.CONTROL_OVERLAY_CLEAR,
      (_payload: unknown, meta?: { origin?: unknown }) => readMeta(_payload, meta),
      "external",
    );
    bus.publish(EVENTS.CONTROL_OVERLAY_CLEAR, origin);
    expect(seen).toEqual([origin, origin]);
  });

  it("a data-bearing emit without an origin leaves the origin slot empty in every variant", () => {
    // The data-bearing + no-origin arm across all five emit variants: the
    // origin resolution falls through to `undefined` because only the
    // payload is on the rest tuple. Custom event names bypass the policy
    // gate (unregistered events carry no policy), so a single bus drives
    // every variant without tripping the notification fail-fast.
    const bus = new EventBus();
    const seen: unknown[] = [];
    const readMeta = (_payload: unknown, meta?: { origin?: unknown }) =>
      seen.push(meta?.origin);
    for (let i = 0; i < 5; i++) bus.on("evt", readMeta, "external");
    bus.emit("evt", { n: 1 });
    bus.emitSuperseding("evt", "layer-a", { n: 1 });
    bus.emitSettled("evt", { n: 1 });
    bus.emitSupersedingSettled("evt", "layer-a", { n: 1 });
    bus.publish("evt", { n: 1 });
    expect(seen).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it("a data-bearing emit with an origin names it in the meta across every variant", () => {
    // The data-bearing + origin arm: the origin rides after the payload as
    // the second rest arg, so the delivery meta names who initiated the
    // change. Every variant reads that slot; none can drop it silently.
    const bus = new EventBus();
    const seen: unknown[] = [];
    const readMeta = (_payload: unknown, meta?: { origin?: unknown }) =>
      seen.push(meta?.origin);
    for (let i = 0; i < 5; i++) {
      bus.on(EVENTS.LAYER_SHOWN_CHANGED, readMeta, "external");
    }
    const origin = { kind: "intent", via: "panel" } as const;
    bus.emit(EVENTS.LAYER_SHOWN_CHANGED, { id: "a", kind: "vector" as const }, origin);
    bus.emitSuperseding(
      EVENTS.LAYER_SHOWN_CHANGED,
      "a",
      { id: "a", kind: "vector" as const },
      origin,
    );
    bus.emitSettled(
      EVENTS.LAYER_SHOWN_CHANGED,
      { id: "a", kind: "vector" as const },
      origin,
    );
    bus.emitSupersedingSettled(
      EVENTS.LAYER_SHOWN_CHANGED,
      "a",
      { id: "a", kind: "vector" as const },
      origin,
    );
    bus.publish(
      EVENTS.LAYER_SHOWN_CHANGED,
      { id: "a", kind: "vector" as const },
      origin,
    );
    expect(seen).toEqual([origin, origin, origin, origin, origin]);
  });

  it("a data-bearing emit with no arguments leaves both slots empty", () => {
    // The `args.length === 0` arm of a data-bearing event: an out-of-tree
    // producer that emits with no rest args at all cannot strand the delivery
    // — the payload and origin both fall through to `undefined`. The typed
    // emit contract rejects this at compile time, so the test casts to the
    // rest-tuple form to pin the runtime behavior.
    const bus = new EventBus();
    const seen: unknown[] = [];
    const readBoth = (payload: unknown, meta?: { origin?: unknown }) =>
      seen.push([payload, meta?.origin]);
    for (let i = 0; i < 4; i++) {
      bus.on(EVENTS.LAYER_SHOWN_CHANGED, readBoth, "external");
    }
    // Bind each method to the bus so the cast to a bare function shape does
    // not drop the receiver — the cast is only about the rest-tuple contract.
    const noArgs = bus.emit.bind(bus) as (event: string) => void;
    noArgs(EVENTS.LAYER_SHOWN_CHANGED);
    const noArgsSuperseding = bus.emitSuperseding.bind(bus) as (
      event: string,
      key: string,
    ) => void;
    noArgsSuperseding(EVENTS.LAYER_SHOWN_CHANGED, "a");
    const noArgsSettled = bus.emitSettled.bind(bus) as (event: string) => void;
    noArgsSettled(EVENTS.LAYER_SHOWN_CHANGED);
    // The emitSupersedingSettled no-args arm on an unregistered event: the
    // supersede key is the only arg, so the payload slot stays empty.
    const noArgsVoidSuperseding = bus.emitSupersedingSettled.bind(bus) as (
      event: string,
      key: string,
    ) => void;
    const voidSeen: unknown[] = [];
    bus.on(
      "test:void",
      (payload: unknown, meta?: { origin?: unknown }) =>
        voidSeen.push([payload, meta?.origin]),
      "external",
    );
    noArgsVoidSuperseding("test:void", "rebuild");
    expect(voidSeen).toEqual([[undefined, undefined]]);
    const noArgsPublish = bus.publish.bind(bus) as (event: string) => void;
    noArgsPublish(EVENTS.LAYER_SHOWN_CHANGED);
    expect(seen).toEqual([
      [undefined, undefined],
      [undefined, undefined],
      [undefined, undefined],
      [undefined, undefined],
    ]);
  });

  it("publish raises the first failure of a terminal event", () => {
    // The resolveByPolicy throw arm: a terminal event that a handler fails
    // collects the first failure through the collect dispatch, and publish
    // raises it once the fan-out is done.
    const bus = new EventBus();
    bus.on(EVENTS.LAYER_SHOWN_CHANGED, () => {
      throw new Error("terminal boom");
    });
    expect(() =>
      bus.publish(EVENTS.LAYER_SHOWN_CHANGED, { id: "a", kind: "vector" as const }),
    ).toThrow("terminal boom");
  });

  it("reads an inherited Object.prototype name as the default terminal policy", () => {
    // Event names are external input (a plugin may subscribe/publish any
    // string). The static policy table is a plain object, so an unguarded read
    // answers `constructor`/`__proto__` with an Object.prototype member
    // instead of an EventPolicy.
    const bus = new EventBus();
    const policyOf = asDouble<{ policyOf(event: string): { kind: string } }>(
      bus,
    ).policyOf.bind(bus);
    for (const name of ["constructor", "__proto__", "toString", "valueOf"]) {
      expect(policyOf(name), name).toEqual({ kind: EVENT_POLICY_KIND.TERMINAL });
    }
    // Own entries keep the policy the table declares.
    expect(policyOf(EVENTS.MODE_CHANGED)).toEqual({
      kind: EVENT_POLICY_KIND.NOTIFICATION,
    });
    expect(policyOf(EVENTS.LAYER_SHOWN_CHANGED)).toEqual({
      kind: EVENT_POLICY_KIND.TERMINAL,
    });
  });

  it("listenerCount counts every listener across events", () => {
    const bus = new EventBus();
    bus.on("a", vi.fn());
    bus.on("a", vi.fn());
    bus.on("b", vi.fn());
    expect(bus.listenerCount).toBe(3);
    expect(bus.eventCount).toBe(2);
  });
});

it("hasListeners reports a watched channel and clears with its last listener", () => {
  const bus = new EventBus();
  const handler = vi.fn();
  expect(bus.hasListeners(EVENTS.LAYER_VIEW_CHANGED)).toBe(false);
  const off = bus.on(EVENTS.LAYER_VIEW_CHANGED, handler);
  expect(bus.hasListeners(EVENTS.LAYER_VIEW_CHANGED)).toBe(true);
  off();
  expect(bus.hasListeners(EVENTS.LAYER_VIEW_CHANGED)).toBe(false);
});

describe("event constants", () => {
  it("declares a static policy only for core-owned events", () => {
    const declared = new Set<(typeof EVENTS)[keyof typeof EVENTS]>(
      Object.keys(EVENT_POLICY) as (typeof EVENTS)[keyof typeof EVENTS][],
    );
    const all = new Set(Object.values(EVENTS));
    for (const name of declared) {
      expect(all.has(name)).toBe(true);
    }
    expect(declared.has(EVENTS.EXPORT_STARTED)).toBe(false);
    expect(declared.has(EVENTS.EXPORT_FINISHED)).toBe(false);
    expect(declared.has(EVENTS.CONTROL_OVERLAY_CLEAR)).toBe(false);
    expect(declared.size).toBeLessThan(all.size);
  });

  it("all constants are distinct non-empty strings", () => {
    expect(typeof EVENTS.LAYER_SHOWN_CHANGED).toBe("string");
    expect(typeof EVENTS.LAYER_RETIRED).toBe("string");
    expect(typeof EVENTS.MODE_CHANGED).toBe("string");
    expect([
      EVENTS.LAYER_SHOWN_CHANGED,
      EVENTS.LAYER_RETIRED,
      EVENTS.MODE_CHANGED,
    ]).toEqual(
      expect.arrayContaining([
        expect.any(String),
        expect.any(String),
        expect.any(String),
      ]),
    );
    expect(
      new Set([EVENTS.LAYER_SHOWN_CHANGED, EVENTS.LAYER_RETIRED, EVENTS.MODE_CHANGED]),
    ).toHaveLength(3);
  });

  it("keeps the CONTROL_OVERLAY_CLEAR wire name stable", () => {
    // Only CONTROL_OVERLAY_CLEAR is a downstream wire contract — external consumers
    // subscribe by literal. The other EVENTS names are internal semantic
    // channels with no literal-stability promise. Renaming this one would
    // break consumers silently; this pin is the only thing that makes it loud.
    expect(EVENTS.CONTROL_OVERLAY_CLEAR).toBe("foliplus:control:overlay-clear");
  });
});

describe("delivery revision", () => {
  it("stamps a monotonic revision per delivery and costs nothing without listeners", () => {
    const bus = new EventBus();
    expect(bus.revision).toBe(0);

    // No listener: no delivery, so no bump (the zero-cost requirement).
    bus.emit("evt", 1);
    bus.publish("evt", 1);
    expect(bus.revision).toBe(0);

    const seen: Array<number | undefined> = [];
    bus.on("evt", (_payload: unknown, meta?: { revision: number }) =>
      seen.push(meta?.revision),
    );
    bus.emit("evt", 1);
    bus.emitSuperseding("evt", "layer-a", 2);
    bus.emitSettled("evt", 3);
    bus.emitSupersedingSettled("evt", "layer-a", 4);
    bus.publish("evt", 5);

    expect(seen).toEqual([1, 2, 3, 4, 5]);
    expect(bus.revision).toBe(5);
  });

  it("keeps counting across clear() — the stamp is monotonic per bus", () => {
    const bus = new EventBus();
    const seen: number[] = [];
    const read = (_p: unknown, meta?: { revision: number }) =>
      seen.push(meta?.revision as number);
    bus.on("evt", read);
    bus.emit("evt", 1);
    bus.clear();
    bus.on("evt", read);
    bus.emit("evt", 2);
    expect(seen).toEqual([1, 2]);
  });

  it("logs once when a handler re-enters the bus more than three levels deep", () => {
    // The reentrancy rule is a comment, not a prohibition; the one guard is a
    // warning so a handler that synchronously emits terminal events is visible
    // instead of silently nesting. Warned once per bus, not per nested round.
    const bus = new EventBus();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      let depth = 0;
      bus.on("evt", () => {
        if (depth++ < 4) bus.emit("evt");
      });
      bus.emit("evt");
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain("nested more than 3 deep");
    } finally {
      warn.mockRestore();
    }
  });
  it("does not bump the revision after a subscription is torn down", () => {
    // The zero-cost claim must hold across the whole entry lifecycle, not only
    // for a channel that was never watched: `off` deletes an entry once its
    // last listener leaves, so a later emit finds no entry and bumps nothing.
    // If that deletion ever changes, this assertion is what notices.
    const bus = new EventBus();
    const seen: number[] = [];
    const handler = (_p: unknown, meta?: { revision: number }) =>
      seen.push(meta?.revision as number);
    bus.on("evt", handler);
    bus.emit("evt", 1);
    expect(seen).toEqual([1]);

    bus.off("evt", handler);
    expect(bus.eventCount).toBe(0);
    bus.emit("evt", 2);

    expect(seen).toEqual([1]);
    expect(bus.revision).toBe(1);
  });
  it("treats every void payload contract as void at runtime", () => {
    // The runtime mirror of the type map: if a name here were missing from
    // VOID_EVENTS, the origin argument would arrive in the payload slot and
    // the meta would lose it — exactly the drift `resolveOrigin` depends on.
    const bus = new EventBus();
    const origin = { kind: "system" } as const;
    const voidEvents = [
      EVENTS.CONTROL_OVERLAY_CLEAR,
      EVENTS.CONTROL_OVERLAY_CLEAR,
    ] as const;
    for (const event of voidEvents) {
      const handler = vi.fn();
      bus.on(event, handler);
      bus.emitSettled(event, origin);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler.mock.calls[0][0]).toBeUndefined();
      expect(handler.mock.calls[0][1]).toEqual({
        revision: expect.any(Number),
        origin,
      });
    }
  });
});
describe("ensureEvents", () => {
  it("attaches a read-only facade to map.foliplus.events and is idempotent", () => {
    const map = makeMap();
    const e1 = ensureEvents(map);
    const f1 = map.foliplus!.events;
    expect(f1).not.toBe(e1);
    const e2 = ensureEvents(map);
    expect(e2).toBe(e1);
    expect(map.foliplus!.events).toBe(f1);
  });

  it("is per-map — separate maps get separate buses", () => {
    const mapA = makeMap();
    const mapB = makeMap();
    expect(ensureEvents(mapA)).not.toBe(ensureEvents(mapB));
  });

  it("keeps the original bus across repeat calls", () => {
    const map = makeMap();
    const a = ensureEvents(map);
    const facade = map.foliplus!.events;
    ensureEvents(map);
    expect(ensureEvents(map)).toBe(a);
    expect(map.foliplus!.events).toBe(facade);
  });

  it("preserves sibling namespace members already installed by other factories", () => {
    const map = makeMap();
    ensureEvents(map);
    // A sibling factory's member, installed after the seed: a later
    // ensureEvents must leave it untouched.
    const siblingHintSet = vi.fn();
    map.foliplus!.hint = { set: siblingHintSet, clear: vi.fn(), registerIcon: vi.fn() };
    ensureEvents(map);
    expect(map.foliplus!.hint.set).toBe(siblingHintSet);
    expect(map.foliplus!.events).toBeDefined();
  });

  it("clears the bus when the map unloads", () => {
    const map = makeMap();
    const bus = ensureEvents(map);
    const handler = vi.fn();
    bus.on("evt", handler);
    map.fire("unload");

    bus.emit("evt");
    expect(handler).not.toHaveBeenCalled();
  });

  it("mounts a read-only subscription facade separately from the internal bus", () => {
    const map = makeMap();
    // The mounted namespace is the public subscription face: subscribe/remove
    // and diagnostics only. Producers reach the internal bus via ensureEvents.
    const bus = ensureEvents(map);
    const facade = map.foliplus!.events;
    expect(facade).not.toBe(bus);
    expect(Object.isFrozen(facade)).toBe(true);
    for (const write of ["emit", "publish", "clear", "consumeByPolicy"]) {
      expect(write in facade, `facade must not expose ${write}`).toBe(false);
    }
    // No mounted member may accept a third argument: the internal listener
    // phase is the owner slot and lives on the internal EventBus only.
    for (const [name, member] of Object.entries(facade)) {
      if (typeof member === "function") {
        expect(member.length, `${name} must not accept a phase`).toBeLessThanOrEqual(2);
      }
    }
    const seen: unknown[] = [];
    const off = facade.on(EVENTS.MODE_CHANGED, (p: unknown) => seen.push(p));
    bus.publish(EVENTS.MODE_CHANGED, {
      component: "MeasureControl",
      mode: "distance",
    });
    expect(seen).toEqual([{ component: "MeasureControl", mode: "distance" }]);
    expect(facade.hasListeners(EVENTS.MODE_CHANGED)).toBe(true);
    expect(facade.off(EVENTS.MODE_CHANGED, () => {})).toBe(false);
    expect(typeof facade.revision).toBe("number");
    expect(facade.eventCount).toBeGreaterThan(0);
    expect(facade.listenerCount).toBeGreaterThan(0);
    expect(facade.off(EVENTS.MODE_CHANGED, () => {})).toBe(false);
    off();
    expect(facade.hasListeners(EVENTS.MODE_CHANGED)).toBe(false);
  });

  it("keeps the internal listener phase off the public facade", () => {
    const map = makeMap();
    const bus = ensureEvents(map);
    // `L.Map` is loose in tests, so pin the facade type explicitly: the
    // suppression below is only meaningful against the real interface.
    const facade: EventSubscriptionAPI = map.foliplus!.events;
    const order: string[] = [];
    // @ts-expect-error the facade has no phase: "internal" is the owner slot
    facade.on(EVENTS.MODE_CHANGED, () => order.push("facade"), "internal");
    bus.on(EVENTS.MODE_CHANGED, () => order.push("owner"), "internal");
    bus.publish(EVENTS.MODE_CHANGED, {
      component: "MeasureControl",
      mode: "distance",
    });
    // The owner's internal handler runs first even though the facade
    // subscribed earlier: a third party cannot buy the owner slot.
    expect(order).toEqual(["owner", "facade"]);
  });
});
