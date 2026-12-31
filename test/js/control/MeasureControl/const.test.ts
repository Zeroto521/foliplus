import { describe, expect, it } from "vitest";
import { DEL_ICON_SELECTOR } from "#core/leaflet/index.js";
import { generateId } from "#core/lifecycle/index.js";
import { PANEL_CLASS } from "#ui/index.js";
import * as CONST from "#control/MeasureControl/const.js";

describe("TIMING", () => {
  it("defines timing constants", () => {
    expect(CONST.TIMING.CLICK_COOLDOWN).toBe(300);
    expect(CONST.TIMING.FINALIZE_DELAY).toBe(50);
  });
});

describe("DEL_ICON", () => {
  it("reads the shared delete-icon selector from core", () => {
    // The glyph/offset are private to core/leaflet/delicon; what crosses the
    // control boundary is the selector, and it must be the core one.
    expect(CONST.SEL.DEL_ICON).toBe(DEL_ICON_SELECTOR);
  });
});

describe("LABEL anchors", () => {
  const cy = CONST.LABEL.CENTROID_ANCHOR[1];

  it("is horizontally centered on the centroid point", () => {
    expect(CONST.LABEL.CENTROID_ANCHOR[0]).toBe(0);
  });

  it("anchors the label chip above the point so it covers the center dot", () => {
    // The centroid label and the 12×12 center dot share a latlng. The dot
    // goes to foliplus-measure-graph, the label to foliplus-measure-label —
    // the label pane always paints above the graph pane, so pane ordering
    // alone covers the dot without any z-index or anchor trickery. The
    // default [0, -10] anchor sits the chip *above* the point (negative y in
    // Leaflet's anchor convention), which covers the dot and clears the
    // polygon fill's inner area. A positive-y "lift clear of the dot" fix was
    // the wrong approach: it pushed the chip down into the fill, where a
    // zoom-out animation reparents the marker-icon to z = Y (equal to the
    // fill's parent SVG) and the label washes out through backdrop-filter.
    expect(cy).toBeLessThan(0);
  });

  it("is distinct from the non-overlapping anchors so a regression is caught", () => {
    // Radius and midpoint labels sit at different latlngs from their markers,
    // so they anchor at [0, 0]. The centroid anchor must not accidentally
    // collapse back to those values — or to a positive-y "clear the dot via
    // vertical offset" fix, which hides the real (pane-order) problem.
    expect(CONST.LABEL.CENTROID_ANCHOR).not.toEqual(CONST.LABEL.RADIUS_ANCHOR);
    expect(CONST.LABEL.CENTROID_ANCHOR).not.toEqual(CONST.LABEL.MID_ANCHOR);
    expect(cy).not.toBe(CONST.LABEL.RADIUS_ANCHOR[1]);
    expect(cy).toBeLessThan(0);
  });
});

describe("CLASSES", () => {
  it("defines CSS class constants", () => {
    expect(PANEL_CLASS.ACTIVE).toBe("foliplus-is-active");
    expect(CONST.CLASSES.MEASURING).toBe("foliplus-is-measuring");
    expect(CONST.CLASSES.PATH_SOLID).toContain("foliplus-measure-path-solid");
    expect(CONST.CLASSES.PATH_DASHED).toContain("foliplus-measure-path-dashed");
    expect(CONST.CLASSES.PATH_PREVIEW).toContain("foliplus-measure-path-preview");
    expect(CONST.CLASSES.SHAPE_FILL).toContain("foliplus-measure-shape-fill");
  });
});

describe("MEASURE_MODE", () => {
  it("defines mode names", () => {
    expect(CONST.MEASURE_MODE.DISTANCE).toBe("distance");
    expect(CONST.MEASURE_MODE.POLYGON).toBe("polygon");
    expect(CONST.MEASURE_MODE.CIRCLE).toBe("circle");
    expect(CONST.MEASURE_MODE.MARKER).toBe("marker");
    expect(CONST.MEASURE_MODE.CLEAR).toBe("clear");
  });
});

describe("IDENTITY.idPrefix", () => {
  it("is the canvas identifier", () => {
    expect(CONST.IDENTITY.idPrefix).toBe("foliplus_measure");
  });
});

describe("PANES", () => {
  it("defines pane names", () => {
    expect(CONST.PANES.GRAPH).toBe("foliplus-measure-graph");
    expect(CONST.PANES.NODE).toBe("foliplus-measure-node");
    expect(CONST.PANES.LABEL).toBe("foliplus-measure-label");
  });
});

describe("LABEL anchors", () => {
  const cy = CONST.LABEL.CENTROID_ANCHOR[1];

  it("is horizontally centered on the centroid point", () => {
    expect(CONST.LABEL.CENTROID_ANCHOR[0]).toBe(0);
  });

  it("anchors the label chip above the point (negative y) so it clears the center dot", () => {
    // The centroid label (foliplus-measure-label pane) and the center dot
    // (CircleMarker in foliplus-measure-graph pane) share a latlng. The label pane's
    // z is graph + 1, so the label always paints above the dot by pane
    // ordering. The [0, -10] anchor lifts the chip above the dot's centered
    // position, so the dot stays visible underneath as the edit-mode drag
    // target. A positive-y anchor was the wrong fix: it pushed the label
    // *down* past the dot into the fill, where a zoom-out animation
    // reparents the marker-icon to z = Y and the label washes out through
    // backdrop-filter.
    expect(cy).toBeLessThan(0);
  });

  it("is distinct from the non-overlapping anchors so a value regression is caught", () => {
    // Radius and midpoint labels sit at different latlngs from their markers,
    // so they anchor at [0, 0]. The centroid anchor must not accidentally
    // collapse back to those values — or to a positive-y "clear the dot via
    // vertical offset" fix, which hides the real (z-index) problem.
    expect(CONST.LABEL.CENTROID_ANCHOR).not.toEqual(CONST.LABEL.RADIUS_ANCHOR);
    expect(CONST.LABEL.CENTROID_ANCHOR).not.toEqual(CONST.LABEL.MID_ANCHOR);
    expect(cy).not.toBe(CONST.LABEL.RADIUS_ANCHOR[1]);
    expect(cy).toBeLessThan(0);
  });
});

describe("FORMAT", () => {
  it("defines formatting", () => {
    expect(CONST.UNIT_FORMAT.KM_THRESHOLD).toBe(1000);
    expect(CONST.UNIT_FORMAT.KM_DECIMALS).toBe(1);
  });
});

describe("generateId", () => {
  it("returns the default ID when no namespace is provided", () => {
    expect(generateId(CONST.IDENTITY.idPrefix)).toBe("foliplus_measure");
    expect(generateId(CONST.IDENTITY.idPrefix, undefined)).toBe("foliplus_measure");
  });

  it("returns a namespaced ID when namespace is provided", () => {
    expect(generateId(CONST.IDENTITY.idPrefix, "map2")).toBe("foliplus_measure_map2");
    expect(generateId(CONST.IDENTITY.idPrefix, "custom")).toBe(
      "foliplus_measure_custom",
    );
  });

  it("uses ID constant as prefix for namespaced IDs", () => {
    expect(generateId(CONST.IDENTITY.idPrefix, "ns")).toBe(
      `${CONST.IDENTITY.idPrefix}_ns`,
    );
  });
});
