// test/js/control/LayerControl/controller.notifyDataChanged.test.ts — the notifyDataChanged funnel cascades the filter snapshot and the row count.
import { asLayer } from "#test/core/fixture.js";
import { between } from "./controller.fixture.js";
import { initFixture } from "./ui/fixture.js";
import { describe, expect, it, vi } from "vitest";
import { EVENTS } from "#core/event/index.js";
import { FILTER_SOURCE } from "#core/layer/index.js";
import * as CONST from "#control/LayerControl/const.js";

describe("notifyDataChanged filter cascade", () => {
  it("notifyDataChanged cascades filter snapshot and row count", () => {
    // A mutable group: registration sees zero leaves, addData pushes three.
    const leaves: L.Layer[] = [];
    const group = {
      options: {},
      eachLayer: (fn: (leaf: L.Layer) => void) => leaves.forEach(fn),
    };
    Object.setPrototypeOf(group, new window.L.Path());
    const { manager, ui } = initFixture({
      data: [
        {
          id: "dyn",
          name: "Dyn",
          role: "overlay",
          layer: asLayer(group),
        },
      ],
    });

    // filter layer 2: the user condition is the doc's only filter content.
    manager.setLayerFilter("dyn", between("value", [2, 5]));
    const filtersBefore = JSON.stringify(
      manager.getFilterValue("dyn", FILTER_SOURCE.GENERIC) ?? null,
    );

    // filter layer 1: a host declaration is a declaration, never a doc write.
    manager.setFilterDeclaration(
      "dyn",
      FILTER_SOURCE.GENERIC,
      between("value", [4, 6]),
    );
    expect(
      JSON.stringify(manager.getFilterValue("dyn", FILTER_SOURCE.GENERIC) ?? null),
    ).toBe(filtersBefore);

    const rowCount = (): string =>
      (
        ui.uiContainer!.querySelector(
          `[${CONST.DATA.LAYER_ID}="dyn"] .${CONST.CLASSES.COUNT_COL}`,
        ) as HTMLElement
      ).textContent?.trim() ?? "";
    expect(rowCount()).toBe("0");

    // addData: three geometry leaves arrive after registration.
    const elements: HTMLElement[] = [];
    for (const value of [1, 3, 9]) {
      const element = document.createElement("path");
      elements.push(element);
      const leaf = new window.L.CircleMarker([0, 0]) as L.Layer;
      // Real L.CircleMarker is coordinate-capable; the shared geometry
      // predicate classifies point leaves by getLatLng, not by class name.
      (leaf as unknown as { getLatLng: () => { lat: number; lng: number } }).getLatLng =
        () => ({ lat: 0, lng: 0 });
      (leaf as unknown as { feature: unknown }).feature = { properties: { value } };
      (leaf as unknown as { getElement: () => HTMLElement }).getElement = () => element;
      leaves.push(leaf);
    }

    const contentEvents = vi.fn();
    manager.events.on(EVENTS.LAYER_CONTENT_CHANGED, contentEvents);
    // The projection itself is proven by the hidden set + classList reads
    // below; no private-index spy remains needed.
    const revisionBefore = ui.c.filterCache.getRevision("dyn");

    manager.notifyDataChanged("dyn");

    // filter layer 3: the engine is re-derived from the View.
    expect(ui.c.filterCache.getRevision("dyn")).toBeGreaterThan(revisionBefore);
    expect(ui.c.filterCache.getFeatures("dyn")?.total).toBe(3);
    const hidden = manager.hiddenFilterQuery.filterSetOf("dyn")!;
    expect(hidden.size).toBe(2);
    expect(hidden.has(leaves[0])).toBe(true);
    expect(hidden.has(leaves[1])).toBe(false);
    expect(hidden.has(leaves[2])).toBe(true);
    expect(
      elements.map(element => element.classList.contains(CONST.CLASSES.FILTER_HIDDEN)),
    ).toEqual([true, false, true]);

    // filter layer 2: notifyDataChanged wrote no feature data and no declaration.
    expect(
      JSON.stringify(manager.getFilterValue("dyn", FILTER_SOURCE.GENERIC) ?? null),
    ).toBe(filtersBefore);

    // One fact, one terminal event, one projection, one row repaint.
    expect(rowCount()).toBe("1");
    expect(contentEvents).toHaveBeenCalledTimes(1);
  });
});
