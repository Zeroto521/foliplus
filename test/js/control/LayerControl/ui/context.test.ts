import { describe, expect, it } from "vitest";
import type { LayerInfo } from "#foliplus/core/layer/index.js";
import { dom } from "#platform/dom.js";
import * as CONST from "#control/LayerControl/const.js";
import {
  ATTRS_ROW_WRAP_CHARS,
  applyNameProjection,
  isKeyboardVisibleFocus,
  owningRow,
  setLabelTitle,
  updateItemLabel,
} from "#control/LayerControl/ui/context.js";

describe("ui/context", () => {
  it("owningRow resolves a child control to its layer row", () => {
    const row = document.createElement("div");
    row.className = CONST.CLASSES.LAYER_ITEM;
    const child = document.createElement("input");
    row.appendChild(child);
    document.body.appendChild(row);
    expect(owningRow(child)).toBe(row);
    expect(owningRow(document.body)).toBeNull();
    row.remove();
  });

  it("isKeyboardVisibleFocus is false in jsdom (no :focus-visible)", () => {
    const el = document.createElement("button");
    expect(isKeyboardVisibleFocus(el)).toBe(false);
  });

  it("ATTRS_ROW_WRAP_CHARS is a positive width threshold", () => {
    expect(ATTRS_ROW_WRAP_CHARS).toBeGreaterThan(0);
  });

  it("applyNameProjection writes the name onto layerInfo when it differs", () => {
    const layerInfo = { id: "a", name: "old" } as LayerInfo;
    applyNameProjection(layerInfo, null, "new");
    expect(layerInfo.name).toBe("new");
  });

  it("applyNameProjection skips the write when the name already matches", () => {
    const layerInfo = { id: "a", name: "same" } as LayerInfo;
    applyNameProjection(layerInfo, null, "same");
    expect(layerInfo.name).toBe("same");
  });

  it("applyNameProjection is a no-op when both layerInfo and item are missing", () => {
    expect(applyNameProjection(null, null, "x")).toBeUndefined();
  });
});

describe("updateItemLabel", () => {
  it("updates the label text, its resident title, and the checkbox aria-label", () => {
    const item = dom.el("div", { "data-layer-id": "a" });
    item.appendChild(dom.el("label", null, "Old"));
    const checkbox = dom.el("input", { type: "checkbox" }) as HTMLInputElement;
    const colorInput = dom.el("input", { type: "color" }) as HTMLInputElement;
    item.appendChild(checkbox);
    item.appendChild(colorInput);
    document.body.appendChild(item);

    const label = updateItemLabel(item, "New");
    expect(label?.textContent).toBe("New");
    // The label keeps the whole name as its resident tooltip: a rename
    // repaints through this write point, so the title must follow the text.
    expect(label?.title).toBe("New");
    expect(checkbox.getAttribute("aria-label")).toBe("New");
    // The tooltip slot stays the Select/Deselect label — a layer name in
    // there reads as a tooltip for the wrong control.
    expect(checkbox.title).toBe("");
    // A row with both toggles keeps the color input as a separate control.
    expect(colorInput.getAttribute("aria-label")).toBeNull();
    expect(colorInput.title).toBe("");
  });

  it("updates the color input's aria-label when the row has no checkbox", () => {
    // The color basemap row's only toggle is the swatch, so it must be the
    // one that announces the rename — otherwise assistive tech keeps reading
    // the locale default after a rename.
    const item = dom.el("div", { "data-layer-id": "color" });
    item.appendChild(dom.el("label", null, "Old"));
    const colorInput = dom.el("input", { type: "color" }) as HTMLInputElement;
    colorInput.setAttribute("aria-label", "Old");
    item.appendChild(colorInput);
    document.body.appendChild(item);

    const label = updateItemLabel(item, "New");

    expect(label?.title).toBe("New");
    expect(colorInput.getAttribute("aria-label")).toBe("New");
    // `title` is the tooltip slot, not the name — a rename must not move
    // into it.
    expect(colorInput.title).toBe("");
  });

  it("updates just the label when the item has no checkbox", () => {
    const item = dom.el("div", null);
    item.appendChild(dom.el("label", null, "OnlyLabel"));
    const label = updateItemLabel(item, "Renamed");
    expect(label?.textContent).toBe("Renamed");
    expect(label?.title).toBe("Renamed");
  });

  it("removes the title for an empty name instead of writing an empty one", () => {
    // An empty title attribute would swallow the row tooltip on hover, so the
    // empty-name defense steps aside rather than blanking.
    const item = dom.el("div", null);
    const label = dom.el("label", null, "Old") as HTMLLabelElement;
    label.title = "Old";
    item.appendChild(label);

    updateItemLabel(item, "");

    expect(label.textContent).toBe("");
    expect(label.hasAttribute("title")).toBe(false);
  });

  it("returns null for a null item or a label-less item", () => {
    expect(updateItemLabel(null, "x")).toBeNull();
    expect(updateItemLabel(dom.el("div"), "x")).toBeNull();
  });

  it("returns null when the label itself is absent", () => {
    const item = dom.el("div", { "data-layer-id": "b" });
    item.appendChild(dom.el("input", { type: "checkbox" }));
    expect(updateItemLabel(item, "x")).toBeNull();
  });
});

describe("setLabelTitle", () => {
  it("is a no-op for a null label", () => {
    // The row rebuild calls this with the label it just looked up, which can be
    // null when the row carries no label element. A null must not throw.
    expect(() => setLabelTitle(null, "Roads")).not.toThrow();
    expect(() => setLabelTitle(null, "")).not.toThrow();
  });

  it("sets the title when a name is given and clears it on an empty name", () => {
    const label = dom.el("label");
    setLabelTitle(label as HTMLLabelElement, "Roads");
    expect(label.title).toBe("Roads");
    setLabelTitle(label as HTMLLabelElement, "");
    expect(label.hasAttribute("title")).toBe(false);
  });
});
