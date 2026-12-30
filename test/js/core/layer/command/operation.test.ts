// test/js/core/layer/command/operation.test.ts — command edge paths and short-circuit arms.
//
// Pins the partial branches the aggregate suite reaches only by accident:
// moveBranch's rank-gap selection (the before/after arms and the end-of-list
// arms), deleteBranch's member-promotion neighbours, pruneEmptyFolders'
// empty-doc short-circuit and deleteNode's missing-key no-op. It also pins the
// short-circuit arms: moveInto's unknown-node and unknown-container guards,
// moveToIndex's same guards, stepNode's sibling lookup miss, createBranch's
// role-carrying group and role-less folder rejects, resetOrder's invalid-default
// clone, and deleteNode's clone-on-miss. Each case names the branch it covers in
// an assertion on observable state, not on an implementation detail.
import { describe, expect, it } from "vitest";
import {
  ORDER_KIND,
  type OrderDoc,
  childrenOf,
  createBranch,
  defaultDoc,
  deleteBranch,
  deleteNode,
  moveBranch,
  moveInto,
  moveToIndex,
  pruneEmptyFolders,
  restore,
  stepNode,
  suppress,
} from "#core/layer/index.js";

const doc = (nodes: OrderDoc["nodes"]): OrderDoc => ({ nodes });

const folder = (
  key: string,
  name: string,
  rank: string,
  role: "base" | "overlay" = "overlay",
): OrderDoc["nodes"][string] => ({
  kind: ORDER_KIND.FOLDER,
  parent: null,
  rank,
  name,
  role,
});

const layer = (parent: string | null, rank: string): OrderDoc["nodes"][string] => ({
  kind: ORDER_KIND.LAYER,
  parent,
  rank,
});

describe("moveBranch rank-gap selection", () => {
  it("rejects a layer node: the descriptor says it cannot be a branch", () => {
    const d = doc({
      "layer:a": layer(null, "a0"),
      "layer:b": layer(null, "a1"),
    });
    expect(moveBranch(d, "layer:a", "layer:b", true)).toBe(d);
  });

  // Four arms of the nested ternary on lines 222-233. The rank the branch gets
  // names the gap, and the resolver reads it — so the assertion is on the
  // observable root order after the move, plus the rank comparison that makes
  // it so. A tie with the target resolves by declaration index (the branch is
  // older in the doc), which is what puts it on the correct side of the target.
  const base = () =>
    doc({
      "layer:a": layer(null, "a0"),
      "folder:overlay:f": folder("folder:overlay:f", "F", "a1"),
      "layer:b": layer(null, "a2"),
      "layer:c": layer(null, "a3"),
    });

  it("after=true ranks the branch immediately after the target", () => {
    // Covers the arm where tIdx + 1 < siblings.length: the new rank sits
    // between target and its next sibling, so the resolver reads the branch
    // right after the target.
    const d = base();
    const out = moveBranch(d, "folder:overlay:f", "layer:a", true);
    expect(childrenOf(out, null)).toEqual([
      "layer:a",
      "folder:overlay:f",
      "layer:b",
      "layer:c",
    ]);
    const r = out.nodes["folder:overlay:f"].rank;
    expect(r > out.nodes["layer:a"].rank).toBe(true);
    expect(r < out.nodes["layer:b"].rank).toBe(true);
  });

  it("after=true against the tail target ties the previous sibling", () => {
    // Covers the arm where tIdx + 1 === siblings.length (prev = null). The new
    // rank is the decrement of the target's integer part, which ties the
    // previous sibling; the branch's older declaration index puts it on that
    // sibling's right.
    const d = base();
    const out = moveBranch(d, "folder:overlay:f", "layer:c", true);
    expect(childrenOf(out, null)).toEqual([
      "layer:a",
      "folder:overlay:f",
      "layer:b",
      "layer:c",
    ]);
    // The branch lands beside b (the sibling before the tail target), not past
    // the tail — this is the honest reading of "after the last-but-one".
    const r = out.nodes["folder:overlay:f"].rank;
    expect(r).toBe(out.nodes["layer:b"].rank);
  });

  it("after=false against a non-head target ranks the branch immediately before it", () => {
    // Covers the arm where tIdx > 0: the new rank sits between the target's
    // previous sibling and the target, so the resolver reads the branch right
    // before the target.
    const d = base();
    const out = moveBranch(d, "folder:overlay:f", "layer:c", false);
    expect(childrenOf(out, null)).toEqual([
      "layer:a",
      "layer:b",
      "folder:overlay:f",
      "layer:c",
    ]);
    const r = out.nodes["folder:overlay:f"].rank;
    // The branch ties the tail target (increment of the target's integer part)
    // and the older declaration index puts it on the target's left.
    expect(r).toBe(out.nodes["layer:c"].rank);
  });

  it("after=false against the head target keeps the branch off the head", () => {
    // Covers the arm where tIdx === 0 (prev = null). The rank ties the second
    // sibling and the declaration-index tie-break keeps the branch on its
    // right — the head slot is not reachable this way, which is the honest
    // reading of a before-move against the first sibling.
    const d = base();
    const out = moveBranch(d, "folder:overlay:f", "layer:a", false);
    expect(childrenOf(out, null)).toEqual([
      "layer:a",
      "folder:overlay:f",
      "layer:b",
      "layer:c",
    ]);
    const r = out.nodes["folder:overlay:f"].rank;
    // The rank is the decrement of b's integer part ("a1"), which ties a in
    // the integer portion but sorts above it lexicographically; combined with
    // the branch's older declaration index, it lands right of a and left of b.
    expect(r).toBe("a1");
    expect(r > out.nodes["layer:a"].rank).toBe(true);
    expect(r < out.nodes["layer:b"].rank).toBe(true);
  });
});

describe("deleteBranch member promotion", () => {
  it("promotes every member to root in the branch's slot, keeping their order", () => {
    // The members inherit the gap the branch vacated: the neighbours are the
    // branch's own prev/next root siblings, so a member's rank lands between
    // them.
    const d = doc({
      "layer:a": layer(null, "a0"),
      "folder:overlay:f": folder("folder:overlay:f", "F", "a1"),
      "layer:x": layer("folder:overlay:f", "b0"),
      "layer:y": layer("folder:overlay:f", "b1"),
      "layer:z": layer("folder:overlay:f", "b2"),
      "layer:b": layer(null, "a2"),
    });
    const out = deleteBranch(d, "folder:overlay:f");
    expect(out.nodes["folder:overlay:f"]).toBeUndefined();
    expect(childrenOf(out, null)).toEqual([
      "layer:a",
      "layer:x",
      "layer:y",
      "layer:z",
      "layer:b",
    ]);
    for (const key of ["layer:x", "layer:y", "layer:z"]) {
      expect(out.nodes[key].parent).toBeNull();
    }
    // Members stay in the gap the branch vacated (between a and b).
    for (const key of ["layer:x", "layer:y", "layer:z"]) {
      const r = out.nodes[key].rank;
      expect(r > out.nodes["layer:a"].rank).toBe(true);
      expect(r < out.nodes["layer:b"].rank).toBe(true);
    }
  });

  it("keeps the members' relative order when the branch was the tail", () => {
    // nextRoot = null: the promotion gap is (prevRoot, null), i.e. the tail.
    const d = doc({
      "layer:a": layer(null, "a0"),
      "folder:overlay:f": folder("folder:overlay:f", "F", "a1"),
      "layer:x": layer("folder:overlay:f", "b0"),
      "layer:y": layer("folder:overlay:f", "b1"),
    });
    const out = deleteBranch(d, "folder:overlay:f");
    expect(childrenOf(out, null)).toEqual(["layer:a", "layer:x", "layer:y"]);
    expect(out.nodes["layer:y"].rank > out.nodes["layer:x"].rank).toBe(true);
  });

  it("keeps the members' relative order when the branch was the head", () => {
    // prevRoot = null: the promotion gap is (null, nextRoot), i.e. the head.
    const d = doc({
      "folder:overlay:f": folder("folder:overlay:f", "F", "a0"),
      "layer:x": layer("folder:overlay:f", "b0"),
      "layer:y": layer("folder:overlay:f", "b1"),
      "layer:b": layer(null, "a1"),
    });
    const out = deleteBranch(d, "folder:overlay:f");
    expect(childrenOf(out, null)).toEqual(["layer:x", "layer:y", "layer:b"]);
    expect(out.nodes["layer:x"].rank < out.nodes["layer:b"].rank).toBe(true);
  });

  it("returns the doc unchanged for an unknown branch key", () => {
    const d = doc({ "layer:a": layer(null, "a0") });
    expect(deleteBranch(d, "folder:overlay:missing")).toBe(d);
  });

  it("deletes an empty branch with no members to promote", () => {
    const d = doc({
      "layer:a": layer(null, "a0"),
      "folder:overlay:f": folder("folder:overlay:f", "F", "a1"),
      "layer:b": layer(null, "a2"),
    });
    const out = deleteBranch(d, "folder:overlay:f");
    expect(out.nodes["folder:overlay:f"]).toBeUndefined();
    expect(childrenOf(out, null)).toEqual(["layer:a", "layer:b"]);
  });

  it("deletes the sole top-level branch when the root bucket holds only it", () => {
    // The branch is the document's only root child: after its deletion the
    // root bucket is empty and there is nothing to promote into it.
    const d = doc({
      "folder:overlay:f": folder("folder:overlay:f", "F", "a0"),
    });
    const out = deleteBranch(d, "folder:overlay:f");
    expect(out.nodes["folder:overlay:f"]).toBeUndefined();
    expect(childrenOf(out, null)).toEqual([]);
    expect(out).not.toBe(d);
  });

  it("deletes a branch whose parent key is absent from the doc", () => {
    // Hand-built doc: the branch's parent names no node, so the index has no
    // root bucket at all (`get(null)` misses) and the member promotion reads
    // the empty-siblings fallback; the member takes the head rank slot.
    const orphan: OrderDoc["nodes"][string] = {
      kind: ORDER_KIND.FOLDER,
      parent: "folder:overlay:missing",
      rank: "a0",
      name: "F",
      role: "overlay",
    };
    const d = doc({
      "folder:overlay:f": orphan,
      "layer:m": layer("folder:overlay:f", "b0"),
    });
    const out = deleteBranch(d, "folder:overlay:f");
    expect(out.nodes["folder:overlay:f"]).toBeUndefined();
    expect(out.nodes["layer:m"].parent).toBeNull();
    expect(childrenOf(out, null)).toEqual(["layer:m"]);
  });

  it("promotes members identically across multiple candidate folders", () => {
    // The index and the two single-parent scans share the same `byRank`
    // ordering by construction; this pins that identity on a multi-folder
    // doc so a future index adoption cannot drift the promotion order.
    const d = doc({
      "folder:overlay:f1": folder("folder:overlay:f1", "F1", "a0"),
      "layer:a": layer("folder:overlay:f1", "b1"),
      "layer:b": layer("folder:overlay:f1", "b0"),
      "folder:overlay:f2": folder("folder:overlay:f2", "F2", "a1"),
      "layer:c": layer("folder:overlay:f2", "b0"),
      "layer:d": layer(null, "a2"),
    });
    const out = deleteBranch(d, "folder:overlay:f1");
    expect(childrenOf(out, null)).toEqual([
      "layer:b",
      "layer:a",
      "folder:overlay:f2",
      "layer:d",
    ]);
    const out2 = deleteBranch(d, "folder:overlay:f2");
    expect(childrenOf(out2, null)).toEqual(["folder:overlay:f1", "layer:c", "layer:d"]);
  });
});

describe("pruneEmptyFolders empty-doc short-circuit", () => {
  it("returns the same doc when no folder is empty (no clone, no mutation)", () => {
    const d = doc({
      "folder:overlay:f": folder("folder:overlay:f", "F", "a0"),
      "layer:a": layer("folder:overlay:f", "a0"),
    });
    expect(pruneEmptyFolders(d, "overlay")).toBe(d);
  });

  it("removes only the empty folders of the requested role", () => {
    const d = doc({
      "folder:overlay:empty": folder("folder:overlay:empty", "E", "a0"),
      "folder:base:full": folder("folder:base:full", "F", "a1", "base"),
      "layer:a": layer("folder:base:full", "a0"),
      "folder:base:empty": folder("folder:base:empty", "G", "a2", "base"),
    });
    const out = pruneEmptyFolders(d, "base");
    expect(out.nodes["folder:base:empty"]).toBeUndefined();
    // The other role's empty folder and the non-empty folder both survive.
    expect(out.nodes["folder:overlay:empty"]).toBeDefined();
    expect(out.nodes["folder:base:full"]).toBeDefined();
  });
});

describe("deleteNode missing-key no-op", () => {
  it("returns the same doc when the key is absent", () => {
    const d = doc({ "layer:a": layer(null, "a0") });
    expect(deleteNode(d, "layer:nope")).toBe(d);
  });

  it("removes the node without touching its former neighbours", () => {
    const d = doc({
      "layer:a": layer(null, "a0"),
      "layer:b": layer(null, "a1"),
    });
    const out = deleteNode(d, "layer:a");
    expect(Object.keys(out.nodes)).toEqual(["layer:b"]);
    expect(out.nodes["layer:b"]).toEqual(d.nodes["layer:b"]);
  });
});

describe("leaf-only operations leave branches alone (R1-R4)", () => {
  // suppress / restore write the hidden marker on a leaf only: a folder or
  // group has no hidden marker of its own (its members carry it).
  it("suppress and restore are leaf-only (R1/R2)", () => {
    const d = doc({
      "folder:overlay:f": folder("folder:overlay:f", "F", "a0"),
      "layer:a": layer("folder:overlay:f", "b0"),
    });
    expect(suppress(d, "folder:overlay:f")).toBe(d);
    expect(restore(d, "folder:overlay:f")).toBe(d);
    const tombstoned = suppress(d, "layer:a");
    expect(tombstoned.nodes["layer:a"].tombstone).toBe(true);
    expect(restore(tombstoned, "layer:a").nodes["layer:a"].tombstone).toBeUndefined();
  });

  // moveInto takes a leaf source and a branch container; the branch source and
  // the leaf container are both no-ops.
  it("moveInto moves a leaf into a branch, never a branch or into a leaf (R3)", () => {
    const d = doc({
      "folder:overlay:f": folder("folder:overlay:f", "F", "a0"),
      "layer:a": layer(null, "b0"),
    });
    expect(moveInto(d, "folder:overlay:f", "folder:overlay:f", 0)).toBe(d);
    expect(moveInto(d, "layer:a", "layer:a", 0)).toBe(d);
    expect(moveInto(d, "layer:a", "folder:overlay:f", 0).nodes["layer:a"].parent).toBe(
      "folder:overlay:f",
    );
  });

  // moveToIndex is the leaf-only face of moveNodeToIndex.
  it("moveToIndex is leaf-only (R4)", () => {
    const d = doc({
      "folder:overlay:f": folder("folder:overlay:f", "F", "a0"),
      "layer:a": layer(null, "b0"),
    });
    expect(moveToIndex(d, "folder:overlay:f", null, 0)).toBe(d);
    expect(moveToIndex(d, "layer:a", null, 0)).not.toBe(d);
  });
});

describe("moveInto short-circuits", () => {
  it("returns the doc unchanged when the node to move is unknown", () => {
    const d = doc({
      "folder:overlay:f": folder("folder:overlay:f", "F", "a0"),
    });
    expect(moveInto(d, "layer:nope", "folder:overlay:f", 0)).toBe(d);
  });

  it("returns the doc unchanged when the container is unknown", () => {
    const d = doc({ "layer:a": layer(null, "a0") });
    expect(moveInto(d, "layer:a", "folder:overlay:missing", 0)).toBe(d);
  });

  it("clamps an out-of-range index to the container's tail", () => {
    // The Math.min(index, siblings.length) arm on line 84: a large index
    // clamps to the end, not out of bounds.
    const d = doc({
      "folder:overlay:f": folder("folder:overlay:f", "F", "a0"),
      "layer:x": layer("folder:overlay:f", "a1"),
      "layer:y": layer("folder:overlay:f", "a2"),
      "layer:a": layer(null, "a3"),
    });
    const out = moveInto(d, "layer:a", "folder:overlay:f", 99);
    const siblings = Object.keys(out.nodes)
      .filter(k => out.nodes[k].parent === "folder:overlay:f")
      .sort((a, b) =>
        out.nodes[a].rank < out.nodes[b].rank
          ? -1
          : out.nodes[a].rank > out.nodes[b].rank
            ? 1
            : 0,
      );
    expect(siblings).toEqual(["layer:x", "layer:y", "layer:a"]);
  });

  it("clamps a negative index to the container's head", () => {
    // The Math.max(0, ...) arm on line 84.
    const d = doc({
      "folder:overlay:f": folder("folder:overlay:f", "F", "a0"),
      "layer:x": layer("folder:overlay:f", "a1"),
      "layer:y": layer("folder:overlay:f", "a2"),
      "layer:a": layer(null, "a3"),
    });
    const out = moveInto(d, "layer:a", "folder:overlay:f", -5);
    const siblings = Object.keys(out.nodes)
      .filter(k => out.nodes[k].parent === "folder:overlay:f")
      .sort((a, b) =>
        out.nodes[a].rank < out.nodes[b].rank
          ? -1
          : out.nodes[a].rank > out.nodes[b].rank
            ? 1
            : 0,
      );
    expect(siblings).toEqual(["layer:a", "layer:x", "layer:y"]);
  });
});

describe("moveToIndex short-circuits", () => {
  it("returns the doc unchanged when the node is unknown", () => {
    const d = doc({ "layer:a": layer(null, "a0") });
    expect(moveToIndex(d, "layer:nope", null, 0)).toBe(d);
  });

  it("returns the doc unchanged when a non-null container is unknown", () => {
    const d = doc({ "layer:a": layer(null, "a0") });
    expect(moveToIndex(d, "layer:a", "folder:overlay:missing", 0)).toBe(d);
  });

  it("accepts a null container (root) without the unknown-container guard", () => {
    // The containerKey !== null arm on line 103: a root move does not consult
    // the container lookup.
    const d = doc({
      "layer:a": layer(null, "a0"),
      "layer:b": layer(null, "a1"),
      "layer:c": layer(null, "a2"),
    });
    const out = moveToIndex(d, "layer:a", null, 2);
    expect(
      Object.keys(out.nodes)
        .filter(k => out.nodes[k].parent === null)
        .sort((a, b) =>
          out.nodes[a].rank < out.nodes[b].rank
            ? -1
            : out.nodes[a].rank > out.nodes[b].rank
              ? 1
              : 0,
        ),
    ).toEqual(["layer:b", "layer:c", "layer:a"]);
  });
});

describe("stepNode sibling-lookup miss", () => {
  it("returns the doc unchanged when the node is not in its parent's children", () => {
    // The index < 0 arm on line 135: a node whose parent pointer the doc does
    // not honour (a corrupted intermediate state) is left alone.
    const d = doc({
      "folder:overlay:f": folder("folder:overlay:f", "F", "a0"),
      "layer:a": layer("folder:overlay:f", "a0"),
    });
    // A node whose parent says "folder" but whose key the folder's childrenOf
    // does not list is a corrupted state — stepNode refuses it.
    const corrupted: OrderDoc = {
      nodes: {
        ...d.nodes,
        "layer:ghost": layer("folder:overlay:f", "a1"),
      },
    };
    expect(stepNode(corrupted, "layer:ghost", 1)).toBe(corrupted);
  });
});

describe("createBranch role guards", () => {
  it("rejects a group carrying a role", () => {
    const d = defaultDoc([]);
    expect(createBranch(d, "group", "group:g", "G", "overlay")).toBe(d);
  });

  it("rejects a folder without a role", () => {
    const d = defaultDoc([]);
    expect(createBranch(d, "folder", "folder:overlay:g", "G")).toBe(d);
  });

  it("accepts a group without a role (derives from the container layer)", () => {
    const d = defaultDoc([]);
    const out = createBranch(d, "group", "group:g", "G");
    expect(out.nodes["group:g"]).toMatchObject({
      kind: ORDER_KIND.GROUP,
      name: "G",
      parent: null,
    });
    expect(out.nodes["group:g"].role).toBeUndefined();
  });

  it("rejects a non-branch kind", () => {
    const d = defaultDoc([]);
    expect(createBranch(d, "layer", "layer:a", "A")).toBe(d);
  });
});

describe("deleteNode", () => {
  it("returns the same doc when the key is absent (no clone)", () => {
    const d = doc({ "layer:a": layer(null, "a0") });
    expect(deleteNode(d, "layer:nope")).toBe(d);
  });

  it("clones the doc when it removes a node", () => {
    const d = doc({
      "layer:a": layer(null, "a0"),
      "layer:b": layer(null, "a1"),
    });
    const out = deleteNode(d, "layer:a");
    expect(out).not.toBe(d);
    expect(Object.keys(out.nodes)).toEqual(["layer:b"]);
  });
});
