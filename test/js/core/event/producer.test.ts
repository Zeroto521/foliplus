// test/js/core/event/producer.test.ts
// The control event producer: wire-name rules, payload safety, the core-owned
// origin and transaction settlement, exercised without a bus or a control.
import { describe, expect, it, vi } from "vitest";
import {
  EVENTS,
  EVENT_POLICY_KIND,
  ORIGIN_KIND,
  PROGRAMMATIC_VIA,
  ensureEvents,
} from "#core/event/index.js";

type Emitted = {
  event: string;
  payload: unknown;
  origin: { kind: string; via?: string };
};

const harness = (namespace = "probe.one", displayName = "ProbeControl") => {
  const map = { on: () => void 0, off: () => void 0 } as unknown as L.Map;
  const bus = ensureEvents(map);
  const emitted: Emitted[] = [];
  const originalPublish = bus.publish.bind(bus);
  const dispatch = originalPublish as (event: string, ...args: unknown[]) => void;
  vi.spyOn(bus, "publish").mockImplementation(((event: string, ...args: unknown[]) => {
    emitted.push({
      event,
      payload: args.length > 1 ? args[0] : undefined,
      origin: args[args.length - 1] as Emitted["origin"],
    });
    return dispatch(event, ...args);
  }) as typeof bus.publish);
  const registration = map.foliplus!.registerOwner(
    { namespace, displayName, provider: displayName },
    { events: true },
  );
  const producer = registration.events!;
  for (const [event, policy] of [
    [EVENTS.EXPORT_STARTED, EVENT_POLICY_KIND.NOTIFICATION],
    [EVENTS.EXPORT_FINISHED, EVENT_POLICY_KIND.TERMINAL],
    [EVENTS.CONTROL_OVERLAY_CLEAR, EVENT_POLICY_KIND.NOTIFICATION],
  ] as const) {
    producer.own(event, { kind: policy });
  }
  return { map, bus, registration, producer, emitted };
};

/** Produce a custom channel without augmenting the public map. */
const produceCustom = (
  producer: ReturnType<typeof harness>["producer"],
  channel: string,
  payload: unknown,
): void =>
  (producer.produce as (channel: string, payload: unknown) => void)(channel, payload);

const produceOperation = (
  operation: ReturnType<ReturnType<typeof harness>["producer"]["begin"]>,
  channel: string,
  payload: unknown,
): void =>
  (operation.produce as (channel: string, payload: unknown) => void)(channel, payload);

const thrownBy = (fn: () => void): unknown => {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error;
  }
};

describe("control event producer", () => {
  it("declares a channel and marks its wire name notification", () => {
    const { producer, bus } = harness();
    const seen: unknown[] = [];
    bus.on("probe.one:ready", (_payload, meta) => seen.push(meta?.origin));
    expect(producer.declare({ channel: "ready" })).toBe(true);
    produceCustom(producer, "ready", undefined);
    expect(seen).toEqual([{ kind: "programmatic", via: "self" }]);
  });

  it("emits component-owned events with the core origin and their payload", () => {
    const { producer, emitted } = harness();
    producer.produce(EVENTS.EXPORT_STARTED, { component: "ProbeControl" });
    producer.produce(EVENTS.CONTROL_OVERLAY_CLEAR);
    expect(emitted.map(item => item.event)).toEqual([
      EVENTS.EXPORT_STARTED,
      EVENTS.CONTROL_OVERLAY_CLEAR,
    ]);
    expect(emitted[0]?.payload).toEqual({ component: "ProbeControl" });
    expect(emitted[1]?.payload).toBeUndefined();
    for (const item of emitted) {
      expect(item.origin).toEqual({
        kind: ORIGIN_KIND.PROGRAMMATIC,
        via: PROGRAMMATIC_VIA.SELF,
      });
    }
  });

  it("rejects illegal channels and conflicting payload modes", () => {
    const { producer } = harness();
    expect(producer.declare({ channel: "Ready" })).toBe(false);
    expect(producer.declare({ channel: "a".repeat(49) })).toBe(false);
    expect(producer.declare({ channel: "ok", payload: "json" })).toBe(true);
    expect(producer.declare({ channel: "ok", payload: "json" })).toBe(true);
    expect(producer.declare({ channel: "ok", payload: "void" })).toBe(false);
  });

  it("fits the longest legal namespace and channel under the 128 wire cap", () => {
    const namespace = "a".repeat(64);
    const { producer } = harness(namespace);
    expect(producer.declare({ channel: "c".repeat(48) })).toBe(true);
  });

  it("throws on an undeclared channel", () => {
    const { producer } = harness();
    expect(() => produceCustom(producer, "nope", undefined)).toThrow(
      /\[EventProducer\].*was not declared/,
    );
  });

  it("enforces the payload arity of component-owned events", () => {
    const { producer } = harness();
    expect(() =>
      (producer.produce as (name: string, payload?: unknown) => void)(
        EVENTS.CONTROL_OVERLAY_CLEAR,
        { component: "Probe" },
      ),
    ).toThrow(/\[EventProducer\].*takes no payload/);
    expect(() =>
      (producer.produce as (name: string, payload?: unknown) => void)(
        EVENTS.EXPORT_STARTED,
      ),
    ).toThrow(/\[EventProducer\].*takes exactly one payload/);
  });

  it("validates and freezes component-owned payloads like declared channels", () => {
    const { producer, emitted } = harness();
    const input = { component: "ProbeControl" };
    producer.produce(EVENTS.EXPORT_STARTED, input);
    expect(emitted).toHaveLength(1);
    const payload = emitted[0]?.payload as typeof input;
    expect(payload).toEqual(input);
    expect(payload).not.toBe(input);
    expect(Object.isFrozen(payload)).toBe(true);
    expect(Object.isFrozen(input)).toBe(false);

    // The same JSON contract as a declared channel: no cycle, no function.
    const cyclic: Record<string, unknown> = { component: "ProbeControl" };
    cyclic.self = cyclic;
    (producer.produce as (name: string, payload: unknown) => void)(
      EVENTS.EXPORT_STARTED,
      cyclic,
    );
    (producer.produce as (name: string, payload: unknown) => void)(
      EVENTS.EXPORT_STARTED,
      { component: "ProbeControl", cb: () => 1 },
    );
    expect(emitted).toHaveLength(1);
  });

  it("enforces void/json arity on declared channels", () => {
    const { producer } = harness();
    producer.declare({ channel: "signal" });
    producer.declare({ channel: "data", payload: "json" });
    expect(() => produceCustom(producer, "signal", { unexpected: true })).toThrow(
      /\[EventProducer\].*is void/,
    );
    expect(() => (producer.produce as (channel: string) => void)("data")).toThrow(
      /\[EventProducer\].*exactly one payload/,
    );
  });

  it("rejects an unsafe payload without emitting", () => {
    const { producer, emitted } = harness();
    producer.declare({ channel: "data", payload: "json" });

    class Custom {}
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const unsafe = [
      undefined,
      () => 1,
      Symbol("s"),
      1n,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      new Custom(),
      new Map(),
      new Date(),
      cyclic,
      { __proto__: { polluted: true } },
      { nested: [1, , 3] },
    ];
    for (const value of unsafe) produceCustom(producer, "data", value);
    expect(emitted).toEqual([]);
  });

  it("rejects a payload over the caps", () => {
    const { producer, emitted } = harness();
    producer.declare({ channel: "data", payload: "json" });
    let deep: unknown = 1;
    for (let i = 0; i < 9; i += 1) deep = [deep];
    produceCustom(producer, "data", deep);
    produceCustom(producer, "data", { s: "x".repeat(100_001) });
    let deepObject: Record<string, unknown> = {};
    const root = deepObject;
    for (let i = 0; i < 9; i += 1) {
      deepObject.next = {};
      deepObject = deepObject.next as Record<string, unknown>;
    }
    produceCustom(producer, "data", root);
    produceCustom(
      producer,
      "data",
      Array.from({ length: 1001 }, () => 1),
    );
    expect(emitted).toEqual([]);
  });

  it("rejects forbidden own keys", () => {
    const { producer, emitted } = harness();
    producer.declare({ channel: "data", payload: "json" });
    produceCustom(producer, "data", JSON.parse('{"__proto__":{"polluted":true}}'));
    produceCustom(producer, "data", { constructor: 1 });
    expect(emitted).toEqual([]);
  });

  it("accepts -0 and measures strings in UTF-16 code units", () => {
    const { producer, emitted } = harness();
    producer.declare({ channel: "data", payload: "json" });
    produceCustom(producer, "data", { n: -0, s: "😀" });
    expect(emitted).toHaveLength(1);
    expect(Object.is((emitted[0]?.payload as { n: number }).n, -0)).toBe(false);
    expect((emitted[0]?.payload as { s: string }).s.length).toBe(2);
  });

  it("accepts a shared reference (a DAG) but still rejects a cycle", () => {
    const { producer, emitted } = harness();
    producer.declare({ channel: "data", payload: "json" });
    const shared = { x: 1 };
    produceCustom(producer, "data", { a: shared, b: shared });
    expect(emitted).toHaveLength(1);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    produceCustom(producer, "data", cyclic);
    expect(emitted).toHaveLength(1);
  });

  it("preserves a null prototype in the frozen copy", () => {
    const { producer, emitted } = harness();
    producer.declare({ channel: "data", payload: "json" });
    const input: Record<string, unknown> = Object.assign(Object.create(null), {
      a: 1,
    });
    produceCustom(producer, "data", input);
    expect(emitted).toHaveLength(1);
    const payload = emitted[0]?.payload as Record<string, unknown>;
    expect(Object.getPrototypeOf(payload)).toBeNull();
    expect(payload.a).toBe(1);
    expect(Object.isFrozen(payload)).toBe(true);
  });

  it("emits a frozen copy and leaves the caller's object alone", () => {
    const { producer, emitted } = harness();
    producer.declare({ channel: "data", payload: "json" });
    const input = { list: [1, { ok: true }], name: "x" };
    produceCustom(producer, "data", input);
    expect(emitted).toHaveLength(1);
    const payload = emitted[0]?.payload as typeof input;
    expect(payload).toEqual(input);
    expect(payload).not.toBe(input);
    expect(Object.isFrozen(payload)).toBe(true);
    expect(Object.isFrozen(payload.list)).toBe(true);
    expect(Object.isFrozen(input)).toBe(false);
    expect(Object.isFrozen(input.list)).toBe(false);
  });

  it("settles a transactional operation only after validation", () => {
    const { producer, emitted } = harness();
    producer.declare({ channel: "data", payload: "json" });
    const ok = producer.begin();
    produceOperation(ok, "data", { a: 1 });
    ok.produce(EVENTS.EXPORT_FINISHED, { component: "ProbeControl" });
    expect(emitted).toEqual([]);
    expect(ok.settle()).toEqual({ ok: true });
    expect(emitted.map(item => item.event)).toEqual([
      "probe.one:data",
      EVENTS.EXPORT_FINISHED,
    ]);
    const bad = producer.begin();
    produceOperation(bad, "data", Number.NaN);
    expect(bad.settle()).toMatchObject({ ok: false });
    expect(emitted).toHaveLength(2);
    const mixed = producer.begin();
    produceOperation(mixed, "data", Number.NaN);
    mixed.produce(EVENTS.EXPORT_STARTED);
    expect(mixed.settle()).toMatchObject({ ok: false });
  });

  it("settles an operation once and delivers nothing afterwards", () => {
    const { producer, emitted } = harness();
    const operation = producer.begin();
    operation.produce(EVENTS.EXPORT_STARTED, { component: "ProbeControl" });
    expect(operation.settle()).toEqual({ ok: true });
    // A second settle must not replay the queue.
    expect(operation.settle()).toEqual({ ok: true });
    expect(emitted).toHaveLength(1);

    // Produce after settle is a no-op: the operation is closed.
    operation.produce(EVENTS.EXPORT_STARTED, { component: "ProbeControl" });
    expect(operation.settle()).toEqual({ ok: true });
    expect(emitted).toHaveLength(1);
  });

  it("re-checks the owner at settle and drops the queued events after release", () => {
    const { producer, registration, emitted } = harness();
    const operation = producer.begin();
    operation.produce(EVENTS.EXPORT_STARTED, { component: "ProbeControl" });
    registration.release();
    expect(operation.settle()).toMatchObject({ ok: false });
    expect(emitted).toEqual([]);
  });

  it("wraps a terminal consumer failure once and preserves the cause", () => {
    const { producer, bus } = harness();
    bus.on(EVENTS.EXPORT_FINISHED, () => {
      throw new Error("after boom");
    });
    const operation = producer.begin();
    operation.produce(EVENTS.EXPORT_FINISHED, { component: "ProbeControl" });

    const outcome = operation.settle();

    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("expected a failed operation");
    const error = outcome.error as Error;
    expect(error.message).toMatch(/^\[EventProducer\].*after boom/);
    expect(error.message.match(/\[EventProducer\]/g)).toHaveLength(1);
    expect((error.cause as Error).message).toBe("after boom");
  });

  it("wraps a non-Error terminal failure", () => {
    const { producer, bus } = harness();
    const boom = { toString: () => "string boom" };
    bus.on(EVENTS.EXPORT_FINISHED, () => {
      throw boom;
    });
    const operation = producer.begin();
    operation.produce(EVENTS.EXPORT_FINISHED, { component: "ProbeControl" });
    const outcome = operation.settle();
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("expected a failed operation");
    const error = outcome.error as Error;
    expect(error.message).toMatch(/\[EventProducer\].*string boom/);
    expect(error.cause).toBe(boom);
  });

  it("ignores every call after release", () => {
    const { producer, registration } = harness();
    registration.release();
    expect(producer.declare({ channel: "late" })).toBe(false);
    expect(producer.own(EVENTS.EXPORT_FINISHED, { kind: "terminal" })).toBe(false);
    producer.produce(EVENTS.CONTROL_OVERLAY_CLEAR);
    produceCustom(producer, "late", undefined);
    const operation = producer.begin();
    produceOperation(operation, "late", undefined);
    expect(operation.settle()).toMatchObject({ ok: false });
  });

  it("refuses core-owned names and unclaimed component events", () => {
    const { producer } = harness();
    expect(() =>
      (producer.produce as (name: string, payload: unknown) => void)(
        EVENTS.LAYER_SHOWN_CHANGED,
        { id: "x", kind: "custom" },
      ),
    ).toThrow(/\[EventProducer\].*core-owned or not claimed/);
    expect(() =>
      producer.own(EVENTS.LAYER_SHOWN_CHANGED as never, { kind: "terminal" }),
    ).toThrow(/\[EventProducer\].*core-owned/);
  });

  it("claims idempotently and refuses a second owner", () => {
    const { map, producer } = harness();
    expect(producer.own(EVENTS.EXPORT_FINISHED, { kind: "terminal" })).toBe(true);
    const other = map.foliplus!.registerOwner(
      { namespace: "probe.two", displayName: "Other" },
      { events: true },
    ).events!;
    expect(() => other.own(EVENTS.EXPORT_FINISHED, { kind: "terminal" })).toThrow(
      /\[EventProducer\].*already claimed by owner "probe.one", not "probe.two"/,
    );
  });
});

describe("public map registration", () => {
  const bareMap = (): L.Map =>
    ({ on: () => void 0, off: () => void 0 }) as unknown as L.Map;

  it("registers a third-party owner through map.foliplus without BaseControl", () => {
    const map = bareMap();
    ensureEvents(map);
    const registration = map.foliplus!.registerOwner(
      {
        namespace: "com.acme.foliplus-heatmap",
        displayName: "Acme Heatmap",
        provider: "acme-heatmap",
      },
      { events: true },
    );
    const producer = registration.events!;
    expect(producer.declare({ channel: "ready", payload: "json" })).toBe(true);
    const seen: Array<{ payload: unknown; origin: unknown }> = [];
    map.foliplus!.events.on(
      "com.acme.foliplus-heatmap:ready",
      (payload: unknown, meta?: { origin?: unknown }) =>
        seen.push({ payload, origin: meta?.origin }),
    );

    producer.produce("ready", { value: 1 });

    expect(seen).toEqual([
      {
        payload: { value: 1 },
        origin: { kind: "programmatic", via: "self" },
      },
    ]);
    registration.release();
    expect(producer.active).toBe(false);
  });

  it("rejects the reserved root at the public boundary", () => {
    const map = bareMap();
    ensureEvents(map);
    expect(() => map.foliplus!.registerOwner({ namespace: "foliplus.evil" })).toThrow(
      /\[ControlIdentity\].*reserved/,
    );
  });

  it("treats a declared custom event as a notification", () => {
    const map = bareMap();
    ensureEvents(map);
    const registration = map.foliplus!.registerOwner(
      { namespace: "com.acme.probe", displayName: "Acme Probe" },
      { events: true },
    );
    const producer = registration.events!;
    expect(producer.declare({ channel: "boom" })).toBe(true);
    map.foliplus!.events.on("com.acme.probe:boom", () => {
      throw new Error("subscriber boom");
    });

    expect(thrownBy(() => producer.produce("boom"))).toBeUndefined();
    registration.release();
  });

  it("upgrades an already-subscribed custom event from terminal to notification", () => {
    const map = bareMap();
    ensureEvents(map);
    const registration = map.foliplus!.registerOwner(
      { namespace: "com.acme.late", displayName: "Acme Late" },
      { events: true },
    );
    const producer = registration.events!;
    map.foliplus!.events.on("com.acme.late:ready", () => {
      throw new Error("late boom");
    });

    expect(producer.declare({ channel: "ready" })).toBe(true);
    expect(thrownBy(() => producer.produce("ready"))).toBeUndefined();
    registration.release();
  });

  it("can register an owner without the event capability", () => {
    const map = bareMap();
    ensureEvents(map);
    const registration = map.foliplus!.registerOwner(
      { namespace: "com.acme.future" },
      { events: false },
    );
    expect(registration.events).toBeUndefined();
    registration.release();
  });

  it("shares identity across instances and deactivates each producer on release", () => {
    const map = bareMap();
    ensureEvents(map);
    const descriptor = {
      namespace: "com.acme.multi",
      displayName: "Acme Multi",
      provider: "acme-multi",
    };
    const first = map.foliplus!.registerOwner(descriptor, { events: true });
    const second = map.foliplus!.registerOwner(descriptor, { events: true });
    expect(second.identity).toBe(first.identity);

    first.release();
    expect(first.events!.active).toBe(false);
    expect(second.events!.active).toBe(true);
    const oldId = second.identity.ownerId;
    second.release();
    expect(second.events!.active).toBe(false);

    const fresh = map.foliplus!.registerOwner(descriptor, { events: true });
    expect(fresh.identity.ownerId).toBeGreaterThan(oldId);
    fresh.release();
  });

  it("shares a component-event claim across owner instances", () => {
    const map = bareMap();
    ensureEvents(map);
    const descriptor = { namespace: "com.acme.claims", displayName: "Acme Claims" };
    const first = map.foliplus!.registerOwner(descriptor, { events: true });
    const second = map.foliplus!.registerOwner(descriptor, { events: true });
    map.foliplus!.events.on(EVENTS.EXPORT_FINISHED, () => void 0);
    const policy = { kind: "terminal" } as const;
    first.events!.own(EVENTS.EXPORT_FINISHED, policy);
    second.events!.own(EVENTS.EXPORT_FINISHED, policy);

    first.release();
    expect(second.events!.active).toBe(true);
    second.release();
  });

  it("releases a claim after the bus was cleared on map unload", () => {
    const map = bareMap();
    const bus = ensureEvents(map);
    const registration = map.foliplus!.registerOwner(
      { namespace: "com.acme.unload", displayName: "Acme Unload" },
      { events: true },
    );
    registration.events!.own(EVENTS.EXPORT_FINISHED, { kind: "terminal" });
    bus.clear();

    registration.release();

    expect(registration.events!.active).toBe(false);
  });

  it("isolates contracts across maps with the same namespace", () => {
    const firstMap = bareMap();
    const secondMap = bareMap();
    ensureEvents(firstMap);
    ensureEvents(secondMap);
    const descriptor = { namespace: "com.acme.same", displayName: "Acme Same" };
    const first = firstMap.foliplus!.registerOwner(descriptor, { events: true });
    const second = secondMap.foliplus!.registerOwner(descriptor, { events: true });
    expect(first.events!.declare({ channel: "data", payload: "json" })).toBe(true);
    expect(second.events!.declare({ channel: "data", payload: "json" })).toBe(true);
    const seen: unknown[] = [];
    secondMap.foliplus!.events.on("com.acme.same:data", (payload?: unknown) =>
      seen.push(payload),
    );

    first.events!.produce("data", { from: "first" });
    expect(seen).toEqual([]);
    second.events!.produce("data", { from: "second" });
    expect(seen).toEqual([{ from: "second" }]);
    first.release();
    expect(second.events!.active).toBe(true);
    second.release();
  });
});
