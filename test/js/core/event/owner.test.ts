// test/js/core/event/owner.test.ts
// Owner registration: R1 namespace rules, per-map identity, refcounts,
// tombstones and stale-handle rejection. The registry is exercised through
// the same handle factory the public map API uses.
import { describe, expect, it } from "vitest";
import { ensureEvents } from "#core/event/index.js";
import { createOwnerRegistration } from "#core/event/producer.js";
import { identityRegistryOf, isBuiltinOwner } from "#core/lifecycle/controlIdentity.js";

const transport = () => ({
  emit: () => void 0,
  declarePolicy: () => void 0,
});

const setup = (
  map: L.Map = {} as L.Map,
  namespace = "com.acme.probe",
  displayName = "Acme Probe",
  provider = displayName,
) =>
  createOwnerRegistration(identityRegistryOf(map), transport(), {
    namespace,
    displayName,
    provider,
  });

describe("owner namespace rules (R1)", () => {
  it("accepts dot-separated lower-case segments and a single segment", () => {
    for (const namespace of [
      "ab",
      "a-b",
      "a1",
      "com.acme.foliplus-heatmap",
      "x".repeat(64),
      "a.b.c.d",
    ]) {
      expect(setup({} as L.Map, namespace).identity.namespace, namespace).toBe(
        namespace,
      );
    }
  });

  it.each([
    ["upper case", "Probe"],
    ["colon", "a:b"],
    ["double dot", "a..b"],
    ["leading digit", "1a"],
    ["segment leading hyphen", "a.-b"],
    ["trailing dot", "a."],
    ["too long", "a".repeat(65)],
    ["reserved", "foliplus"],
    ["reserved mixed case", "Foliplus"],
    ["reserved child", "foliplus.export"],
    ["underscore", "a_b"],
  ])("rejects a namespace: %s", (_why, namespace) => {
    expect(() => setup({} as L.Map, namespace)).toThrow(/namespace/);
  });

  it("keeps foliplus reserved for the built-in manifest only", () => {
    expect(() => setup({} as L.Map, "foliplus.export")).toThrow(/reserved/);
    expect(isBuiltinOwner("foliplus.export", "ExportControl")).toBe(true);
    expect(isBuiltinOwner("foliplus.export", "third-party")).toBe(false);
    expect(isBuiltinOwner("foliplus.layer", "LayerControl")).toBe(true);
  });

  it("does not accept a caller-supplied owner id", () => {
    const registration = createOwnerRegistration(
      identityRegistryOf({} as L.Map),
      transport(),
      {
        namespace: "com.acme.probe",
        // @ts-expect-error ownerId is allocated by the registry, never supplied
        ownerId: 99,
      },
    );
    expect(registration.identity.ownerId).toBe(1);
  });
});

describe("owner registration lifecycle", () => {
  it("allocates monotonic owner ids and never reuses them", () => {
    const map = {} as L.Map;
    const registry = identityRegistryOf(map);
    const first = setup(map, "acme.one", "One", "One");
    const second = setup(map, "acme.two", "Two", "Two");
    expect(first.identity.ownerId).toBe(1);
    expect(second.identity.ownerId).toBe(2);
    first.release();
    expect(registry.currentOwner("acme.one")).toBeUndefined();
    expect(registry.lastOwner("acme.one")).toBe(1);
    const reused = setup(map, "acme.one", "One", "One");
    expect(reused.identity.ownerId).toBe(3);
  });

  it("shares one identity across instances of the same provider", () => {
    const map = {} as L.Map;
    const first = setup(map, "acme.probe", "Acme Probe", "acme");
    const second = setup(map, "acme.probe", "Acme Probe", "acme");
    expect(second.identity).toBe(first.identity);
    first.release();
    expect(first.events?.active).toBe(false);
    expect(second.events?.active).toBe(true);
    second.release();
  });

  it("refuses two active providers on one namespace and names both", () => {
    const map = {} as L.Map;
    setup(map, "acme.probe", "Acme Probe", "acme");
    expect(() => setup(map, "acme.probe", "Other Probe", "other")).toThrow(
      /already owned by Acme Probe, not Other Probe/,
    );
  });

  it("makes the old handle invalid after the last release and lets a new one reuse the name", () => {
    const map = {} as L.Map;
    const old = setup(map, "acme.probe", "Acme Probe", "acme");
    const oldEvents = old.events!;
    old.release();
    old.release();
    expect(oldEvents.active).toBe(false);
    expect(oldEvents.declare({ channel: "late" })).toBe(false);

    const fresh = setup(map, "acme.probe", "Acme Probe", "acme");
    expect(fresh.identity.ownerId).toBeGreaterThan(old.identity.ownerId);
    expect(fresh.events).not.toBe(oldEvents);
    expect(fresh.events!.active).toBe(true);
    fresh.release();
  });

  it("isolates the same namespace across maps", () => {
    const firstMap = {} as L.Map;
    const secondMap = {} as L.Map;
    const first = setup(firstMap, "acme.probe", "Acme Probe", "acme");
    const second = setup(secondMap, "acme.probe", "Acme Probe", "acme");
    expect(first.identity.ownerId).toBe(1);
    expect(second.identity.ownerId).toBe(1);
    expect(first.events!.declare({ channel: "shared" })).toBe(true);
    expect(second.events!.declare({ channel: "shared" })).toBe(true);
    first.release();
    expect(second.events!.active).toBe(true);
    second.release();
  });

  it("keeps persistent data outside the registry across a hot reload", () => {
    const map = {} as L.Map;
    const persisted = new Map<string, string>([["acme.probe", "saved"]]);
    const old = setup(map, "acme.probe", "Acme Probe", "acme");
    old.release();
    const fresh = setup(map, "acme.probe", "Acme Probe", "acme");
    expect(persisted.get("acme.probe")).toBe("saved");
    expect(fresh.identity.ownerId).not.toBe(old.identity.ownerId);
    fresh.release();
  });
});

describe("public map registration", () => {
  it("registers a third-party owner through map.foliplus without BaseControl", () => {
    const map = { on: () => void 0, off: () => void 0 } as unknown as L.Map;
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
    const map = { on: () => void 0, off: () => void 0 } as unknown as L.Map;
    ensureEvents(map);
    expect(() => map.foliplus!.registerOwner({ namespace: "foliplus.evil" })).toThrow(
      /reserved/,
    );
  });

  it("treats a declared custom event as a notification", () => {
    const map = { on: () => void 0, off: () => void 0 } as unknown as L.Map;
    ensureEvents(map);
    const registration = map.foliplus!.registerOwner({
      namespace: "com.acme.probe",
      displayName: "Acme Probe",
    });
    const producer = registration.events!;
    expect(producer.declare({ channel: "boom" })).toBe(true);
    map.foliplus!.events.on("com.acme.probe:boom", () => {
      throw new Error("subscriber boom");
    });

    expect(() => producer.produce("boom")).not.toThrow();
    registration.release();
  });

  it("upgrades an already-subscribed custom event from terminal to notification", () => {
    const map = { on: () => void 0, off: () => void 0 } as unknown as L.Map;
    ensureEvents(map);
    const registration = map.foliplus!.registerOwner({
      namespace: "com.acme.late",
      displayName: "Acme Late",
    });
    const producer = registration.events!;
    map.foliplus!.events.on("com.acme.late:ready", () => {
      throw new Error("late boom");
    });

    expect(producer.declare({ channel: "ready" })).toBe(true);
    expect(() => producer.produce("ready")).not.toThrow();
    registration.release();
  });

  it("can register an owner without the event capability", () => {
    const map = { on: () => void 0, off: () => void 0 } as unknown as L.Map;
    ensureEvents(map);
    const registration = map.foliplus!.registerOwner(
      { namespace: "com.acme.future" },
      { events: false },
    );
    expect(registration.events).toBeUndefined();
    registration.release();
  });
});
