// test/js/core/layer/order/command.partial.test.ts — command short-circuit arms.
//
// The aggregate suite reaches most command no-ops through one branch; these
// cases pin the arms it reaches only by accident: moveInto's unknown-node and
// unknown-container guards, moveToIndex's same guards, stepNode's sibling
// lookup miss, createBranch's role-carrying group and role-less folder rejects,
// resetOrder's invalid-default clone, and dropNode's clone-on-miss.
import { describe, expect, it } from "vitest";
import {
  ORDER_KIND,
  type OrderDoc,
  createBranch,
  dropNode,
  emptyOrderDoc,
  isOrderDoc,
  moveInto,
  moveToIndex,
  resetOrder,
  stepNode,
} from "#core/layer/index.js";

const doc = (nodes: OrderDoc["nodes"]): OrderDoc => ({ nodes });

const layer = (parent: string | null, rank: string) => ({
  kind: ORDER_KIND.LAYER,
  parent,
  rank,
});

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
      .sort((a, b) => out.nodes[a].rank.localeCompare(out.nodes[b].rank));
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
      .sort((a, b) => out.nodes[a].rank.localeCompare(out.nodes[b].rank));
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
        .sort((a, b) => out.nodes[a].rank.localeCompare(out.nodes[b].rank)),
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
    const d = emptyOrderDoc();
    expect(createBranch(d, "group", "group:g", "G", "overlay")).toBe(d);
  });

  it("rejects a folder without a role", () => {
    const d = emptyOrderDoc();
    expect(createBranch(d, "folder", "folder:overlay:g", "G")).toBe(d);
  });

  it("accepts a group without a role (derives from the container layer)", () => {
    const d = emptyOrderDoc();
    const out = createBranch(d, "group", "group:g", "G");
    expect(out.nodes["group:g"]).toMatchObject({
      kind: ORDER_KIND.GROUP,
      name: "G",
      parent: null,
    });
    expect(out.nodes["group:g"].role).toBeUndefined();
  });

  it("rejects a non-branch kind", () => {
    const d = emptyOrderDoc();
    expect(createBranch(d, "layer", "layer:a", "A")).toBe(d);
  });
});

describe("resetOrder default handling", () => {
  it("clones a valid default document", () => {
    const defaults = doc({ "layer:a": layer(null, "a0") });
    const out = resetOrder(defaults);
    expect(out).not.toBe(defaults);
    expect(isOrderDoc(out)).toBe(true);
    expect(out.nodes["layer:a"]).toEqual(defaults.nodes["layer:a"]);
  });

  it("returns an empty doc for an invalid default (preserving the guard)", () => {
    // The isOrderDoc check on line 201: an invalid default falls back to empty
    // rather than being cloned.
    const invalid = { nodes: { "layer:a": { kind: "layer", parent: null } } };
    const out = resetOrder(invalid as unknown as OrderDoc);
    expect(out).toEqual(emptyOrderDoc());
  });
});

describe("dropNode", () => {
  it("returns the same doc when the key is absent (no clone)", () => {
    const d = doc({ "layer:a": layer(null, "a0") });
    expect(dropNode(d, "layer:nope")).toBe(d);
  });

  it("clones the doc when it removes a node", () => {
    const d = doc({
      "layer:a": layer(null, "a0"),
      "layer:b": layer(null, "a1"),
    });
    const out = dropNode(d, "layer:a");
    expect(out).not.toBe(d);
    expect(Object.keys(out.nodes)).toEqual(["layer:b"]);
  });
});
