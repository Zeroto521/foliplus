// test/js/core/layer/runtime/presence.store — row-store unit surface of the merged runtime presence module.
//
// The derived/transient twin of LayerIntentStore (projection last-write,
// field cache, author-visible snapshot, reserved breaks). One row per layer
// id, absent axis = never derived; explicit invalidation, never a re-scan.
import { describe, expect, it } from "vitest";
import {
  type AppliedProjection,
  LayerRuntimeStore,
  type LayerSnapshot,
} from "#core/layer/index.js";

const applied = (id: string, opacity = 1): AppliedProjection => ({
  id,
  intent: { visible: true },
  effectiveShown: true,
  opacity,
  carrier: null,
});

describe("LayerRuntimeStore — row shape", () => {
  it("get returns undefined for an id nothing was ever derived for", () => {
    const store = new LayerRuntimeStore();
    expect(store.get("l1")).toBeUndefined();
  });

  it("ids lists only ids that hold runtime state", () => {
    const store = new LayerRuntimeStore();
    expect(store.ids()).toEqual([]);
    store.setAuthorVisible("a", true);
    store.setFields("b", []);
    expect(store.ids().sort()).toEqual(["a", "b"]);
  });

  it("writes to one axis never fabricate the other axes", () => {
    const store = new LayerRuntimeStore();
    store.setApplied("l1", applied("l1"));
    expect(store.getApplied("l1")).toBeDefined();
    expect(store.getFields("l1")).toBeUndefined();
    expect(store.getAuthorVisible("l1")).toBeUndefined();
  });

  it("re-writing the same id reuses the live row (ensure hit path)", () => {
    const store = new LayerRuntimeStore();
    store.setAuthorVisible("l1", true);
    store.setAuthorVisible("l1", false);
    expect(store.getAuthorVisible("l1")).toBe(false);
    store.setApplied("l1", applied("l1", 0.4));
    store.setApplied("l1", applied("l1", 0.8));
    expect(store.getApplied("l1")?.opacity).toBe(0.8);
    // One row entry holds every axis.
    expect(store.ids()).toEqual(["l1"]);
  });
});

describe("LayerRuntimeStore — applied axis (projection last-write)", () => {
  it("setApplied/getApplied round-trip the executor's snapshot", () => {
    const store = new LayerRuntimeStore();
    const snap = applied("l1", 0.4);
    store.setApplied("l1", snap);
    expect(store.getApplied("l1")).toBe(snap);
  });

  it("deleteApplied drops the row; an empty row leaves the map", () => {
    const store = new LayerRuntimeStore();
    store.setApplied("l1", applied("l1"));
    store.deleteApplied("l1");
    expect(store.getApplied("l1")).toBeUndefined();
    // Prune: no axis left, the id leaves the store entirely.
    expect(store.get("l1")).toBeUndefined();
    expect(store.ids()).toEqual([]);
  });

  it("deleteApplied on an absent id is a no-op", () => {
    const store = new LayerRuntimeStore();
    expect(() => store.deleteApplied("ghost")).not.toThrow();
  });
});

describe("LayerRuntimeStore — fields axis (label-field cache)", () => {
  it("setFields/getFields round-trip the collected field list", () => {
    const store = new LayerRuntimeStore();
    const fields = [{ name: "count", numeric: true }];
    store.setFields("l1", fields);
    expect(store.getFields("l1")).toBe(fields);
  });

  it("deleteFields invalidates per id without touching other axes", () => {
    const store = new LayerRuntimeStore();
    store.setFields("l1", []);
    store.setApplied("l1", applied("l1"));
    store.deleteFields("l1");
    expect(store.getFields("l1")).toBeUndefined();
    expect(store.getApplied("l1")).toBeDefined();
  });

  it("deleteFields on an absent id is a no-op (early-return branch)", () => {
    const store = new LayerRuntimeStore();
    expect(() => store.deleteFields("ghost")).not.toThrow();
    expect(store.ids()).toEqual([]);
  });
});

describe("LayerRuntimeStore — snapshot axis (point snapshot cache)", () => {
  const emptySnap: LayerSnapshot = {
    points: [],
    numericFields: [],
    ranges: {},
  };

  it("setSnapshot/getSnapshot round-trip the built snapshot", () => {
    const store = new LayerRuntimeStore();
    store.setSnapshot("l1", emptySnap);
    expect(store.getSnapshot("l1")).toBe(emptySnap);
  });

  it("deleteSnapshot invalidates per id without touching other axes", () => {
    const store = new LayerRuntimeStore();
    store.setSnapshot("l1", emptySnap);
    store.setApplied("l1", applied("l1"));
    store.deleteSnapshot("l1");
    expect(store.getSnapshot("l1")).toBeUndefined();
    expect(store.getApplied("l1")).toBeDefined();
  });

  it("deleteSnapshot on an absent id is a no-op", () => {
    const store = new LayerRuntimeStore();
    expect(() => store.deleteSnapshot("ghost")).not.toThrow();
  });
});

describe("LayerRuntimeStore — authorVisible axis (author-declared default)", () => {
  it("setAuthorVisible/getAuthorVisible round-trip the snapshot", () => {
    const store = new LayerRuntimeStore();
    store.setAuthorVisible("l1", false);
    expect(store.getAuthorVisible("l1")).toBe(false);
  });

  it("hasAuthorVisible distinguishes absent from a stored false", () => {
    const store = new LayerRuntimeStore();
    expect(store.hasAuthorVisible("l1")).toBe(false);
    store.setAuthorVisible("l1", false);
    expect(store.hasAuthorVisible("l1")).toBe(true);
    expect(store.getAuthorVisible("l1")).toBe(false);
  });

  it("deleteAuthorVisible invalidates the snapshot; an empty row leaves the map", () => {
    const store = new LayerRuntimeStore();
    store.setAuthorVisible("l1", true);
    store.deleteAuthorVisible("l1");
    expect(store.hasAuthorVisible("l1")).toBe(false);
    expect(store.getAuthorVisible("l1")).toBeUndefined();
    expect(store.get("l1")).toBeUndefined();
    expect(store.ids()).toEqual([]);
  });

  it("deleteAuthorVisible on an absent id is a no-op", () => {
    const store = new LayerRuntimeStore();
    expect(() => store.deleteAuthorVisible("ghost")).not.toThrow();
  });
});

describe("LayerRuntimeStore — dataRevision axis (filter field-cache revision)", () => {
  it("reads 0 for an id that was never bumped (initial state)", () => {
    const store = new LayerRuntimeStore();
    expect(store.getDataRevision("l1")).toBe(0);
  });

  it("bumpDataRevision creates the row even when none existed (ensure semantics)", () => {
    const store = new LayerRuntimeStore();
    expect(store.get("l1")).toBeUndefined();
    store.bumpDataRevision("l1");
    expect(store.getDataRevision("l1")).toBe(1);
    // The bump is a recorded fact even with no other axis — the row exists.
    expect(store.ids()).toEqual(["l1"]);
  });

  it("bump increments by one per call (monotonic revision)", () => {
    const store = new LayerRuntimeStore();
    store.bumpDataRevision("l1");
    store.bumpDataRevision("l1");
    expect(store.getDataRevision("l1")).toBe(2);
  });

  it("bump is per-id: two layers move independently", () => {
    const store = new LayerRuntimeStore();
    store.bumpDataRevision("a");
    store.bumpDataRevision("b");
    store.bumpDataRevision("b");
    expect(store.getDataRevision("a")).toBe(1);
    expect(store.getDataRevision("b")).toBe(2);
  });

  it("drop clears the revision with the row (cache cannot answer a deleted id)", () => {
    const store = new LayerRuntimeStore();
    store.bumpDataRevision("l1");
    store.drop("l1");
    expect(store.get("l1")).toBeUndefined();
    expect(store.getDataRevision("l1")).toBe(0);
  });
});

describe("LayerRuntimeStore — lifecycle", () => {
  it("drop removes the whole row (unregister symmetry with dropRow)", () => {
    const store = new LayerRuntimeStore();
    store.setApplied("l1", applied("l1"));
    store.setFields("l1", []);
    store.setAuthorVisible("l1", true);
    store.drop("l1");
    expect(store.get("l1")).toBeUndefined();
    expect(store.ids()).toEqual([]);
  });

  it("drop on an absent id is a no-op", () => {
    const store = new LayerRuntimeStore();
    expect(() => store.drop("ghost")).not.toThrow();
  });

  it("clearAll wipes every row (coordinator destroy)", () => {
    const store = new LayerRuntimeStore();
    store.setAuthorVisible("a", true);
    store.setApplied("b", applied("b"));
    store.clearAll();
    expect(store.ids()).toEqual([]);
    expect(store.get("a")).toBeUndefined();
  });
});
