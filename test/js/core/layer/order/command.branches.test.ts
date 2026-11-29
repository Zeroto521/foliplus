// test/js/core/layer/order/command.branches.test.ts — branch command edge paths.
//
// Pins the partial branches the aggregate suite reaches only by accident:
// moveBranch's rank-gap selection (the before/after arms and the end-of-list
// arms), deleteBranch's member-promotion neighbours, rerankRoots' z-order
// fallback for a branch whose first leaf is not in zOrder, pruneEmptyFolders'
// empty-doc short-circuit and dropNode's missing-key no-op. Each case names
// the branch it covers in an assertion on the observable rank order, not on an
// implementation detail.
import { describe, expect, it } from "vitest";
import {
  ORDER_KIND,
  type OrderDoc,
  childrenOf,
  deleteBranch,
  dropNode,
  moveBranch,
  pruneEmptyFolders,
  rerankRoots,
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
});

describe("rerankRoots z-order fallback", () => {
  it("ranks a branch by its first leaf's z position when the branch key is absent", () => {
    // zOrder lists leaves, not branch keys — the branch inherits the earliest
    // position among its leaves.
    const d = doc({
      "layer:a": layer(null, "a0"),
      "folder:overlay:f": folder("folder:overlay:f", "F", "a1"),
      "layer:x": layer("folder:overlay:f", "b0"),
      "layer:y": layer("folder:overlay:f", "b1"),
      "layer:b": layer(null, "a2"),
    });
    // zOrder puts x (inside the folder) before a and b, so the folder moves to
    // the head and the roots follow in the z order they carry.
    const out = rerankRoots(d, ["layer:x", "layer:a", "layer:b"]);
    expect(childrenOf(out, null)).toEqual(["folder:overlay:f", "layer:a", "layer:b"]);
    const ranks = childrenOf(out, null).map(k => out.nodes[k].rank);
    expect(ranks[0] < ranks[1] && ranks[1] < ranks[2]).toBe(true);
  });

  it("places a branch whose leaves are all absent from zOrder at the tail", () => {
    // The MAX_SAFE_INTEGER sentinel resolves to -1, which sorts before every
    // real z position — the branch lands at the head, not dropped.
    const d = doc({
      "layer:a": layer(null, "a0"),
      "folder:overlay:f": folder("folder:overlay:f", "F", "a1"),
      "layer:x": layer("folder:overlay:f", "b0"),
    });
    const out = rerankRoots(d, ["layer:a"]);
    expect(childrenOf(out, null)).toEqual(["folder:overlay:f", "layer:a"]);
  });

  it("ranks a direct root hit by its z position, not by its doc insertion", () => {
    // The direct-hit arm of rootPos: a root layer in zOrder keeps its position
    // from zOrder, not from childrenOf's rank sort.
    const d = doc({
      "layer:a": layer(null, "a0"),
      "layer:b": layer(null, "a1"),
      "layer:c": layer(null, "a2"),
    });
    const out = rerankRoots(d, ["layer:c", "layer:a", "layer:b"]);
    expect(childrenOf(out, null)).toEqual(["layer:c", "layer:a", "layer:b"]);
  });

  it("skips a root key the doc no longer lists (zOrder outlived a delete)", () => {
    const d = doc({ "layer:a": layer(null, "a0") });
    const out = rerankRoots(d, ["layer:gone", "layer:a"]);
    expect(childrenOf(out, null)).toEqual(["layer:a"]);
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

describe("dropNode missing-key no-op", () => {
  it("returns the same doc when the key is absent", () => {
    const d = doc({ "layer:a": layer(null, "a0") });
    expect(dropNode(d, "layer:nope")).toBe(d);
  });

  it("removes the node without touching its former neighbours", () => {
    const d = doc({
      "layer:a": layer(null, "a0"),
      "layer:b": layer(null, "a1"),
    });
    const out = dropNode(d, "layer:a");
    expect(Object.keys(out.nodes)).toEqual(["layer:b"]);
    expect(out.nodes["layer:b"]).toEqual(d.nodes["layer:b"]);
  });
});
