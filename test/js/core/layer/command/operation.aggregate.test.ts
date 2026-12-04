// test/js/core/layer/command/operation.aggregate.test.ts — document validation and the command library (reached through the #core/layer barrel).
import { describe, expect, it } from "vitest";
import {
  ORDER_KIND,
  type OrderDoc,
  childrenOf,
  createBranch,
  deleteEmptyBranch,
  emptyOrderDoc,
  isOrderDoc,
  moveBefore,
  moveBranch,
  moveInto,
  moveToIndex,
  renameBranch,
  resetOrder,
  restore,
  sanitizeOrderDoc,
  stepNode,
  suppress,
} from "#core/layer/index.js";

const doc = (nodes: OrderDoc["nodes"]): OrderDoc => ({ nodes });

describe("isOrderDoc", () => {
  it("accepts a valid document", () => {
    expect(
      isOrderDoc(
        doc({
          "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
          "folder:overlay:f": {
            kind: ORDER_KIND.FOLDER,
            parent: null,
            rank: "a1",
            name: "F",
            role: "overlay",
          },
          "layer:x": {
            kind: ORDER_KIND.LAYER,
            parent: "folder:overlay:f",
            rank: "a0",
            hidden: true,
          },
        }),
      ),
    ).toBe(true);
  });

  it("rejects an unknown kind", () => {
    expect(
      isOrderDoc(
        doc({
          "layer:a": { kind: "bogus", parent: null, rank: "a0" } as never,
        }),
      ),
    ).toBe(false);
  });

  it("rejects a missing parent", () => {
    expect(
      isOrderDoc(
        doc({
          "layer:a": { kind: ORDER_KIND.LAYER, parent: "layer:nope", rank: "a0" },
        }),
      ),
    ).toBe(false);
  });

  it("rejects a parent cycle", () => {
    expect(
      isOrderDoc(
        doc({
          "folder:overlay:a": {
            kind: ORDER_KIND.FOLDER,
            parent: "folder:overlay:b",
            rank: "a0",
            name: "A",
            role: "overlay",
          },
          "folder:overlay:b": {
            kind: ORDER_KIND.FOLDER,
            parent: "folder:overlay:a",
            rank: "a0",
            name: "B",
            role: "overlay",
          },
        }),
      ),
    ).toBe(false);
  });

  it("accepts a depth > 3 document as valid shape (sanitize drops the over-depth subtree)", () => {
    expect(
      isOrderDoc(
        doc({
          "folder:overlay:a": {
            kind: ORDER_KIND.FOLDER,
            parent: null,
            rank: "a0",
            name: "A",
            role: "overlay",
          },
          "folder:overlay:b": {
            kind: ORDER_KIND.FOLDER,
            parent: "folder:overlay:a",
            rank: "a0",
            name: "B",
            role: "overlay",
          },
          "folder:overlay:c": {
            kind: ORDER_KIND.FOLDER,
            parent: "folder:overlay:b",
            rank: "a0",
            name: "C",
            role: "overlay",
          },
          "layer:x": { kind: ORDER_KIND.LAYER, parent: "folder:overlay:c", rank: "a0" },
        }),
      ),
    ).toBe(true);
  });

  it("sanitize clamps over-depth nodes by promoting their leaves (depth cap 3)", () => {
    // a(d1) → b(d2) → c(d3) → d(d4) → x(d5): d is over-deep, so its leaf x is
    // promoted to the nearest legal container (b, depth MAX-1=2) and d is
    // dropped. The depth-3 structure (a, b, c) survives; c becomes empty.
    const s = sanitizeOrderDoc(
      doc({
        "folder:overlay:a": {
          kind: ORDER_KIND.FOLDER,
          parent: null,
          rank: "a0",
          name: "A",
          role: "overlay",
        },
        "folder:overlay:b": {
          kind: ORDER_KIND.FOLDER,
          parent: "folder:overlay:a",
          rank: "a0",
          name: "B",
          role: "overlay",
        },
        "folder:overlay:c": {
          kind: ORDER_KIND.FOLDER,
          parent: "folder:overlay:b",
          rank: "a0",
          name: "C",
          role: "overlay",
        },
        "folder:overlay:d": {
          kind: ORDER_KIND.FOLDER,
          parent: "folder:overlay:c",
          rank: "a0",
          name: "D",
          role: "overlay",
        },
        "layer:x": { kind: ORDER_KIND.LAYER, parent: "folder:overlay:d", rank: "a0" },
      }),
    );
    expect(s).not.toBeNull();
    expect(s!.nodes["layer:x"]).toMatchObject({
      kind: ORDER_KIND.LAYER,
      parent: "folder:overlay:b",
    });
    expect(s!.nodes["folder:overlay:d"]).toBeUndefined();
    expect(s!.nodes["folder:overlay:a"]).toBeDefined();
    expect(s!.nodes["folder:overlay:b"]).toBeDefined();
    expect(s!.nodes["folder:overlay:c"]).toBeDefined();
  });
});

describe("commands", () => {
  it("suppress and restore flip the hidden marker", () => {
    let d = doc({ "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" } });
    d = suppress(d, "layer:a");
    expect(d.nodes["layer:a"].hidden).toBe(true);
    d = restore(d, "layer:a");
    expect(d.nodes["layer:a"].hidden).toBeUndefined();
  });

  it("moveBefore re-parents and inserts before the target", () => {
    let d = doc({
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
      "layer:b": { kind: ORDER_KIND.LAYER, parent: null, rank: "a1" },
      "layer:c": { kind: ORDER_KIND.LAYER, parent: null, rank: "a2" },
    });
    d = moveBefore(d, "layer:c", "layer:b");
    expect(childrenOf(d, null)).toEqual(["layer:a", "layer:c", "layer:b"]);
    expect(d.nodes["layer:c"].parent).toBeNull();
  });

  it("moveInto places at an index inside a container", () => {
    let d = doc({
      "folder:overlay:f": {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank: "a0",
        name: "F",
        role: "overlay",
      },
      "layer:a": { kind: ORDER_KIND.LAYER, parent: "folder:overlay:f", rank: "a0" },
      "layer:b": { kind: ORDER_KIND.LAYER, parent: "folder:overlay:f", rank: "a1" },
      "layer:c": { kind: ORDER_KIND.LAYER, parent: null, rank: "a2" },
    });
    d = moveInto(d, "layer:c", "folder:overlay:f", 1);
    expect(childrenOf(d, "folder:overlay:f")).toEqual([
      "layer:a",
      "layer:c",
      "layer:b",
    ]);
    expect(d.nodes["layer:c"].parent).toBe("folder:overlay:f");
  });

  it("moveToIndex moves to a root absolute index", () => {
    let d = doc({
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
      "layer:b": { kind: ORDER_KIND.LAYER, parent: null, rank: "a1" },
      "layer:c": { kind: ORDER_KIND.LAYER, parent: null, rank: "a2" },
    });
    d = moveToIndex(d, "layer:a", null, 2);
    expect(childrenOf(d, null)).toEqual(["layer:b", "layer:c", "layer:a"]);
  });

  it("stepNode steps a root layer within root siblings", () => {
    let d = doc({
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
      "layer:b": { kind: ORDER_KIND.LAYER, parent: null, rank: "a1" },
      "layer:c": { kind: ORDER_KIND.LAYER, parent: null, rank: "a2" },
    });
    d = stepNode(d, "layer:b", -1);
    expect(childrenOf(d, null)).toEqual(["layer:b", "layer:a", "layer:c"]);
    d = stepNode(d, "layer:b", 1);
    expect(childrenOf(d, null)).toEqual(["layer:a", "layer:b", "layer:c"]);
  });

  it("stepNode steps a folder branch with its whole subtree", () => {
    let d = doc({
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
      "folder:overlay:f": {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank: "a1",
        name: "F",
        role: "overlay",
      },
      "layer:x": {
        kind: ORDER_KIND.LAYER,
        parent: "folder:overlay:f",
        rank: "a0",
      },
      "layer:y": {
        kind: ORDER_KIND.LAYER,
        parent: "folder:overlay:f",
        rank: "a1",
      },
      "layer:b": { kind: ORDER_KIND.LAYER, parent: null, rank: "a2" },
    });
    // Step the folder up (toward start): the whole branch precedes a.
    d = stepNode(d, "folder:overlay:f", -1);
    expect(childrenOf(d, null)).toEqual(["folder:overlay:f", "layer:a", "layer:b"]);
    // Members stay inside the folder and keep their relative order.
    expect(childrenOf(d, "folder:overlay:f")).toEqual(["layer:x", "layer:y"]);
    expect(d.nodes["layer:x"].parent).toBe("folder:overlay:f");
    expect(d.nodes["layer:y"].parent).toBe("folder:overlay:f");
  });

  it("stepNode steps a folder member inside its folder (never leaves it)", () => {
    let d = doc({
      "folder:overlay:f": {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank: "a0",
        name: "F",
        role: "overlay",
      },
      "layer:x": {
        kind: ORDER_KIND.LAYER,
        parent: "folder:overlay:f",
        rank: "a0",
      },
      "layer:y": {
        kind: ORDER_KIND.LAYER,
        parent: "folder:overlay:f",
        rank: "a1",
      },
    });
    d = stepNode(d, "layer:y", -1);
    expect(childrenOf(d, "folder:overlay:f")).toEqual(["layer:y", "layer:x"]);
    expect(d.nodes["layer:y"].parent).toBe("folder:overlay:f");
  });

  it("stepNode returns the unchanged doc at a boundary or for an unknown node", () => {
    const d = doc({
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
      "layer:b": { kind: ORDER_KIND.LAYER, parent: null, rank: "a1" },
    });
    expect(stepNode(d, "layer:a", -1)).toBe(d);
    expect(stepNode(d, "layer:b", 1)).toBe(d);
    expect(stepNode(d, "layer:nope", -1)).toBe(d);
  });

  it("createBranch / renameBranch / deleteEmptyBranch manage folder branches", () => {
    let d = emptyOrderDoc();
    d = createBranch(d, "folder", "folder:overlay:new", "New", "overlay");
    expect(d.nodes["folder:overlay:new"]).toMatchObject({
      kind: ORDER_KIND.FOLDER,
      name: "New",
      parent: null,
    });
    d = renameBranch(d, "folder:overlay:new", "Renamed");
    expect(d.nodes["folder:overlay:new"].name).toBe("Renamed");
    d = deleteEmptyBranch(d, "folder:overlay:new");
    expect(d.nodes["folder:overlay:new"]).toBeUndefined();
  });

  it("deleteEmptyBranch refuses a non-empty branch", () => {
    const d = doc({
      "folder:overlay:f": {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank: "a0",
        name: "F",
        role: "overlay",
      },
      "layer:a": { kind: ORDER_KIND.LAYER, parent: "folder:overlay:f", rank: "a0" },
    });
    expect(deleteEmptyBranch(d, "folder:overlay:f")).toBe(d);
  });
  it("renameBranch / deleteEmptyBranch are defensive on unknown and layer keys", () => {
    const d = doc({
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
    });
    // Unknown key — no-op returns the same document.
    expect(renameBranch(d, "folder:overlay:missing", "X")).toBe(d);
    expect(deleteEmptyBranch(d, "folder:overlay:missing")).toBe(d);
    // A layer key is not a branch — no-op.
    expect(renameBranch(d, "layer:a", "X")).toBe(d);
    expect(deleteEmptyBranch(d, "layer:a")).toBe(d);
  });

  it("isOrderDoc rejects a non-folder node carrying a role", () => {
    expect(
      isOrderDoc(
        doc({
          "layer:a": {
            kind: ORDER_KIND.LAYER,
            parent: null,
            rank: "a0",
            role: "overlay",
          },
        }),
      ),
    ).toBe(false);
  });

  it("resetOrder returns a clone of the defaults", () => {
    const defaults = doc({
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
    });
    const r = resetOrder(defaults);
    expect(r.nodes["layer:a"]).toEqual(defaults.nodes["layer:a"]);
    expect(r).not.toBe(defaults);
  });
});

describe("command edge cases", () => {
  const base = (): OrderDoc =>
    doc({
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
      "layer:b": { kind: ORDER_KIND.LAYER, parent: null, rank: "a1" },
      "folder:overlay:f": {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank: "a2",
        name: "F",
        role: "overlay",
      },
    });

  it("suppress ignores a non-layer key", () => {
    const d = base();
    expect(suppress(d, "folder:overlay:f")).toBe(d);
  });

  it("restore ignores a non-layer key", () => {
    const d = base();
    expect(restore(d, "folder:overlay:f")).toBe(d);
  });

  it("restore clears the hidden marker on a hidden layer", () => {
    const d = doc({
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0", hidden: true },
    });
    const out = restore(d, "layer:a");
    expect(out.nodes["layer:a"].hidden).toBeUndefined();
  });

  it("moveBefore ignores a non-layer source", () => {
    const d = base();
    expect(moveBefore(d, "folder:overlay:f", "layer:b")).toBe(d);
  });

  it("moveBefore moves across parents", () => {
    const d = doc({
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
      "layer:b": { kind: ORDER_KIND.LAYER, parent: "layer:a", rank: "a1" },
    });
    const out = moveBefore(d, "layer:b", "layer:a");
    expect(out.nodes["layer:b"].parent).toBeNull();
  });

  it("moveBefore to a non-first sibling computes a rank inside the gap", () => {
    const d = base();
    const out = moveBefore(d, "layer:b", "folder:overlay:f");
    const r = out.nodes["layer:b"].rank;
    expect(r > d.nodes["layer:a"].rank && r < d.nodes["folder:overlay:f"].rank).toBe(
      true,
    );
  });

  it("moveBefore handles equal-rank neighbours without renumbering", () => {
    const d = doc({
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
      "layer:b": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
      "layer:c": { kind: ORDER_KIND.LAYER, parent: null, rank: "a1" },
    });
    const out = moveBefore(d, "layer:c", "layer:b");
    expect(out.nodes["layer:c"].rank).toBe("a0");
  });

  it("moveInto ignores a layer container", () => {
    const d = base();
    expect(moveInto(d, "layer:b", "layer:a")).toBe(d);
  });

  it("moveToIndex ignores a non-layer source", () => {
    const d = base();
    expect(moveToIndex(d, "folder:overlay:f", null, 0)).toBe(d);
  });

  it("moveToIndex ignores an undefined container", () => {
    const d = base();
    expect(moveToIndex(d, "layer:b", "layer:nope", 0)).toBe(d);
  });

  it("createBranch ignores a layer kind", () => {
    const d = base();
    expect(createBranch(d, "layer", "layer:x", "X")).toBe(d);
  });

  it("createBranch ignores an existing key", () => {
    const d = base();
    expect(createBranch(d, "folder", "folder:overlay:f", "F", "overlay")).toBe(d);
  });

  it("createBranch ignores a folder without a role", () => {
    const d = base();
    expect(createBranch(d, "folder", "folder:overlay:g", "G")).toBe(d);
  });

  it("createBranch ignores a group carrying a role", () => {
    const d = base();
    expect(createBranch(d, "group", "group:g", "G", "overlay")).toBe(d);
  });

  it("resetOrder falls back to empty for an invalid default", () => {
    const out = resetOrder({ nodes: {} } as unknown as OrderDoc);
    expect(out.nodes).toEqual({});
  });

  it("restore returns an unchanged clone for a visible layer", () => {
    const d = base();
    const out = restore(d, "layer:a");
    expect(out).not.toBe(d);
    expect(out.nodes["layer:a"]).toEqual(d.nodes["layer:a"]);
    expect(out.nodes["layer:a"].hidden).toBeUndefined();
  });

  it("moveBranch ignores an undefined key or target", () => {
    const d = base();
    expect(moveBranch(d, "layer:nope", "layer:b", false)).toBe(d);
    expect(moveBranch(d, "folder:overlay:f", "layer:nope", false)).toBe(d);
  });

  it("moveBranch ignores a non-branch key", () => {
    const d = base();
    expect(moveBranch(d, "layer:a", "layer:b", false)).toBe(d);
  });

  it("moveBranch ignores a target equal to the branch key", () => {
    const d = base();
    expect(moveBranch(d, "folder:overlay:f", "folder:overlay:f", true)).toBe(d);
  });

  it("moveBranch reorders within the root level", () => {
    const d = base();
    // after=true against layer:a inserts the branch after layer:a.
    const afterA = moveBranch(d, "folder:overlay:f", "layer:a", true);
    expect(childrenOf(afterA, null)).toEqual([
      "layer:a",
      "folder:overlay:f",
      "layer:b",
    ]);
    // after=false against layer:b inserts the branch before layer:b (i.e. after
    // its preceding sibling), which is already its position — the doc is cloned
    // but the root order is unchanged.
    const beforeB = moveBranch(d, "folder:overlay:f", "layer:b", false);
    expect(childrenOf(beforeB, null)).toEqual([
      "layer:a",
      "layer:b",
      "folder:overlay:f",
    ]);
  });
});
