// test/js/core/layer/LayerInfoRegistry.transient — transient entries live in a
// second ledger: registered and addressable by id, invisible to the ordered
// ladder every panel/view/resolve reader walks.
import { describe, expect, it } from "vitest";
import { LayerInfoRegistry, ROLE } from "#core/layer/index.js";

const makeRegistry = () => new LayerInfoRegistry();

const ordinary = (registry: LayerInfoRegistry, id: string) =>
  registry.createLayerInfo({ id });

const transient = (registry: LayerInfoRegistry, id: string) =>
  registry.createLayerInfo({ id, transient: true });

describe("LayerInfoRegistry transient ledger", () => {
  it("registers a transient entry by id but keeps it out of the ladder", () => {
    const registry = makeRegistry();
    registry.insertAt(ordinary(registry, "a"), 0);
    registry.insertAt(ordinary(registry, "b"), 1);
    const t = registry.insertTransient(transient(registry, "t"));

    // Addressable: the registry's one id map answers for both ledgers.
    expect(registry.get("t")).toBe(t);
    expect(registry.has("t")).toBe(true);

    // Invisible to every ordered-ladder reader.
    expect(registry.layers.map(info => info.id)).toEqual(["a", "b"]);
    expect(registry.items.map(info => info.id)).toEqual(["a", "b"]);
    expect(registry.size).toBe(2);
    expect(registry.at(0)?.id).toBe("a");
    expect(registry.indexOf(t)).toBe(-1);
    expect(registry.indexOfId("t")).toBe(-1);

    expect(registry.transientSize).toBe(1);
    expect(registry.transientItems).toEqual([t]);
  });

  it("refuses an id that already belongs to either ledger", () => {
    const registry = makeRegistry();
    registry.insertAt(ordinary(registry, "a"), 0);
    expect(() => registry.insertTransient(transient(registry, "a"))).toThrow();
    expect(registry.insertTransient(transient(registry, "t"))).toBeDefined();
    expect(() => registry.insertTransient(transient(registry, "t"))).toThrow();
    expect(() => registry.insertAt(ordinary(registry, "t"), 1)).toThrow();
  });

  it("refuses a transient base layer", () => {
    const registry = makeRegistry();
    expect(() =>
      registry.createLayerInfo({ id: "basemap", role: ROLE.BASE, transient: true }),
    ).toThrow();
    // The registry's own gate is the backstop for a hand-built entry.
    expect(() =>
      registry.insertTransient({
        id: "hand-built",
        role: ROLE.BASE,
      } as never),
    ).toThrow();
  });

  it("refuses the ladder mutators for a transient entry", () => {
    const registry = makeRegistry();
    const t = transient(registry, "t");
    expect(() => registry.prepend(t)).toThrow();
    expect(() => registry.insertAt(t, 0)).toThrow();
    expect(() =>
      registry.replace([ordinary(registry, "a"), transient(registry, "t2")]),
    ).toThrow();
  });

  it("keeps the transient flag on re-registration and refuses a ledger switch", () => {
    const registry = makeRegistry();
    const t = registry.insertTransient(transient(registry, "t"));
    const t2 = registry.createLayerInfo({ id: "t" }, t);
    expect(t2.transient).toBe(true);

    const a = registry.insertAt(ordinary(registry, "a"), 0);
    expect(registry.createLayerInfo({ id: "a" }, a).transient).toBe(false);
    // An id's ledger is fixed for its lifetime, like its role: switching would
    // strand the entry in the other array's invariants.
    expect(() => registry.createLayerInfo({ id: "a", transient: true }, a)).toThrow();
    expect(() => registry.createLayerInfo({ id: "t", transient: false }, t)).toThrow();
  });

  it("upsert routes a new entry into its own ledger and keeps a transient's slot", () => {
    const registry = makeRegistry();
    registry.insertAt(ordinary(registry, "a"), 0);
    registry.upsert(transient(registry, "t1"));
    registry.upsert(transient(registry, "t2"));
    expect(registry.items.map(info => info.id)).toEqual(["a"]);
    expect(registry.layers.map(info => info.id)).toEqual(["a"]);
    // New transients enter at the head: index 0 is the topmost transient.
    expect(registry.transientItems.map(info => info.id)).toEqual(["t2", "t1"]);

    const before = registry.indexOfTransient(registry.get("t1")!);
    registry.upsert(registry.createLayerInfo({ id: "t1" }, registry.get("t1")));
    expect(registry.indexOfTransient(registry.get("t1")!)).toBe(before);
    expect(registry.transientItems.map(info => info.id)).toEqual(["t2", "t1"]);

    registry.upsert(ordinary(registry, "b"));
    expect(registry.items.map(info => info.id)).toEqual(["a", "b"]);
  });

  it("remove drops the entry from its own ledger only", () => {
    const registry = makeRegistry();
    registry.insertAt(ordinary(registry, "a"), 0);
    registry.insertTransient(transient(registry, "t"));

    expect(registry.remove("t")?.id).toBe("t");
    expect(registry.get("t")).toBeUndefined();
    expect(registry.transientSize).toBe(0);
    expect(registry.items.map(info => info.id)).toEqual(["a"]);

    expect(registry.remove("a")?.id).toBe("a");
    expect(registry.size).toBe(0);
  });

  it("normalizeGroups reorders only the ladder and keeps the transient tail", () => {
    const registry = makeRegistry();
    registry.insertAt(ordinary(registry, "a"), 0);
    registry.insertAt(ordinary(registry, "b"), 1);
    registry.insertTransient(transient(registry, "t1"));
    registry.insertTransient(transient(registry, "t2"));

    registry.normalizeGroups(["b", "a"]);

    expect(registry.layers.map(info => info.id)).toEqual(["b", "a"]);
    expect(registry.transientItems.map(info => info.id)).toEqual(["t2", "t1"]);
    // The id map stays whole after the ladder rebuild.
    expect(registry.get("t1")?.id).toBe("t1");
  });

  it("replace rebuilds the ladder and keeps transients; clear drops both", () => {
    const registry = makeRegistry();
    registry.insertAt(ordinary(registry, "a"), 0);
    registry.insertTransient(transient(registry, "t"));
    const replacement = registry.createLayerInfo({ id: "b" });

    registry.replace([replacement]);
    expect(registry.layers.map(info => info.id)).toEqual(["b"]);
    expect(registry.transientItems.map(info => info.id)).toEqual(["t"]);
    expect(registry.get("t")?.id).toBe("t");

    registry.clear();
    expect(registry.size).toBe(0);
    expect(registry.transientSize).toBe(0);
    expect(registry.get("t")).toBeUndefined();
  });

  it("replace refuses a list carrying one id twice", () => {
    const registry = makeRegistry();
    registry.insertAt(ordinary(registry, "a"), 0);
    // The ladder's one-entry-per-id invariant: two copies would leave byId
    // answering for the last while the earlier stays reachable in items.
    expect(() =>
      registry.replace([ordinary(registry, "b"), ordinary(registry, "b")]),
    ).toThrow();
    // Nothing was mutated by the refusal.
    expect(registry.layers.map(info => info.id)).toEqual(["a"]);
  });

  it("replace refuses an id the transient ledger owns", () => {
    const registry = makeRegistry();
    registry.insertAt(ordinary(registry, "a"), 0);
    registry.insertTransient(transient(registry, "t"));
    // One id cannot be promoted into the ladder while the tail still owns it.
    expect(() => registry.replace([ordinary(registry, "t")])).toThrow();
    expect(registry.get("t")?.transient).toBe(true);
    expect(registry.transientItems.map(info => info.id)).toEqual(["t"]);
  });

  it("indexOfId always answers -1 for a transient id", () => {
    const registry = makeRegistry();
    registry.insertAt(ordinary(registry, "a"), 0);
    registry.insertTransient(transient(registry, "t"));
    expect(registry.indexOfId("t")).toBe(-1);
    expect(registry.indexOfId("a")).toBe(0);
  });

  it("upsert refuses a ledger change in place", () => {
    const registry = makeRegistry();
    registry.insertAt(ordinary(registry, "a"), 0);
    // The controller gate throws before this, but the registry is the backstop
    // for a hand-built entry (and for any future direct upsert caller).
    expect(() => registry.upsert(transient(registry, "a"))).toThrow();
    expect(registry.get("a")?.transient).toBe(false);
    expect(registry.insertTransient(transient(registry, "t"))).toBeDefined();
    expect(() => registry.upsert(ordinary(registry, "t"))).toThrow();
    expect(registry.get("t")?.transient).toBe(true);
  });

  it("createLayerInfo accepts an explicit flag that matches the id's ledger", () => {
    const registry = makeRegistry();
    const first = registry.createLayerInfo({ id: "a", transient: false });
    registry.insertAt(first, 0);
    // Explicitly saying "ordered" again is not a contradiction.
    const again = registry.createLayerInfo({ id: "a", transient: false }, first);
    expect(again.transient).toBe(false);

    const paint = registry.createLayerInfo({ id: "t", transient: true });
    registry.insertTransient(paint);
    const repaint = registry.createLayerInfo({ id: "t", transient: true }, paint);
    expect(repaint.transient).toBe(true);
    // A transient with no role defaults to the overlay ladder family.
    expect(repaint.role).toBe(ROLE.OVERLAY);
  });

  it("reads a legacy entry without the flag as an ordered entry", () => {
    const registry = makeRegistry();
    // A persisted-shaped / hand-built entry from before the flag existed: the
    // nullish read is what keeps an explicit "ordered" re-registration legal.
    const legacy = {
      ...ordinary(registry, "legacy"),
      transient: undefined as unknown as boolean,
    };
    registry.insertAt(legacy, 0);
    expect(
      registry.createLayerInfo({ id: "legacy", transient: false }, legacy).transient,
    ).toBe(false);
  });

  it("remove never evicts a different entry when its ledger disagrees", () => {
    const registry = makeRegistry();
    registry.insertAt(ordinary(registry, "a"), 0);
    registry.insertTransient(transient(registry, "t"));
    // The id map still knows a/t, but each list lost its entry and holds a
    // bystander instead. An unguarded splice(-1, 1) would evict the bystander,
    // so the assertion below only passes through the index guard.
    const ordinaryBystander = ordinary(registry, "bystander-ordinary");
    const transientBystander = transient(registry, "bystander-transient");
    registry.items.splice(0, registry.items.length, ordinaryBystander);
    registry.transientItems.splice(
      0,
      registry.transientItems.length,
      transientBystander,
    );

    expect(registry.remove("a")?.id).toBe("a");
    expect(registry.remove("t")?.id).toBe("t");
    expect(registry.items).toContain(ordinaryBystander);
    expect(registry.transientItems).toContain(transientBystander);
    expect(registry.get("a")).toBeUndefined();
    expect(registry.get("t")).toBeUndefined();
  });

  it("the read-only view still covers only the ladder", () => {
    const registry = makeRegistry();
    registry.insertAt(ordinary(registry, "a"), 0);
    registry.insertTransient(transient(registry, "t"));
    expect(registry.layers).toHaveLength(1);
    expect(() => (registry.view as unknown[]).push({ id: "x" })).toThrow();
  });
});
