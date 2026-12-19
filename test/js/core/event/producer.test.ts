// test/js/core/event/producer.test.ts
// The control event producer: owner identity, wire-name rules, payload safety
// and lifecycle, all exercised without a bus or a control.
import { describe, expect, it } from "vitest";
import {
  EVENTS,
  ORIGIN_KIND,
  PROGRAMMATIC_VIA,
  createProducer,
  identityRegistryOf,
} from "#core/event/index.js";

type Producer = ReturnType<typeof createProducer>;
type Operation = ReturnType<Producer["begin"]>;

/** Produce a custom channel without augmenting the public map. */
const produceCustom = (producer: Producer, channel: string, payload: unknown): void =>
  (producer.produce as (channel: string, payload: unknown) => void)(channel, payload);

const produceOperation = (
  operation: Operation,
  channel: string,
  payload: unknown,
): void =>
  (operation.produce as (channel: string, payload: unknown) => void)(channel, payload);

type Emitted = {
  event: string;
  payload: unknown;
  origin: { kind: string; via?: string };
};

const harness = (namespace = "probe", ctor = "ProbeControl") => {
  const registry = identityRegistryOf({} as never);
  const emitted: Emitted[] = [];
  const entry = registry.register(namespace, ctor);
  const producer = createProducer(
    (event, payload, origin) => emitted.push({ event, payload, origin }),
    registry,
    entry,
  );
  return { registry, entry, producer, emitted };
};

describe("control event identity", () => {
  it("accepts the documented namespace shapes", () => {
    for (const namespace of ["ab", "a-b", "a1", "x".repeat(32)]) {
      const registry = identityRegistryOf({} as never);
      expect(registry.register(namespace, "A").identity.ownerId).toBe(1);
    }
  });

  it.each([
    ["upper case", "Probe"],
    ["colon", "a:b"],
    ["dot", "a.b"],
    ["leading digit", "1a"],
    ["too short", "a"],
    ["too long", "a".repeat(33)],
    ["reserved", "foliplus"],
    ["reserved mixed case", "Foliplus"],
    ["underscore", "a_b"],
  ])("rejects a namespace: %s", (_why, namespace) => {
    expect(() => identityRegistryOf({} as never).register(namespace, "A")).toThrow(
      /namespace/,
    );
  });

  it("allocates monotonic owner ids and never reuses them", () => {
    const registry = identityRegistryOf({} as never);
    const first = registry.register("one", "A");
    const second = registry.register("two", "B");
    expect(first.identity.ownerId).toBe(1);
    expect(second.identity.ownerId).toBe(2);
    registry.release("one", first.identity.ownerId);
    expect(registry.currentOwner("one")).toBeUndefined();
    expect(registry.lastOwner("one")).toBe(1);
    const reused = registry.register("one", "A");
    expect(reused.identity.ownerId).toBe(3);
  });

  it("shares one entry across instances of the same type and refuses another type", () => {
    const registry = identityRegistryOf({} as never);
    const first = registry.register("probe", "A");
    const second = registry.register("probe", "A");
    expect(second.identity.ownerId).toBe(first.identity.ownerId);
    expect(() => registry.register("probe", "B")).toThrow(/already owned by A, not B/);
    registry.release("probe", first.identity.ownerId);
    expect(registry.currentOwner("probe")).toBe(first.identity.ownerId);
    registry.release("probe", second.identity.ownerId);
    expect(registry.currentOwner("probe")).toBeUndefined();
  });
});

describe("control event producer", () => {
  it("declares channels and emits component-owned events with the core origin", () => {
    const { producer, emitted } = harness();
    expect(producer.declare({ channel: "ready" })).toBe(true);
    produceCustom(producer, "ready", undefined);
    producer.produce(EVENTS.BEFORE_EXPORT);
    expect(emitted.map(item => item.event)).toEqual([
      "probe:ready",
      EVENTS.BEFORE_EXPORT,
    ]);
    expect(emitted[0]?.origin).toEqual({
      kind: ORIGIN_KIND.PROGRAMMATIC,
      via: PROGRAMMATIC_VIA.SELF,
    });
  });

  it("rejects illegal channels and conflicts with the shared contract", () => {
    const { producer } = harness();
    expect(producer.declare({ channel: "Ready" })).toBe(false);
    expect(producer.declare({ channel: "a".repeat(49) })).toBe(false);
    expect(producer.declare({ channel: "ok", payload: "json" })).toBe(true);
    expect(producer.declare({ channel: "ok", payload: "json" })).toBe(true);
    expect(producer.declare({ channel: "ok", payload: "void" })).toBe(false);
  });

  it("throws on an undeclared channel", () => {
    const { producer } = harness();
    expect(() => produceCustom(producer, "nope", undefined)).toThrow(
      /was not declared/,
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
    produceCustom(
      producer,
      "data",
      Array.from({ length: 1001 }, () => 1),
    );
    expect(emitted).toEqual([]);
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
    ok.produce(EVENTS.AFTER_EXPORT);
    expect(emitted).toEqual([]);
    expect(ok.settle()).toEqual({ ok: true });
    expect(emitted.map(item => item.event)).toEqual([
      "probe:data",
      EVENTS.AFTER_EXPORT,
    ]);
    const bad = producer.begin();
    produceOperation(bad, "data", Number.NaN);
    expect(bad.settle()).toMatchObject({ ok: false });
    expect(emitted).toHaveLength(2);
  });

  it("goes inactive on release: no declaration, no emission", () => {
    const { registry, entry, producer, emitted } = harness();
    producer.declare({ channel: "ready" });
    registry.release("probe", entry.identity.ownerId);
    expect(producer.active).toBe(false);
    expect(producer.declare({ channel: "late" })).toBe(false);
    produceCustom(producer, "ready", undefined);
    producer.produce(EVENTS.BEFORE_EXPORT);
    expect(emitted).toEqual([]);
    const operation = producer.begin();
    produceOperation(operation, "ready", undefined);
    expect(operation.settle()).toMatchObject({ ok: false });
    expect(emitted).toEqual([]);
    expect(producer.identity.namespace).toBe("probe");
    expect(producer).toBeDefined();
  });
});
