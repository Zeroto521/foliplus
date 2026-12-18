// test/js/control/LayerControl/ui/listPanel/rowView.type.test.ts — row type icon/key and count under the geometry-family contract.
import { initFixture } from "../fixture.js";
import RealLeaflet from "leaflet";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as SVGs from "#control/LayerControl/icon.js";
import { buildRowCell } from "#control/LayerControl/ui/listPanel/index.js";

// Leaflet's module entry assigns window.L = its exports, and initFixture then
// swaps the fixture classes onto that same object. Capture the real
// constructors before any fixture installs its mocks.
const RealMarker = RealLeaflet.Marker;
const RealCircleMarker = RealLeaflet.CircleMarker;

describe("row type icon follows the geometry family, count stays the census", () => {
  let manager: any;
  let ui: any;

  afterEach(() => {
    manager?.destroy?.();
    ui?.uiContainer?.remove();
    manager = undefined;
    ui = undefined;
  });

  const leafGroup = (...leaves: unknown[]) => ({
    options: {},
    eachLayer: (fn: (l: unknown) => void) => leaves.forEach(fn),
    getBounds: vi.fn(),
  });

  const rowFor = (id: string, ...leaves: unknown[]) => {
    const r = initFixture({
      data: [{ id, name: id, role: "overlay", layer: leafGroup(...leaves) }],
    });
    manager = r.manager;
    ui = r.ui;
    return buildRowCell(ui, manager.layerRegistry.get(id)!);
  };

  it("shows the point icon and geometry count for a pure bare-Marker layer", () => {
    const cell = rowFor("bare-markers", new RealMarker([1, 2]), new RealMarker([3, 4]));
    expect(cell.typeSvg).toBe(SVGs.ICON_POINT);
    expect(cell.typeLabel).toBe("LayerControl.type_point");
    expect(cell.countText).toBe("2");
  });

  it("treats Marker + CircleMarker as one point family", () => {
    const cell = rowFor(
      "point-mix",
      new RealMarker([1, 2]),
      new RealCircleMarker([3, 4], {}),
    );
    expect(cell.typeSvg).toBe(SVGs.ICON_POINT);
    expect(cell.typeLabel).toBe("LayerControl.type_point");
    expect(cell.countText).toBe("2");
  });

  it("shows the unknown glyph for mixed point + polygon while the count stays the census", () => {
    const cell = rowFor(
      "mixed",
      new RealMarker([1, 2]),
      new RealCircleMarker([3, 4], {}),
      new window.L.Polygon(),
    );
    expect(cell.typeSvg).toBe(SVGs.ICON_UNKNOWN);
    expect(cell.typeLabel).toBe("LayerControl.type_unknown");
    expect(cell.countText).toBe("3");
  });

  it("shows the unknown glyph for line + polygon and counts both", () => {
    const cell = rowFor("mixed-paths", new window.L.Polyline(), new window.L.Polygon());
    expect(cell.typeSvg).toBe(SVGs.ICON_UNKNOWN);
    expect(cell.typeLabel).toBe("LayerControl.type_unknown");
    expect(cell.countText).toBe("2");
  });
});
