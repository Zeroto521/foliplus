// test/js/core/event/producer.test.ts
// The control event producer: wire-name rules, payload safety, the core-owned
// origin and transaction settlement, exercised without a bus or a control.
import { describe, expect, it } from "vitest";
import { EVENTS, ORIGIN_KIND, PROGRAMMATIC_VIA } from "#core/event/index.js";
import { createOwnerRegistration } from "#core/event/producer.js";
import { identityRegistryOf } from "#core/lifecycle/controlIdentity.js";

type Emitted = {
  event: string;
  payload: unknown;
  origin: { kind: string; via?: string };
};

const harness = (namespace = "probe.one", displayName = "ProbeControl") => {
  const map = {} as L.Map;
  const emitted: Emitted[] = [];
  const policies: string[] = [];
  const registration = createOwnerRegistration(
    identityRegistryOf(map),
    {
      emit: (event, payload, origin) => emitted.push({ event, payload, origin }),
      declarePolicy: event => policies.push(event),
    },
    { namespace, displayName, provider: displayName },
  );
  const producer = registration.events!;
  return { map, registration, producer, emitted, policies };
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

describe("control event producer", () => {
  it("declares a channel and marks its wire name notification", () => {
    const { producer, policies } = harness();
    expect(producer.declare({ channel: "ready" })).toBe(true);
    expect(policies).toEqual(["probe.one:ready"]);
  });

  it("emits component-owned events with the core origin and their payload", () => {
    const { producer, emitted } = harness();
    producer.produce(EVENTS.BEFORE_EXPORT, { component: "ProbeControl" });
    producer.produce(EVENTS.LAYER_OVERLAY_CLEAR);
    expect(emitted.map(item => item.event)).toEqual([
      EVENTS.BEFORE_EXPORT,
      EVENTS.LAYER_OVERLAY_CLEAR,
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
      /was not declared/,
    );
  });

  it("enforces the payload arity of component-owned events", () => {
    const { producer } = harness();
    expect(() =>
      (
        producer.produce as (name: string, payload?: unknown) => void
      )(EVENTS.LAYER_OVERLAY_CLEAR, { component: "Probe" }),
    ).toThrow(/takes no payload/);
    expect(() =>
      (producer.produce as (name: string, payload?: unknown) => void)(
        EVENTS.BEFORE_EXPORT,
      ),
    ).toThrow(/takes exactly one payload/);
  });

  it("enforces void/json arity on declared channels", () => {
    const { producer } = harness();
    producer.declare({ channel: "signal" });
    producer.declare({ channel: "data", payload: "json" });
    expect(() => produceCustom(producer, "signal", { unexpected: true })).toThrow(
      /is void/,
    );
    expect(() =>
      (producer.produce as (channel: string) => void)("data"),
    ).toThrow(/exactly one payload/);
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

  it("accepts -0 and measures strings in UTF-16 code units", () => {
    const { producer, emitted } = harness();
    producer.declare({ channel: "data", payload: "json" });
    produceCustom(producer, "data", { n: -0, s: "😀" });
    expect(emitted).toHaveLength(1);
    expect(Object.is((emitted[0]?.payload as { n: number }).n, -0)).toBe(false);
    expect((emitted[0]?.payload as { s: string }).s.length).toBe(2);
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
    ok.produce(EVENTS.AFTER_EXPORT, { component: "ProbeControl" });
    expect(emitted).toEqual([]);
    expect(ok.settle()).toEqual({ ok: true });
    expect(emitted.map(item => item.event)).toEqual([
      "probe.one:data",
      EVENTS.AFTER_EXPORT,
    ]);
    const bad = producer.begin();
    produceOperation(bad, "data", Number.NaN);
    expect(bad.settle()).toMatchObject({ ok: false });
    expect(emitted).toHaveLength(2);
  });
});
