// test/js/guard/nested-depth-clamp — the order doc may be deeper than the panel, but the projection never is.
import { overDepthDoc, overDepthKeys } from "./shared/depthClampCheck.js";
import { nonVacuous } from "./shared/guardHygiene.js";
import { describe, expect, it, vi } from "vitest";
import {
  ORDER_MAX_DEPTH,
  layerKeyOf,
  orderDepth,
  parsePersistedFilter,
  resolveView,
  sanitizeOrderDoc,
} from "#core/layer/index.js";

describe("nested depth clamp", () => {
  it("clamps depth-4 input to the render cap without losing the subtree", () => {
    // invariant-red: test:clamps depth-4 input to the render cap without losing the subtree
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const before = overDepthDoc();
      expect(orderDepth(before, layerKeyOf("x"))).toBe(4);
      // The same predicate the clamp must satisfy reports on the raw input, so
      // the post-clamp assertion below cannot pass on a checker that never fails.
      expect(nonVacuous(overDepthKeys(before), "pre-clamp over-depth nodes")).toEqual([
        layerKeyOf("x"),
      ]);
      const out = sanitizeOrderDoc(before, parsePersistedFilter);
      expect(out).not.toBeNull();
      expect(ORDER_MAX_DEPTH).toBe(3);
      expect(overDepthKeys(out!)).toEqual([]);
      // The leaf was promoted, not deleted; the sibling outside the subtree
      // and the containers themselves survive.
      expect(out!.nodes[layerKeyOf("x")]?.parent).toBe("folder:overlay:g");
      expect(out!.nodes[layerKeyOf("a")]).toBeDefined();
      expect(out!.nodes["folder:overlay:f"]).toBeDefined();
      expect(out!.nodes["folder:overlay:g"]).toBeDefined();
      expect(out!.nodes["folder:overlay:h"]).toBeDefined();
    } finally {
      warn.mockRestore();
    }
  });

  it("the resolved projection stays within the cap and keeps every leaf", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const out = sanitizeOrderDoc(overDepthDoc(), parsePersistedFilter)!;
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
