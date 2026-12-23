// Unit tests for HeatmapControl/render — the pure canvas draw helpers.
import { loadFeature } from "../fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getLayerAlpha, setLayerAlpha } from "#core/layer/index.js";
import { SCHEME_FALLBACK_COLOR } from "#core/value/index.js";
import {
  drawHexLabel,
  drawHexagon,
  projectionKey,
  resolveLabelStyle,
} from "#control/HeatmapControl/render/index.js";
import type { HexFeature } from "#control/HeatmapControl/type.js";

const makeCtx = () => {
  const canvas = document.createElement("canvas");
  return {
    canvas,
    font: "",
    textAlign: "",
    textBaseline: "",
    lineJoin: "",
    strokeStyle: "",
    lineWidth: 0,
    fillStyle: "",
    globalAlpha: 1,
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    strokeText: vi.fn(),
    fillText: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    measureText: vi.fn(() => ({ width: 10 })),
  };
};

const makeMap = () => ({
  latLngToContainerPoint: vi.fn(() => ({ x: 100, y: 200 })),
});
/** One stable view key: these tests exercise paint, not projection caching. */
const VIEW = "v1";

/** A hexagon feature in GeoJSON [lng, lat] order, loaded from its fixture. */
const baseFeature = loadFeature("common", "hexagon_fuzhou") as unknown as HexFeature;

const makeFeat = (overrides: Partial<HexFeature> = {}): HexFeature => ({
  ...structuredClone(baseFeature),
  ...overrides,
});

describe("drawHexagon", () => {
  beforeEach(() => {
    Object.assign(window.CONFIG, {
      fill_opacity: 0.7,
      border_opacity: 0.9,
    });
  });

  it("fills the polygon and strokes the border", () => {
    const ctx = makeCtx();
    drawHexagon(
      ctx as unknown as CanvasRenderingContext2D,
      makeFeat(),
      makeMap() as unknown as L.Map,
      VIEW,
      2,
      "#000000",
      0.7,
      0.9,
    );
    expect(ctx.beginPath).toHaveBeenCalled();
    expect(ctx.moveTo).toHaveBeenCalledWith(100, 200);
    expect(ctx.lineTo).toHaveBeenCalledWith(100, 200);
    expect(ctx.closePath).toHaveBeenCalled();
    expect(ctx.fillStyle).toBe("#ff0000");
    expect(ctx.fill).toHaveBeenCalled();
    // Fill opacity comes from CONFIG, then resets after the draw.
    expect(ctx.strokeStyle).toBe("#000000");
    expect(ctx.lineWidth).toBe(2);
    expect(ctx.stroke).toHaveBeenCalled();
    expect(ctx.globalAlpha).toBe(1);
  });

  it("skips the stroke when borderWeight is 0", () => {
    const ctx = makeCtx();
    drawHexagon(
      ctx as unknown as CanvasRenderingContext2D,
      makeFeat(),
      makeMap() as unknown as L.Map,
      VIEW,
      0,
      "#000000",
      0.7,
      0.9,
    );
    expect(ctx.fill).toHaveBeenCalled();
    expect(ctx.stroke).not.toHaveBeenCalled();
  });

  it("skips the stroke when borderOpacity is 0", () => {
    // The `> 0` guard rejects it before the stroke; a declared 0 must miss.
    const ctx = makeCtx();
    drawHexagon(
      ctx as unknown as CanvasRenderingContext2D,
      makeFeat(),
      makeMap() as unknown as L.Map,
      VIEW,
      2,
      "#000000",
      0.7,
      0,
    );
    expect(ctx.fill).toHaveBeenCalled();
    expect(ctx.stroke).not.toHaveBeenCalled();
  });

  it("falls back to the shared grey fill when the feature has no fillColor", () => {
    const ctx = makeCtx();
    drawHexagon(
      ctx as unknown as CanvasRenderingContext2D,
      makeFeat({ properties: { centroid: null, value: 42 } }),
      makeMap() as unknown as L.Map,
      VIEW,
      0,
      "#000000",
      0.7,
      0.9,
    );
    expect(ctx.fillStyle).toBe(SCHEME_FALLBACK_COLOR);
  });

  it("stacks declared fill/border opacity with layerAlpha (R11 multiply)", () => {
    // fill_opacity=0.7, border_opacity=0.9 from beforeEach; layerAlpha=0.5
    // → fill draws at 0.35, border at 0.45, then globalAlpha restores to 1.
    const ctx = makeCtx();
    setLayerAlpha(ctx.canvas, 0.5);
    const alphasDuring: number[] = [];
    ctx.fill = vi.fn(() => {
      alphasDuring.push(ctx.globalAlpha);
    });
    ctx.stroke = vi.fn(() => {
      alphasDuring.push(ctx.globalAlpha);
    });
    drawHexagon(
      ctx as unknown as CanvasRenderingContext2D,
      makeFeat(),
      makeMap() as unknown as L.Map,
      VIEW,
      2,
      "#000000",
      0.7,
      0.9,
    );
    expect(alphasDuring).toHaveLength(2);
    expect(alphasDuring[0]).toBeCloseTo(0.35);
    expect(alphasDuring[1]).toBeCloseTo(0.45);
    expect(ctx.globalAlpha).toBe(1);
    // The layer alpha stays on the canvas for the next shape.
    expect(getLayerAlpha(ctx.canvas)).toBeCloseTo(0.5);
  });

  it("keeps declared fill_opacity semantics when layerAlpha is 1", () => {
    const ctx = makeCtx();
    const alphasDuring: number[] = [];
    ctx.fill = vi.fn(() => {
      alphasDuring.push(ctx.globalAlpha);
    });
    drawHexagon(
      ctx as unknown as CanvasRenderingContext2D,
      makeFeat(),
      makeMap() as unknown as L.Map,
      VIEW,
      0,
      "#000000",
      0.7,
      0.9,
    );
    // fill_opacity=0.7 unchanged — the existing declaration contract.
    expect(alphasDuring[0]).toBeCloseTo(0.7);
    expect(ctx.globalAlpha).toBe(1);
  });

  it("drawAlpha clamps a non-finite fill opacity to 1 (contract safety)", () => {
    // drawAlpha's Number.isFinite guard is the only remaining safety net: the
    // Python layer writes fill_opacity, so an undefined value is a broken
    // page, not a fallback. The guard keeps that from painting 0 alpha.
    const ctx = makeCtx();
    const alphasDuring: number[] = [];
    ctx.fill = vi.fn(() => {
      alphasDuring.push(ctx.globalAlpha);
    });
    drawHexagon(
      ctx as unknown as CanvasRenderingContext2D,
      makeFeat(),
      makeMap() as unknown as L.Map,
      VIEW,
      0,
      "#000000",
      Number.NaN,
      0.9,
    );
    expect(alphasDuring[0]).toBe(1);
    expect(ctx.globalAlpha).toBe(1);
  });
});

describe("resolveLabelStyle", () => {
  it("overlays runtime size/color on the shared token defaults", () => {
    const ctrl = document.createElement("div");
    const style = resolveLabelStyle(ctrl, 14, "#123456");
    expect(style.fontSize).toBe(14);
    expect(style.font).toContain("14px");
    expect(style.color).toBe("#123456");
    // Token defaults still apply for the pieces the runtime does not override.
    expect(style.haloColor).toBe("rgba(0, 0, 0, 0.75)");
  });
});

describe("drawHexLabel", () => {
  beforeEach(() => {
    Object.assign(window.CONFIG, { locale_code: "en" });
  });

  it("strokes the halo then fills the value at the centroid", () => {
    const ctx = makeCtx();
    const style = resolveLabelStyle(document.createElement("div"), 14, "#123456");
    drawHexLabel(
      ctx as unknown as CanvasRenderingContext2D,
      makeFeat(),
      style,
      makeMap() as unknown as L.Map,
      VIEW,
      "auto",
    );
    expect(ctx.strokeText).toHaveBeenCalledWith("42", 100, 200);
    expect(ctx.fillText).toHaveBeenCalledWith("42", 100, 200);
  });

  it("skips a feature without a centroid", () => {
    const ctx = makeCtx();
    const style = resolveLabelStyle(document.createElement("div"), 14, "#123456");
    drawHexLabel(
      ctx as unknown as CanvasRenderingContext2D,
      makeFeat({ properties: { centroid: null, value: 7 } }),
      style,
      makeMap() as unknown as L.Map,
      VIEW,
      "auto",
    );
    expect(ctx.strokeText).not.toHaveBeenCalled();
    expect(ctx.fillText).not.toHaveBeenCalled();
  });

  it("formats a missing value as 0", () => {
    const ctx = makeCtx();
    const style = resolveLabelStyle(document.createElement("div"), 14, "#123456");
    drawHexLabel(
      ctx as unknown as CanvasRenderingContext2D,
      makeFeat({ properties: { centroid: [26.08, 119.3] } }),
      style,
      makeMap() as unknown as L.Map,
      VIEW,
      "auto",
    );
    expect(ctx.strokeText).toHaveBeenCalledWith("0", 100, 200);
  });
});

describe("projection cache", () => {
  beforeEach(() => {
    Object.assign(window.CONFIG, { locale_code: "en" });
  });

  /** A map stub whose projection is an affine function of mutable view state,
   *  plus the setters that move it like a pan/zoom/resize would. */
  const makeViewMap = () => {
    let zoom = 5;
    let origin = { x: 100, y: 200 };
    let pane = { x: 0, y: 0 };
    let size = { x: 800, y: 600 };
    const map = {
      latLngToContainerPoint: vi.fn((ll: { lat: number; lng: number }) => ({
        x: ll.lng * zoom + pane.x - origin.x,
        y: -ll.lat * zoom + pane.y - origin.y,
      })),
      getZoom: () => zoom,
      getPixelOrigin: () => origin,
      getSize: () => size,
      containerPointToLayerPoint: () => pane,
    };
    return {
      map,
      setZoom: (next: number) => {
        zoom = next;
      },
      setOrigin: (next: { x: number; y: number }) => {
        origin = next;
      },
      setPane: (next: { x: number; y: number }) => {
        pane = next;
      },
      setSize: (next: { x: number; y: number }) => {
        size = next;
      },
    };
  };

  it("draws the projected vertices in order and reuses them for the same view", () => {
    const { map } = makeViewMap();
    const feat = makeFeat();
    const ctx = makeCtx();
    drawHexagon(
      ctx as unknown as CanvasRenderingContext2D,
      feat,
      map as unknown as L.Map,
      "v1",
      0,
      "#000000",
      1,
      1,
    );
    const projected = map.latLngToContainerPoint.mock.results.map(
      result => result.value,
    );
    expect([ctx.moveTo.mock.calls[0], ...ctx.lineTo.mock.calls]).toEqual(
      projected.map(point => [point.x, point.y]),
    );
    const cold = map.latLngToContainerPoint.mock.calls.length;
    drawHexagon(
      ctx as unknown as CanvasRenderingContext2D,
      feat,
      map as unknown as L.Map,
      "v1",
      0,
      "#000000",
      1,
      1,
    );
    // A hit skips projection, not painting.
    expect(map.latLngToContainerPoint).toHaveBeenCalledTimes(cold);
    expect(ctx.moveTo).toHaveBeenCalledTimes(2);
  });

  it("reprojects after the view changes and never returns the old pixels", () => {
    const { map, setZoom } = makeViewMap();
    const feat = makeFeat();
    const ctx = makeCtx();
    drawHexagon(
      ctx as unknown as CanvasRenderingContext2D,
      feat,
      map as unknown as L.Map,
      "v1",
      0,
      "#000000",
      1,
      1,
    );
    const first = ctx.moveTo.mock.calls[0];
    setZoom(9);
    drawHexagon(
      ctx as unknown as CanvasRenderingContext2D,
      feat,
      map as unknown as L.Map,
      "v2",
      0,
      "#000000",
      1,
      1,
    );
    expect(map.latLngToContainerPoint).toHaveBeenCalledTimes(
      feat.geometry.coordinates[0].length * 2,
    );
    expect(ctx.moveTo.mock.calls[1]).not.toEqual(first);
  });

  it("keys the view on zoom, size, pixel origin and pane offset", () => {
    const { map, setZoom, setOrigin, setPane, setSize } = makeViewMap();
    const mapArg = map as unknown as L.Map;
    const base = projectionKey(mapArg);
    expect(projectionKey(mapArg)).toBe(base);
    setZoom(6);
    expect(projectionKey(mapArg)).not.toBe(base);
    setZoom(5);
    setOrigin({ x: 101, y: 200 });
    expect(projectionKey(mapArg)).not.toBe(base);
    setOrigin({ x: 100, y: 200 });
    setPane({ x: 1, y: 0 });
    expect(projectionKey(mapArg)).not.toBe(base);
    setPane({ x: 0, y: 0 });
    setSize({ x: 801, y: 600 });
    expect(projectionKey(mapArg)).not.toBe(base);
    setSize({ x: 800, y: 600 });
    expect(projectionKey(mapArg)).toBe(base);
  });

  it("reprojects a rebuilt feature object even at the same view", () => {
    const { map } = makeViewMap();
    const ctx = makeCtx();
    drawHexagon(
      ctx as unknown as CanvasRenderingContext2D,
      makeFeat(),
      map as unknown as L.Map,
      "v1",
      0,
      "#000000",
      1,
      1,
    );
    const cold = map.latLngToContainerPoint.mock.calls.length;
    // A data/filter change replaces the feature objects: identity is the
    // invalidation, the view key alone must not keep the old geometry.
    drawHexagon(
      ctx as unknown as CanvasRenderingContext2D,
      makeFeat(),
      map as unknown as L.Map,
      "v1",
      0,
      "#000000",
      1,
      1,
    );
    expect(map.latLngToContainerPoint).toHaveBeenCalledTimes(cold * 2);
  });

  it("reuses the label centroid per view, separately from the polygon", () => {
    const { map, setZoom } = makeViewMap();
    const feat = makeFeat();
    const ctx = makeCtx();
    const style = resolveLabelStyle(document.createElement("div"), 14, "#123456");
    drawHexagon(
      ctx as unknown as CanvasRenderingContext2D,
      feat,
      map as unknown as L.Map,
      "v1",
      0,
      "#000000",
      1,
      1,
    );
    const afterHex = map.latLngToContainerPoint.mock.calls.length;
    drawHexLabel(
      ctx as unknown as CanvasRenderingContext2D,
      feat,
      style,
      map as unknown as L.Map,
      "v1",
      "auto",
    );
    expect(map.latLngToContainerPoint.mock.calls.length).toBe(afterHex + 1);
    drawHexLabel(
      ctx as unknown as CanvasRenderingContext2D,
      feat,
      style,
      map as unknown as L.Map,
      "v1",
      "auto",
    );
    expect(map.latLngToContainerPoint.mock.calls.length).toBe(afterHex + 1);
    setZoom(7);
    drawHexLabel(
      ctx as unknown as CanvasRenderingContext2D,
      feat,
      style,
      map as unknown as L.Map,
      "v2",
      "auto",
    );
    expect(map.latLngToContainerPoint.mock.calls.length).toBe(afterHex + 2);
  });
});
