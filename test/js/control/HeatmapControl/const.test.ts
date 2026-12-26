import { describe, expect, it } from "vitest";
import { generateId } from "#core/lifecycle/index.js";
import { PANEL_CLASS } from "#ui/className/panelClassName.js";
import * as CONST from "#control/HeatmapControl/const.js";
import * as SVGs from "#control/HeatmapControl/icon.js";

describe("TIMING", () => {
  it("has expected debounce values", () => {
    expect(CONST.TIMING.ZOOM_DEBOUNCE).toBe(200);
    expect(CONST.TIMING.LAYER_SCAN_DEBOUNCE).toBe(200);
    // The init-scan and script-load constants were removed: the scan is
    // signal-driven and script loading is handled elsewhere.
    expect(
      (CONST.TIMING as Record<string, unknown>).INIT_SCAN_TIMEOUT_MS,
    ).toBeUndefined();
    expect(
      (CONST.TIMING as Record<string, unknown>).LOAD_SCRIPT_RETRIES,
    ).toBeUndefined();
  });
});

describe("HEXAGON", () => {
  it("is an SVG string", () => {
    expect(SVGs.ICON_HEXAGON).toContain("<svg");
    expect(SVGs.ICON_HEXAGON).toContain("</svg>");
    expect(SVGs.ICON_HEXAGON).toContain("polygon");
  });
});

describe("H3", () => {
  it("has RES_MAP with resolution pairs", () => {
    expect(CONST.H3.RES_MAP.length).toBeGreaterThan(0);
    const [z, r] = CONST.H3.RES_MAP[0];
    expect(typeof z).toBe("number");
    expect(typeof r).toBe("number");
  });

  it("has a fallback resolution", () => {
    expect(CONST.H3.RES_FALLBACK).toBe(12);
  });
});

describe("AGG", () => {
  it("defines standard aggregation methods", () => {
    expect(CONST.AGG.COUNT).toBe("count");
    expect(CONST.AGG.SUM).toBe("sum");
    expect(CONST.AGG.AVG).toBe("avg");
    expect(CONST.AGG.MIN).toBe("min");
    expect(CONST.AGG.MAX).toBe("max");
  });
});

describe("CLASSES", () => {
  it("has expected CSS class constants", () => {
    // form-row/label/control/select and the toggle live in common/form.css
    // as shared foliplus-form-* classes — not component constants.
    // The confirm button is gone: every control re-renders live.
    expect((CONST.CLASSES as Record<string, unknown>).BTN_CONFIRM).toBeUndefined();
    expect(CONST.CLASSES.HEATMAP_CTRL).toBe("foliplus-heatmap-ctrl");
  });

  it("HIDDEN is the shared foliplus-hidden class", () => {
    // Extra body / field toggling reuses the shared hidden class instead of
    // a component-local `.hidden` (which collided with Bootstrap's .hidden).
    // The name lives in ui/panelClassName; the component no longer spells it.
    expect((CONST.CLASSES as Record<string, unknown>).HIDDEN).toBeUndefined();
    expect(PANEL_CLASS.HIDDEN).toBe("foliplus-hidden");
  });
});

describe("SEL", () => {
  it("has expected selectors", () => {
    expect(CONST.SEL.SCHEME_BAR).toBe(".foliplus-heatmap-scheme-bar");
  });
});

describe("IDENTITY.idPrefix", () => {
  it("is the canvas identifier", () => {
    expect(CONST.IDENTITY.idPrefix).toBe("foliplus_heatmap");
  });
});

describe("DATA_ATTR", () => {
  it("defines all data-heatmap-* attribute names", () => {
    expect(CONST.DATA_ATTR.LAYER).toBe("data-heatmap-layer");
    expect(CONST.DATA_ATTR.EXTRA_BODY).toBe("data-heatmap-extra-body");
    expect(CONST.DATA_ATTR.AGG).toBe("data-heatmap-agg");
    expect(CONST.DATA_ATTR.FIELD).toBe("data-heatmap-field");
    expect(CONST.DATA_ATTR.FIELD_SELECT).toBe("data-heatmap-field-select");
    expect(CONST.DATA_ATTR.METHOD).toBe("data-heatmap-method");
    expect(CONST.DATA_ATTR.CLASS_COUNT).toBe("data-heatmap-class-count");
    expect(CONST.DATA_ATTR.RAMP_ROWS).toBe("data-heatmap-ramp-rows");
    expect(CONST.DATA_ATTR.SCHEME_CTRL).toBe("data-heatmap-scheme-ctrl");
    expect(CONST.DATA_ATTR.SCHEME_HIDDEN).toBe("data-heatmap-scheme-hidden");
    expect(CONST.DATA_ATTR.BTN_CLEAR).toBe("data-heatmap-btn-clear");
  });

  it("has 11 data-heatmap attribute keys (no confirm button, no label attrs, no border attrs)", () => {
    const keys = Object.keys(CONST.DATA_ATTR);
    expect(keys.length).toBe(11);
  });
});

describe("LABEL", () => {
  it("shares the common form.js size bounds and color default", () => {
    expect(CONST.LABEL.SIZE_MIN).toBe(6);
    expect(CONST.LABEL.SIZE_MAX).toBe(32);
    expect(CONST.LABEL.SIZE_STEP).toBe(1);
    expect(CONST.LABEL.SIZE_DEFAULT).toBe(11);
    expect(CONST.LABEL.COLOR_DEFAULT).toBe("#ffffff");
  });
});

describe("generateId", () => {
  it("returns the default ID when no namespace is provided", () => {
    expect(generateId(CONST.IDENTITY.idPrefix)).toBe("foliplus_heatmap");
    expect(generateId(CONST.IDENTITY.idPrefix, undefined)).toBe("foliplus_heatmap");
  });

  it("returns a namespaced ID when namespace is provided", () => {
    expect(generateId(CONST.IDENTITY.idPrefix, "map2")).toBe("foliplus_heatmap_map2");
    expect(generateId(CONST.IDENTITY.idPrefix, "custom")).toBe(
      "foliplus_heatmap_custom",
    );
  });

  it("uses the identity prefix for namespaced IDs", () => {
    expect(generateId(CONST.IDENTITY.idPrefix, "ns")).toBe(
      `${CONST.IDENTITY.idPrefix}_ns`,
    );
  });
});
