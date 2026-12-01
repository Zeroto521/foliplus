// test/js/control/LayerControl/ui/listPanel/rowOrder.cost — one drag must not
// re-project the registry. The removed second judgments each called
// groupByFolder(ui.c.layers, ...) once per role; every surviving read goes
// through the single orderView() projection, and this pins its call count.
import { dragEvent, folderFixture, folderRowOf, rowOf } from "./drag.fixture.js";
import { describe, expect, it, vi } from "vitest";
import {
  handleDragOver,
  handleDragStart,
  handleDrop,
} from "#control/LayerControl/ui/listPanel/index.js";

describe("row order projection cost", () => {
  it("uses a bounded number of View reads for one drag", () => {
    const { ui } = folderFixture(["a", "b"]);
    const spy = vi.spyOn(ui.c, "orderView");
    try {
      handleDragStart(ui, dragEvent(rowOf(ui, "a1"), { effectAllowed: "move" }));
      handleDragOver(ui, dragEvent(rowOf(ui, "b1"), { dropEffect: "move" }));
      handleDrop(ui, dragEvent(folderRowOf(ui, "b"), {}, 118));
      // One projection per drag-phase read (hover, commit, and the derived
      // rebuild it triggers). A second per-role registry projection would add
      // O(roles) calls here and is banned by row-order-invariance anyway.
      console.log("row-order cost: orderView calls per drag =", spy.mock.calls.length);
      expect(spy.mock.calls.length).toBeLessThanOrEqual(8);
      expect(spy.mock.calls.length).toBeGreaterThan(0);
    } finally {
      spy.mockRestore();
    }
  });
});
