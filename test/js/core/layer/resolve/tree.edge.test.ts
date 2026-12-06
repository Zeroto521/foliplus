// test/js/core/layer/resolve/tree.edge.test.ts — drive the resolver's edge branches
// (declaration-order tie-break, unknown keys, depth cap, missing names).
import { describe, expect, it } from "vitest";
import {
  ORDER_KIND,
  type OrderDoc,
  childrenOf,
  resolveView,
} from "#core/layer/index.js";

const doc = (nodes: OrderDoc["nodes"]): OrderDoc => ({ nodes });

const alwaysPresent = () => true;

describe("resolve edges", () => {
  it("childrenOf breaks a rank tie by id when the explicit order lacks the nodes", () => {
    const d = doc({
      "layer:b": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
    });
    // Both nodes have equal rank and are absent from the explicit order, so
    // the tie-break falls through to the id comparison.
    const out = childrenOf(d, null, ["other"]);
    expect(out).toEqual(["layer:a", "layer:b"]);
  });

  it("childrenOf uses the declaration order index when present", () => {
    const d = doc({
      "layer:b": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
      "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a1" },
    });
    const out = childrenOf(d, null, ["layer:b", "layer:a"]);
    expect(out).toEqual(["layer:b", "layer:a"]);
  });

  it("resolveView defaults a missing branch name to empty", () => {
    const d = doc({
      "folder:overlay:f": {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank: "a0",
        role: "overlay",
      },
    });
    const view = resolveView(d, alwaysPresent);
    expect(view.branches[0].name).toBe("");
  });
});
