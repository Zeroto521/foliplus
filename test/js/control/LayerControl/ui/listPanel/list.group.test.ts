// test/js/control/LayerControl/ui/listPanel/list.group — non-layer order entries.
import { attachedPanel, initFixture } from "../fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ORDER_KIND } from "#core/layer/index.js";
import type { LayerInfo } from "#core/layer/model/layer.js";
import * as CONST from "#control/LayerControl/const.js";
import {
  renderInitialList,
  syncRowOrder,
} from "#control/LayerControl/ui/listPanel/index.js";

describe("ui/list group order entries", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("skips a group entry without dropping the layer rows around it", () => {
    const { manager, ui } = initFixture({
      data: [
        { id: "before", name: "before", role: "overlay" },
        { id: "grouped", name: "grouped", role: "overlay" },
        { id: "after", name: "after", role: "overlay" },
      ],
    });
    const before = manager.layers.find(layer => layer.id === "before") as LayerInfo;
    const grouped = manager.layers.find(layer => layer.id === "grouped") as LayerInfo;
    const after = manager.layers.find(layer => layer.id === "after") as LayerInfo;
    const view = ui.c.orderView();
    vi.spyOn(ui.c, "orderView").mockReturnValue({
      ...view,
      entries: {
        ...view.entries,
        overlay: [
          { kind: ORDER_KIND.LAYER, layer: before },
          {
            kind: ORDER_KIND.GROUP,
            key: "group:grouped",
            name: "Grouped",
            depth: 1,
            members: [grouped],
          },
          { kind: ORDER_KIND.LAYER, layer: after },
        ],
      },
    });

    renderInitialList(ui);

    const layerRows = () =>
      Array.from(
        attachedPanel(ui).querySelectorAll<HTMLElement>(
          `${CONST.SEL.LAYER_ITEM}[${CONST.DATA.LAYER_ID}][data-layer-type="overlay"]`,
        ),
      ).map(row => row.getAttribute(CONST.DATA.LAYER_ID));

    // A group is neither a folder row nor a root layer row. The defensive
    // guards must skip it without losing the valid layer entries on either side.
    expect(layerRows()).toEqual(["before", "after"]);
    expect(
      attachedPanel(ui).querySelector(`[${CONST.DATA.ORDER_KEY}^="group:"]`),
    ).toBeNull();

    const panel = attachedPanel(ui);
    const beforeRow = panel.querySelector(`[${CONST.DATA.LAYER_ID}="before"]`)!;
    const afterRow = panel.querySelector(`[${CONST.DATA.LAYER_ID}="after"]`)!;
    panel.insertBefore(afterRow, beforeRow);

    syncRowOrder(ui);

    expect(layerRows()).toEqual(["before", "after"]);
  });
});
