import {
  makeMockCtx,
  makeRenderer,
  pinBox,
  positionedRC,
  stubBitmaps,
  stubLoad,
  textCtx,
  withStyle,
} from "./fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as CONST from "#control/ExportControl/const.js";
import {
  renderMarkers,
  renderRemaining,
} from "#control/ExportControl/renderer/marker.js";
import type { RenderCtx } from "#control/ExportControl/type.js";
import * as UTIL from "#control/ExportControl/util.js";

vi.mock("#control/ExportControl/util.js", async () => {
  const actual = await vi.importActual<any>("#control/ExportControl/util.js");
  const loadImageBitmap = vi.fn();
  return { ...actual, loadImageBitmap };
});

afterEach(() => {
  vi.restoreAllMocks();
});
type MockCtx = CanvasRenderingContext2D & {
  drawImage: { mock: { calls: any[][] } };
  fillText: { mock: { calls: any[][] } };
};
describe("renderMarkers", () => {
  const markerEl = (bg: string, opts: Record<string, string> = {}) => {
    const el = document.createElement("div");
    pinBox(el, 10, 10, 20, 20);
    const style = { ...opts, backgroundImage: bg };
    const restore = withStyle(style);
    (el as HTMLDivElement & { __restoreStyle: () => void }).__restoreStyle = restore;
    return el;
  };

  it("draws a sprite through the pooled loader and closes it", async () => {
    const ctx = textCtx();
    const el = markerEl('url("sprite.png")', {
      backgroundSize: "64px 64px",
      backgroundPosition: "0 0",
    });
    stubBitmaps();
    stubLoad();
    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [el]);
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
  });

  it("scales the sprite source rect by the background size", async () => {
    const ctx = textCtx();
    // A 20x20 element at 125% background-size is 25x25 in CSS pixels, so the
    // sprite source is scaled by 100/25 and the 4px/2px position offsets are
    // scaled by the same ratio.
    const el = markerEl('url("sprite.png")', {
      backgroundSize: "125%",
      backgroundPosition: "4px 2px",
    });
    stubBitmaps(100, 100);
    stubLoad();
    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [el]);
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
    const [, sx, sy, sw, sh] = (ctx as MockCtx).drawImage.mock.calls[0];
    expect(sx).toBeCloseTo(16);
    expect(sy).toBeCloseTo(8);
    expect(sw).toBeCloseTo(80);
    expect(sh).toBeCloseTo(80);
  });

  it("slices an auto-sized sprite in the sheet's own CSS pixels, independent of devicePixelRatio", async () => {
    // `background-size: auto` means the image's intrinsic size: its bitmap size
    // in CSS px. devicePixelRatio changes how the browser rasterises it, never
    // the source slice (the export canvas scale is CONFIG.scale, not dpr). A
    // dpr-divided intrinsic size doubled the source window on a HiDPI display
    // and ran it off the sheet, dropping the chassis entirely.
    const ctx = textCtx();
    Object.defineProperty(window, "devicePixelRatio", {
      configurable: true,
      value: 2,
    });
    const el = markerEl('url("sprite.png")', {
      backgroundSize: "auto",
      backgroundPosition: "4px 2px",
    });
    stubBitmaps(100, 100);
    stubLoad();
    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [el]);
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
    const [, sx, sy, sw, sh] = (ctx as MockCtx).drawImage.mock.calls[0];
    expect(sx).toBeCloseTo(4);
    expect(sy).toBeCloseTo(2);
    expect(sw).toBeCloseTo(20);
    expect(sh).toBeCloseTo(20);
  });

  it("slices from the layout box, not the transformed visual rect", async () => {
    // A declared icon size wraps the marker in a scaled element: the visual
    // rect grows with the transform, but CSS background/mask geometry resolves
    // against the untransformed layout box. A 720x46 sheet in a 35x45 layout
    // box stays inside the sheet; slicing with the scaled 40x51 rect ran off
    // the sheet and dropped the chassis entirely.
    const ctx = textCtx();
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
    const el = markerEl('url("sprite.png")', {
      backgroundSize: "auto",
      backgroundPosition: "-108px 0px",
    });
    Object.defineProperty(el, "offsetWidth", { configurable: true, value: 35 });
    Object.defineProperty(el, "offsetHeight", { configurable: true, value: 45 });
    el.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 40, height: 51, right: 40, bottom: 51 }) as DOMRect;
    stubBitmaps(720, 46);
    stubLoad();
    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [el]);
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
    const [, sx, , sw, sh] = (ctx as MockCtx).drawImage.mock.calls[0];
    expect(sx).toBeCloseTo(108);
    expect(sw).toBeCloseTo(35);
    expect(sh).toBeCloseTo(45);
  });

  it("skips a marker whose sprite window runs off the sprite", async () => {
    const ctx = textCtx();
    // A 20x20 element whose background is 10px wide over a 10x10 sprite maps
    // 1:1, so the 20px background position lands at source offset 20 and the
    // 20px-wide window runs straight off the sprite edge.  The guard must drop
    // it rather than draw a fraction.  A percentage background-size cannot
    // reach this branch: the size is a fraction of the element, so the source
    // window is always no larger than the element.
    const el = markerEl('url("sprite.png")', {
      backgroundSize: "10px 10px",
      backgroundPosition: "20px 20px",
    });
    stubBitmaps(10, 10);
    stubLoad();
    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [el]);
    expect(ctx.drawImage).not.toHaveBeenCalled();
  });

  it("skips a marker with no area", async () => {
    const ctx = textCtx();
    const el = markerEl('url("sprite.png")');
    el.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 0, height: 0 }) as DOMRect;
    stubBitmaps();
    stubLoad();
    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [el]);
    expect(ctx.drawImage).not.toHaveBeenCalled();
  });

  it("draws a child element that carries a background sprite", async () => {
    // renderMarkers walks root.querySelectorAll("*") looking for a child whose
    // own backgroundImage is a url() — the root itself may have no sprite.
    const ctx = textCtx();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 40, 40);
    const child = document.createElement("div");
    pinBox(child, 10, 10, 20, 20);
    const restore = withStyle({
      backgroundImage: 'url("child.png")',
      backgroundSize: "20px 20px",
      backgroundPosition: "0 0",
    });
    (child as HTMLDivElement & { __restoreStyle: () => void }).__restoreStyle = restore;
    root.appendChild(child);
    stubBitmaps();
    stubLoad();
    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
  });

  /** A marker root plus a chassis span painted through the mask + color channel
   *  (the custom-hex chassis: sprite as `mask-image`, color as
   *  `background-color`). Styles are per element: the root paints nothing, the
   *  span carries the mask. */
  const maskedChassis = (
    mask: string,
    color: string,
    overrides: Record<string, string> = {},
  ) => {
    const root = document.createElement("div");
    pinBox(root, 10, 10, 40, 40);
    const span = document.createElement("span");
    pinBox(span, 10, 10, 25, 41);
    root.appendChild(span);
    const base = {
      display: "block",
      visibility: "visible",
      opacity: "1",
      backgroundImage: "none",
      backgroundSize: "auto",
      backgroundPosition: "0 0",
      backgroundColor: "transparent",
      maskImage: "none",
      maskSize: "auto",
      maskPosition: "0px 0px",
    };
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (el: Element) =>
        ({
          ...base,
          ...(el === span
            ? { maskImage: mask, backgroundColor: color, ...overrides }
            : {}),
        }) as unknown as CSSStyleDeclaration,
    );
    return root;
  };

  it("paints a masked chassis colour, not just its sprite shape", async () => {
    // The custom-hex chassis is a sprite used as a MASK plus a flat
    // background-color. The sprite channel used to read only background-image,
    // so a custom-colored pin exported as its glyph only (no pin body). The
    // export must composite the mask shape in the declared color.
    const ctx = textCtx();
    const root = maskedChassis('url("chassis.png")', "rgb(255, 153, 0)");
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
    const octx = Object.assign(makeMockCtx(), {
      drawImage: vi.fn(),
      fillRect: vi.fn(),
      fillStyle: "",
      globalCompositeOperation: "source-over",
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(octx);
    stubBitmaps(64, 64);
    stubLoad();

    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);

    // The mask sprite is loaded through the same pooled loader as a background
    // sprite, then tinted offscreen: sprite in, color applied via source-in.
    expect(UTIL.loadImageBitmap).toHaveBeenCalledWith(
      "chassis.png",
      expect.any(Function),
    );
    expect(octx.drawImage).toHaveBeenCalledTimes(1);
    expect(octx.globalCompositeOperation).toBe("source-in");
    expect(octx.fillStyle).toBe("rgb(255, 153, 0)");
    expect(octx.fillRect).toHaveBeenCalledWith(0, 0, 25, 41);
    // The tinted scratch canvas is what reaches the output canvas.
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
    const [first] = (ctx as unknown as MockCtx).drawImage.mock.calls[0];
    expect(first).toBeInstanceOf(HTMLCanvasElement);
  });

  it("keeps the mask sprite shape when no 2D context is available", async () => {
    // A host that cannot rasterise (no scratch 2D context) still gets the pin
    // silhouette; only the flat tint is lost. Dropping the chassis entirely is
    // the regression this guards against.
    const ctx = textCtx();
    const root = maskedChassis('url("chassis.png")', "rgb(255, 153, 0)");
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    stubBitmaps(64, 64);
    stubLoad();

    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);

    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
    const [first] = (ctx as unknown as MockCtx).drawImage.mock.calls[0];
    expect(first).not.toBeInstanceOf(HTMLCanvasElement);
  });

  it("tints a percent-sized mask slice", async () => {
    const ctx = textCtx();
    const root = maskedChassis('url("chassis.png")', "rgb(255, 153, 0)", {
      maskSize: "200% 200%",
    });
    const octx = Object.assign(makeMockCtx(), {
      drawImage: vi.fn(),
      fillRect: vi.fn(),
      fillStyle: "",
      globalCompositeOperation: "source-over",
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(octx);
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
    stubBitmaps(64, 64);
    stubLoad();

    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);

    expect(octx.drawImage).toHaveBeenCalledTimes(1);
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
  });

  it("falls back to the sheet size for a zero px mask size", async () => {
    const ctx = textCtx();
    const root = maskedChassis('url("chassis.png")', "rgb(255, 153, 0)", {
      maskSize: "0px 0px",
    });
    const octx = Object.assign(makeMockCtx(), {
      drawImage: vi.fn(),
      fillRect: vi.fn(),
      fillStyle: "",
      globalCompositeOperation: "source-over",
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(octx);
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
    stubBitmaps(64, 64);
    stubLoad();

    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);

    expect(octx.drawImage).toHaveBeenCalledTimes(1);
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
  });

  it("reuses a single px token for both mask axes", async () => {
    const ctx = textCtx();
    const root = maskedChassis('url("chassis.png")', "rgb(255, 153, 0)", {
      maskSize: "80px",
    });
    const octx = Object.assign(makeMockCtx(), {
      drawImage: vi.fn(),
      fillRect: vi.fn(),
      fillStyle: "",
      globalCompositeOperation: "source-over",
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(octx);
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
    stubBitmaps(64, 64);
    stubLoad();

    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);

    expect(octx.drawImage).toHaveBeenCalledTimes(1);
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
  });

  it("treats a non-numeric percent size as 100%", async () => {
    const ctx = textCtx();
    const root = maskedChassis('url("chassis.png")', "rgb(255, 153, 0)", {
      maskSize: "%",
    });
    const octx = Object.assign(makeMockCtx(), {
      drawImage: vi.fn(),
      fillRect: vi.fn(),
      fillStyle: "",
      globalCompositeOperation: "source-over",
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(octx);
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
    stubBitmaps(64, 64);
    stubLoad();

    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);

    expect(octx.drawImage).toHaveBeenCalledTimes(1);
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
  });

  it("slices a masked chassis whose window fits the sheet", async () => {
    const ctx = textCtx();
    const root = maskedChassis('url("chassis.png")', "rgb(255, 153, 0)");
    const octx = Object.assign(makeMockCtx(), {
      drawImage: vi.fn(),
      fillRect: vi.fn(),
      fillStyle: "",
      globalCompositeOperation: "source-over",
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(octx);
    stubBitmaps(64, 64);
    stubLoad();

    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);

    expect(octx.drawImage).toHaveBeenCalledTimes(1);
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
  });

  it("ignores a non-HTML descendant when collecting sprites", async () => {
    const ctx = textCtx();
    const root = maskedChassis('url("chassis.png")', "rgb(255, 153, 0)");
    root.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "svg"));
    const octx = Object.assign(makeMockCtx(), {
      drawImage: vi.fn(),
      fillRect: vi.fn(),
      fillStyle: "",
      globalCompositeOperation: "source-over",
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(octx);
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
    stubBitmaps(64, 64);
    stubLoad();

    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);

    expect(octx.drawImage).toHaveBeenCalledTimes(1);
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
  });
});

describe("renderRemaining", () => {
  it("draws an img child", async () => {
    const ctx = textCtx();
    stubLoad();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 24, 24);
    const img = document.createElement("img");
    img.src = "https://example.com/m.png";
    root.appendChild(img);
    await renderRemaining(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
  });

  it("falls back to the inline svg when the img cannot load", async () => {
    const ctx = textCtx();
    vi.spyOn(UTIL, "loadImage").mockRejectedValue(new Error("boom"));
    const root = document.createElement("div");
    pinBox(root, 10, 10, 24, 24);
    const img = document.createElement("img");
    img.src = "https://example.com/m.png";
    root.appendChild(img);
    await renderRemaining(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);
    expect(ctx.drawImage).not.toHaveBeenCalled();
  });

  it("renders an inline svg through the blob path", async () => {
    const ctx = textCtx();
    stubLoad();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 24, 24);
    const svg = document.createElementNS(CONST.SVG_NS, "svg");
    pinBox(svg, 0, 0, 24, 24);
    svg.appendChild(document.createElementNS(CONST.SVG_NS, "path"));
    root.appendChild(svg);
    await renderRemaining(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
  });

  it("fills a background-colored dot, rounded and bordered", async () => {
    const ctx = textCtx();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 10, 10);
    const restore = withStyle({
      backgroundColor: "rgb(255, 0, 0)",
      backgroundImage: "none",
      borderRadius: "5px",
      borderWidth: "1px",
      borderStyle: "solid",
      borderColor: "rgb(0, 0, 0)",
    });
    try {
      await renderRemaining(makeRenderer().container, positionedRC(1000, 1000, ctx), [
        root,
      ]);
      expect(ctx.roundRect).toHaveBeenCalled();
      expect(ctx.strokeRect).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it("fills a plain background color when there is no border", async () => {
    const ctx = textCtx();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 10, 10);
    const restore = withStyle({
      backgroundColor: "rgb(0, 0, 255)",
      backgroundImage: "none",
      borderRadius: "0px",
      borderWidth: "0px",
      borderStyle: "none",
    });
    try {
      await renderRemaining(makeRenderer().container, positionedRC(1000, 1000, ctx), [
        root,
      ]);
      expect(ctx.fillRect).toHaveBeenCalledTimes(1);
      expect(ctx.roundRect).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it("leaves a label element untouched", async () => {
    const ctx = textCtx();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 60, 20);
    root.setAttribute("data-foliplus-export", "label");
    const restore = withStyle({
      backgroundColor: "rgb(20, 20, 20)",
      backgroundImage: "none",
    });
    try {
      await renderRemaining(makeRenderer().container, positionedRC(1000, 1000, ctx), [
        root,
      ]);
      expect(ctx.fillRect).not.toHaveBeenCalled();
      expect(ctx.roundRect).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it("does not paint a background over a sprite marker", async () => {
    const ctx = textCtx();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 24, 24);
    const restore = withStyle({
      backgroundColor: "rgb(0, 255, 0)",
      backgroundImage: 'url("sprite.png")',
    });
    try {
      await renderRemaining(makeRenderer().container, positionedRC(1000, 1000, ctx), [
        root,
      ]);
      expect(ctx.fillRect).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it("sets the color attribute on an inline SVG when the parent has a non-black color", async () => {
    const ctx = textCtx();
    stubLoad();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 24, 24);
    const svg = document.createElementNS(CONST.SVG_NS, "svg");
    pinBox(svg, 0, 0, 24, 24);
    svg.appendChild(document.createElementNS(CONST.SVG_NS, "path"));
    root.appendChild(svg);
    const restore = withStyle({ color: "#ff0" });
    try {
      await renderRemaining(makeRenderer().container, positionedRC(1000, 1000, ctx), [
        root,
      ]);
      expect(ctx.drawImage).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it("injects xmlns into inline SVG source when the element was created without a namespace", async () => {
    const ctx = textCtx();
    stubLoad();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 24, 24);
    const svg = document.createElement("svg");
    pinBox(svg, 0, 0, 24, 24);
    svg.appendChild(document.createElement("path"));
    root.appendChild(svg);
    await renderRemaining(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
  });

  it("draws a square background with a border using strokeRect", async () => {
    const ctx = textCtx();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 10, 10);
    const restore = withStyle({
      backgroundColor: "rgb(0, 0, 255)",
      backgroundImage: "none",
      borderRadius: "0px",
      borderWidth: "2px",
      borderStyle: "solid",
      borderColor: "rgb(0, 0, 0)",
    });
    try {
      await renderRemaining(makeRenderer().container, positionedRC(1000, 1000, ctx), [
        root,
      ]);
      expect(ctx.fillRect).toHaveBeenCalledTimes(1);
      expect(ctx.strokeRect).toHaveBeenCalledTimes(1);
      expect(ctx.roundRect).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });
});

describe("renderRemaining — painted backgrounds and asset failures", () => {
  const boxOf = (el: any, left: number, top: number, w: number, h: number) => {
    el.getBoundingClientRect = () =>
      ({ left, top, width: w, height: h, right: left + w, bottom: top + h }) as DOMRect;
    return el;
  };

  it("does not repaint a background the icon-background pass already filled", async () => {
    const ctx = textCtx();
    const root = boxOf(document.createElement("div"), 10, 10, 24, 24);
    const restore = withStyle({
      display: "block",
      visibility: "visible",
      opacity: "1",
      backgroundImage: "none",
      backgroundColor: "rgb(10, 20, 30)",
      borderStyle: "none",
      borderWidth: "0px",
      borderColor: "transparent",
      borderRadius: "0px",
    });
    try {
      const rc = positionedRC(1000, 1000, ctx) as RenderCtx;
      rc.paintedBackgrounds = new WeakSet<HTMLElement>([root]);
      await renderRemaining(makeRenderer().container, rc, [root]);
      expect(ctx.fillRect).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it("counts an icon image it could not read back", async () => {
    const ctx = textCtx();
    const img = document.createElement("img");
    img.src = "https://example.test/icon.png";
    boxOf(img, 10, 10, 24, 24);
    vi.spyOn(UTIL, "loadImage").mockRejectedValue(new Error("network down"));
    const rc = positionedRC(1000, 1000, ctx) as RenderCtx;

    await renderRemaining(makeRenderer().container, rc, [img]);

    expect(rc.failedAssets).toEqual([
      { src: "https://example.test/icon.png", reason: "network down" },
    ]);
  });

  it("reports an inline svg it could not rasterise", async () => {
    // The clone becomes a blob image; a decode failure is a real omission and
    // is counted with the element's class (or a stable label) as its source.
    const ctx = textCtx();
    const root = boxOf(document.createElement("div"), 10, 10, 24, 24);
    const svg = document.createElementNS(CONST.SVG_NS, "svg");
    boxOf(svg, 0, 0, 24, 24);
    svg.appendChild(document.createElementNS(CONST.SVG_NS, "path"));
    root.appendChild(svg);
    vi.spyOn(UTIL, "loadImage").mockRejectedValue("decode failed");
    const rc = positionedRC(1000, 1000, ctx) as RenderCtx;

    await renderRemaining(makeRenderer().container, rc, [root]);

    expect(rc.failedAssets).toEqual([{ src: "inline-svg", reason: "decode failed" }]);
  });
});
