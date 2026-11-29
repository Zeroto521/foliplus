// test/js/guard/nested-depth-clamp — the order doc may be deeper than the panel, but the projection never is.
import { describe, expect, it, vi } from "vitest";
import {
  ORDER_MAX_DEPTH,
  type OrderDoc,
  layerKeyOf,
  orderDepth,
  resolveView,
  sanitizeOrderDoc,
} from "#core/layer/index.js";
import { ORDER_KIND } from "#core/layer/model/kind.js";

/** f(1) → g(2) → x(3): a legal write path never creates this, but a stale or
 *  hand-edited doc can. The clamp must promote the leaf and keep the subtree. */
const deepDoc = (): OrderDoc => ({
  nodes: {
    "folder:overlay:f": {
      kind: ORDER_KIND.FOLDER,
      parent: null,
      rank: "a0",
      name: "F",
      role: "overlay",
    },
    "folder:overlay:g": {
      kind: ORDER_KIND.FOLDER,
      parent: "folder:overlay:f",
      rank: "a0",
      name: "G",
      role: "overlay",
    },
    [layerKeyOf("x")]: {
      kind: ORDER_KIND.LAYER,
      parent: "folder:overlay:g",
      rank: "a0",
    },
    [layerKeyOf("a")]: {
      kind: ORDER_KIND.LAYER,
      parent: null,
      rank: "a1",
    },
  },
});

describe("nested depth clamp", () => {
  it("clamps depth-3 input to the render cap without losing the subtree", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const before = deepDoc();
      expect(orderDepth(before, layerKeyOf("x"))).toBe(3);
      const out = sanitizeOrderDoc(before);
      expect(out).not.toBeNull();
      expect(ORDER_MAX_DEPTH).toBe(2);
      for (const key of Object.keys(out!.nodes)) {
        expect(orderDepth(out!, key)).toBeLessThanOrEqual(ORDER_MAX_DEPTH);
      }
      // The leaf was promoted, not deleted; the sibling outside the subtree
      // and the containers themselves survive.
      expect(out!.nodes[layerKeyOf("x")]?.parent).toBe("folder:overlay:f");
      expect(out!.nodes[layerKeyOf("a")]).toBeDefined();
      expect(out!.nodes["folder:overlay:f"]).toBeDefined();
      expect(out!.nodes["folder:overlay:g"]).toBeDefined();
    } finally {
      warn.mockRestore();
    }
  });

  it("the resolved projection stays within the cap and keeps every leaf", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const out = sanitizeOrderDoc(deepDoc())!;
      const view = resolveView(out, () => true);
      expect(view.rows.length).toBeGreaterThan(0);
      expect(Math.max(...view.rows.map(row => row.depth))).toBeLessThanOrEqual(
        ORDER_MAX_DEPTH,
      );
      expect(view.leaves).toEqual(
        expect.arrayContaining([layerKeyOf("x"), layerKeyOf("a")]),
      );
    } finally {
      warn.mockRestore();
    }
  });
});
