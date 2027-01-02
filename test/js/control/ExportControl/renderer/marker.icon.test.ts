import {
  makeRenderer,
  pinBox,
  positionedRC,
  stubFonts,
  textCtx,
  withStyle,
} from "./fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as CONST from "#control/ExportControl/const.js";
import {
  renderFontAwesome,
  renderIconBackgrounds,
  renderMarkers,
  renderTextLabels,
} from "#control/ExportControl/renderer/marker.js";
import type { RenderContext } from "#control/ExportControl/type.js";
import * as UTIL from "#control/ExportControl/util.js";

vi.mock("#control/ExportControl/util.js", async () => {
  const actual = await vi.importActual<any>("#control/ExportControl/util.js");
  const loadImageBitmap = vi.fn();
  return { ...actual, loadImageBitmap };
});

afterEach(() => {
  vi.restoreAllMocks();
});
type MockContext = CanvasRenderingContext2D & {
  drawImage: { mock: { calls: any[][] } };
  fillText: { mock: { calls: any[][] } };
};
describe("renderFontAwesome", () => {
  it("renders the icon's pseudo-element content", async () => {
    const ctx = textCtx();
    stubFonts();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 20, 20);
    const icon = document.createElement("i");
    pinBox(icon, 0, 0, 20, 20);
    root.appendChild(icon);
    const restore = withStyle({
      fontSize: "14px",
      fontFamily: "FontAwesome",
      color: "#fff",
      content: "\\f000",
      fontWeight: "900",
    });
    try {
      await renderFontAwesome(makeRenderer().container, positionedRC(1000, 1000, ctx), [
        root,
      ]);
      expect(ctx.fillText).toHaveBeenCalledTimes(1);
      expect((ctx as MockContext).fillText.mock.calls[0][0]).toBe(
        String.fromCharCode(parseInt("f000", 16)),
      );
    } finally {
      restore();
    }
  });

  it("renders a single literal character", async () => {
    const ctx = textCtx();
    stubFonts();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 20, 20);
    const icon = document.createElement("i");
    pinBox(icon, 0, 0, 20, 20);
    root.appendChild(icon);
    const restore = withStyle({
      fontSize: "14px",
      fontFamily: "FontAwesome",
      color: "#fff",
      content: '\"A\"',
      fontWeight: "normal",
    });
    try {
      await renderFontAwesome(makeRenderer().container, positionedRC(1000, 1000, ctx), [
        root,
      ]);
      expect((ctx as MockContext).fillText.mock.calls[0][0]).toBe("A");
      // "normal" is normalized to 400 in the font spec.
      expect(ctx.font).toContain("400");
    } finally {
      restore();
    }
  });

  it("falls back to the default font, size, colour and weight when the computed style is empty", async () => {
    // The computed style is empty in a detached root; the icon still paints
    // with the documented FontAwesome defaults.
    const ctx = textCtx();
    stubFonts();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 20, 20);
    const icon = document.createElement("i");
    pinBox(icon, 0, 0, 20, 20);
    root.appendChild(icon);
    const restore = withStyle({ content: "\\f000" });
    try {
      await renderFontAwesome(makeRenderer().container, positionedRC(1000, 1000, ctx), [
        root,
      ]);
      expect(ctx.font).toBe("900 14px FontAwesome");
      expect(ctx.fillStyle).toBe("#fff");
    } finally {
      restore();
    }
  });

  it("skips a marker with no icon element", async () => {
    const ctx = textCtx();
    stubFonts();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 20, 20);
    await renderFontAwesome(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);
    expect(ctx.fillText).not.toHaveBeenCalled();
  });

  it("skips a marker that falls outside the crop", async () => {
    const ctx = textCtx();
    stubFonts();
    const root = document.createElement("div");
    pinBox(root, 500, 500, 20, 20);
    const icon = document.createElement("i");
    root.appendChild(icon);
    await renderFontAwesome(makeRenderer().container, positionedRC(100, 100, ctx), [
      root,
    ]);
    expect(ctx.fillText).not.toHaveBeenCalled();
  });
});

describe("renderTextLabels", () => {
  it("draws text with a rounded background and a border", async () => {
    const ctx = textCtx();
    stubFonts();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 60, 20);
    const label = document.createElement("span");
    label.setAttribute("data-foliplus-export", "label");
    label.textContent = "100 m";
    pinBox(label, 0, 0, 60, 20);
    root.appendChild(label);
    const restore = withStyle({
      backgroundColor: "rgb(20, 20, 20)",
      borderRadius: "4px",
      borderWidth: "1px",
      borderStyle: "solid",
      borderColor: "rgb(255, 255, 255)",
      fontSize: "14px",
      fontFamily: "sans-serif",
      color: "#fff",
      fontWeight: "bold",
    });
    try {
      await renderTextLabels(makeRenderer().container, positionedRC(1000, 1000, ctx), [
        root,
      ]);
      expect(ctx.roundRect).toHaveBeenCalled();
      expect(ctx.strokeRect).not.toHaveBeenCalled();
      expect(ctx.fillText).toHaveBeenCalledWith("100 m", 30, 10);
      expect(ctx.font).toContain("700");
    } finally {
      restore();
    }
  });

  it("draws a square background without a border", async () => {
    const ctx = textCtx();
    stubFonts();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 60, 20);
    root.textContent = "plain";
    const restore = withStyle({
      backgroundColor: "rgb(10, 10, 10)",
      borderRadius: "0px",
      borderWidth: "0px",
      borderStyle: "none",
      fontSize: "14px",
      fontFamily: "sans-serif",
      color: "#fff",
      fontWeight: "400",
    });
    try {
      await renderTextLabels(makeRenderer().container, positionedRC(1000, 1000, ctx), [
        root,
      ]);
      expect(ctx.fillRect).toHaveBeenCalledTimes(1);
      expect(ctx.roundRect).not.toHaveBeenCalled();
      expect(ctx.fillText).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it("lays out multi-line text around the label center", async () => {
    const ctx = textCtx();
    stubFonts();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 60, 40);
    // The label span keeps the newline; the pass reads the box from the label
    // element itself, so it needs its own rect rather than the root's.
    const lines = document.createElement("span");
    lines.setAttribute("data-foliplus-export", "label");
    lines.textContent = "a\nb";
    pinBox(lines, 10, 10, 60, 40);
    root.appendChild(lines);
    // The pass reads the font from the label element, not the root, so the
    // style mock must answer for both.
    const restore = withStyle({
      backgroundColor: "transparent",
      fontSize: "14px",
      fontFamily: "sans-serif",
      color: "#fff",
      fontWeight: "400",
    });
    try {
      await renderTextLabels(makeRenderer().container, positionedRC(1000, 1000, ctx), [
        root,
      ]);
      expect(ctx.fillText).toHaveBeenCalledTimes(2);
      // Two lines sit symmetric about the label center, spacing 1.2 * fontSize.
      const [y0, y1] = (ctx as MockContext).fillText.mock.calls.map((c: any[]) => c[2]);
      expect(y1 - y0).toBeCloseTo(14 * 1.2);
      expect(ctx.fillText).toHaveBeenNthCalledWith(1, "a", 40, 21.6);
      expect((ctx as MockContext).fillText.mock.calls[1][0]).toBe("b");
      expect((ctx as MockContext).fillText.mock.calls[1][2]).toBeCloseTo(38.4);
    } finally {
      restore();
    }
  });

  it("skips an empty label", async () => {
    const ctx = textCtx();
    stubFonts();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 60, 20);
    root.textContent = "   ";
    await renderTextLabels(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);
    expect(ctx.fillText).not.toHaveBeenCalled();
  });

  it("reads the label text when the root holds a label child", async () => {
    // Covers the `?? root` fallback's hit side: querySelector finds a label
    // child, so textEl is the label — its textContent becomes the drawn text.
    const ctx = textCtx();
    stubFonts();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 60, 20);
    const label = document.createElement("span");
    label.setAttribute("data-foliplus-export", "label");
    label.textContent = "42 km";
    pinBox(label, 10, 10, 60, 20);
    root.appendChild(label);
    const restore = withStyle({
      backgroundColor: "rgb(0, 0, 0)",
      fontSize: "14px",
      fontFamily: "sans-serif",
      color: "#fff",
      fontWeight: "400",
    });
    try {
      await renderTextLabels(makeRenderer().container, positionedRC(1000, 1000, ctx), [
        root,
      ]);
      expect(ctx.fillText).toHaveBeenCalledWith("42 km", 40, 20);
    } finally {
      restore();
    }
  });

  it("skips a marker whose textContent is null", async () => {
    // Covers the `?? ""` fallback's hit side. A real DOM element always
    // coerces `textContent = null` to the string "null", so the null case
    // has to be forced via a property redefinition on the element itself.
    const ctx = textCtx();
    stubFonts();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 60, 20);
    Object.defineProperty(root, "textContent", {
      get: () => null,
      configurable: true,
    });
    await renderTextLabels(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);
    expect(ctx.fillText).not.toHaveBeenCalled();
  });

  it("skips a marker that carries an icon", async () => {
    const ctx = textCtx();
    stubFonts();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 60, 20);
    root.textContent = "100 m";
    root.appendChild(document.createElement("i"));
    await renderTextLabels(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);
    expect(ctx.fillText).not.toHaveBeenCalled();
  });

  it("skips a marker whose background is a sprite", async () => {
    const ctx = textCtx();
    stubFonts();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 60, 20);
    root.textContent = "100 m";
    const restore = withStyle({ backgroundImage: 'url("sprite.png")' });
    try {
      await renderTextLabels(makeRenderer().container, positionedRC(1000, 1000, ctx), [
        root,
      ]);
      expect(ctx.fillText).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it("draws a square text-label border using strokeRect", async () => {
    const ctx = textCtx();
    stubFonts();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 60, 20);
    root.textContent = "100 m";
    const restore = withStyle({
      backgroundColor: "rgb(10, 10, 10)",
      borderRadius: "0px",
      borderWidth: "1px",
      borderStyle: "solid",
      borderColor: "rgb(255, 0, 0)",
      fontSize: "14px",
      fontFamily: "sans-serif",
      color: "#fff",
      fontWeight: "400",
    });
    try {
      await renderTextLabels(makeRenderer().container, positionedRC(1000, 1000, ctx), [
        root,
      ]);
      expect(ctx.fillRect).toHaveBeenCalledTimes(1);
      expect(ctx.strokeRect).toHaveBeenCalledTimes(1);
      expect(ctx.roundRect).not.toHaveBeenCalled();
      expect(ctx.fillText).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it("falls back to the default text style when the computed style is empty", async () => {
    // With an empty computed style there is no background and no declared
    // font: the label still paints with the documented fallbacks.
    const ctx = textCtx();
    stubFonts();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 60, 20);
    root.textContent = "100 m";
    const restore = withStyle({});
    try {
      await renderTextLabels(makeRenderer().container, positionedRC(1000, 1000, ctx), [
        root,
      ]);
      expect(ctx.font).toBe("400 14px sans-serif");
      expect(ctx.fillStyle).toBe("#000");
      expect(ctx.fillText).toHaveBeenCalledWith("100 m", 40, 20);
    } finally {
      restore();
    }
  });

  it("falls back to the background color when the label declares no border color", async () => {
    // `borderColor` can be an empty string when only width and style are set;
    // without the fallback the stroke would paint the canvas default (opaque
    // black) over a label that asked for its own fill as the outline.
    const ctx = textCtx();
    stubFonts();
    const root = document.createElement("div");
    pinBox(root, 10, 10, 60, 20);
    root.textContent = "100 m";
    const bg = "rgb(10, 10, 10)";
    const restore = withStyle({
      backgroundColor: bg,
      borderRadius: "0px",
      borderWidth: "1px",
      borderStyle: "solid",
      borderColor: "",
      fontSize: "14px",
      fontFamily: "sans-serif",
      color: "#fff",
      fontWeight: "400",
    });
    try {
      await renderTextLabels(makeRenderer().container, positionedRC(1000, 1000, ctx), [
        root,
      ]);
      expect(ctx.strokeRect).toHaveBeenCalledTimes(1);
      expect(ctx.strokeStyle).toBe(bg);
    } finally {
      restore();
    }
  });
});

describe("renderIconBackgrounds", () => {
  type StyleMap = Record<string, string>;
  const BASE: StyleMap = {
    display: "block",
    visibility: "visible",
    opacity: "1",
    backgroundImage: "none",
    backgroundColor: "transparent",
    maskImage: "none",
    borderStyle: "none",
    borderWidth: "0px",
    borderColor: "transparent",
    borderRadius: "0px",
  };
  const mockStyles = (map: Map<Element, StyleMap>) => {
    vi.spyOn(window, "getComputedStyle").mockImplementation((el: Element) => {
      const props = map.get(el) ?? BASE;
      return Object.assign(Object.create(null), props, {
        getPropertyValue: (prop: string) => props[prop] ?? "",
      });
    });
  };
  const boxOf = <T extends HTMLElement | SVGSVGElement>(
    el: T,
    left: number,
    top: number,
    w: number,
    h: number,
  ): T => {
    el.getBoundingClientRect = () =>
      ({ left, top, width: w, height: h, right: left + w, bottom: top + h }) as DOMRect;
    return el;
  };

  it("paints a descendant's flat background and border", () => {
    // A DivIcon's pin body is a child element: the root that Leaflet creates
    // is transparent.  The export used to look only at the root, so the pin
    // never reached the canvas.
    const ctx = textCtx();
    const root = boxOf(document.createElement("div"), 10, 10, 40, 40);
    const child = boxOf(document.createElement("div"), 15, 15, 20, 20);
    root.appendChild(child);
    mockStyles(
      new Map<Element, StyleMap>([
        [
          child,
          {
            ...BASE,
            backgroundColor: "rgb(0, 204, 102)",
            borderStyle: "solid",
            borderWidth: "2px",
            borderColor: "rgb(0, 68, 0)",
            borderRadius: "50%",
          },
        ],
      ]),
    );

    renderIconBackgrounds(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);

    expect(ctx.fillStyle).toBe("rgb(0, 204, 102)");
    // 50% of the 20x20 box is a 10px corner radius (the pill becomes a circle).
    expect(ctx.roundRect).toHaveBeenCalledWith(15, 15, 20, 20, 10);
    expect(ctx.fill).toHaveBeenCalled();
    expect(ctx.strokeStyle).toBe("rgb(0, 68, 0)");
    expect(ctx.lineWidth).toBe(2);
  });

  it("leaves sprite, mask and label paints to their own channels", () => {
    const ctx = textCtx();
    const root = boxOf(document.createElement("div"), 10, 10, 80, 80);
    const sprite = boxOf(document.createElement("div"), 20, 20, 20, 20);
    const masked = boxOf(document.createElement("div"), 40, 40, 20, 20);
    const label = boxOf(document.createElement("div"), 10, 60, 40, 16);
    label.setAttribute("data-foliplus-export", "label");
    const labelChild = boxOf(document.createElement("span"), 12, 62, 10, 10);
    label.appendChild(labelChild);
    const plain = boxOf(document.createElement("div"), 60, 60, 12, 12);
    root.append(sprite, masked, label, plain);
    mockStyles(
      new Map<Element, StyleMap>([
        [sprite, { ...BASE, backgroundImage: 'url("sprite.png")' }],
        [
          masked,
          { ...BASE, maskImage: 'url("mask.png")', backgroundColor: "rgb(255, 0, 0)" },
        ],
        [labelChild, { ...BASE, backgroundColor: "rgb(0, 0, 255)" }],
        [plain, { ...BASE, backgroundColor: "rgb(1, 2, 3)" }],
      ]),
    );

    renderIconBackgrounds(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);

    // Sprite (renderMarkers), mask chassis (renderMarkers) and label chrome
    // (renderTextLabels) keep their own painter; only the plain child lands
    // here.
    expect(ctx.fillStyle).toBe("rgb(1, 2, 3)");
    expect(ctx.fillRect).toHaveBeenCalledTimes(1);
    expect(ctx.fillRect).toHaveBeenCalledWith(60, 60, 12, 12);
  });

  it("leaves a label root to the label painter", () => {
    const ctx = textCtx();
    const root = boxOf(document.createElement("div"), 10, 10, 60, 20);
    root.setAttribute("data-foliplus-export", "label");
    mockStyles(
      new Map<Element, StyleMap>([
        [root, { ...BASE, backgroundColor: "rgb(20, 20, 20)" }],
      ]),
    );

    renderIconBackgrounds(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);

    expect(ctx.fillRect).not.toHaveBeenCalled();
    expect(ctx.roundRect).not.toHaveBeenCalled();
  });

  it("skips svg, excluded, empty and off-crop children", () => {
    // None of these can be a flat paint: an SVG element is not an HTMLElement
    // (it has its own painter), the opt-out is the author's call, a zero-size
    // box has nothing to fill, and an off-crop box would draw nothing.
    const ctx = textCtx();
    const root = boxOf(document.createElement("div"), 10, 10, 200, 200);
    const svg = document.createElementNS(CONST.SVG_NS, "svg");
    boxOf(svg, 12, 12, 10, 10);
    const excluded = boxOf(document.createElement("div"), 20, 20, 10, 10);
    excluded.setAttribute("data-foliplus-export", "exclude");
    const empty = boxOf(document.createElement("div"), 30, 30, 0, 0);
    const offCrop = boxOf(document.createElement("div"), 5000, 5000, 10, 10);
    const visible = boxOf(document.createElement("div"), 40, 40, 10, 10);
    root.append(svg, excluded, empty, offCrop, visible);
    mockStyles(
      new Map<Element, StyleMap>([
        [excluded, { ...BASE, backgroundColor: "rgb(1, 1, 1)" }],
        [empty, { ...BASE, backgroundColor: "rgb(2, 2, 2)" }],
        [offCrop, { ...BASE, backgroundColor: "rgb(3, 3, 3)" }],
        [visible, { ...BASE, backgroundColor: "rgb(4, 5, 6)" }],
      ]),
    );

    renderIconBackgrounds(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);

    expect(ctx.fillRect).toHaveBeenCalledTimes(1);
    expect(ctx.fillRect).toHaveBeenCalledWith(40, 40, 10, 10);
  });

  it("paints a square border with rect primitives when there is no radius", () => {
    // An empty and a "0px" radius both resolve to 0 corners: the fill and the
    // stroke use fillRect/strokeRect, not the path-based roundRect.
    const ctx = textCtx();
    const root = boxOf(document.createElement("div"), 10, 10, 40, 40);
    const chip = boxOf(document.createElement("div"), 12, 12, 24, 16);
    const keyword = boxOf(document.createElement("div"), 40, 12, 10, 10);
    root.append(chip, keyword);
    mockStyles(
      new Map<Element, StyleMap>([
        [
          chip,
          {
            ...BASE,
            backgroundColor: "rgb(0, 128, 255)",
            borderStyle: "solid",
            borderWidth: "1px",
            borderColor: "rgb(0, 0, 0)",
            borderRadius: "",
          },
        ],
        [keyword, { ...BASE, backgroundColor: "rgb(7, 7, 7)", borderRadius: "auto" }],
      ]),
    );

    renderIconBackgrounds(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);

    expect(ctx.fillRect).toHaveBeenCalledWith(12, 12, 24, 16);
    expect(ctx.strokeRect).toHaveBeenCalledWith(12, 12, 24, 16);
    // A keyword radius ("auto") has no pixel value: square corners, no path.
    expect(ctx.fillRect).toHaveBeenCalledWith(40, 12, 10, 10);
    expect(ctx.roundRect).not.toHaveBeenCalled();
  });

  it("uses the first component of a shorthand radius", () => {
    const ctx = textCtx();
    const root = boxOf(document.createElement("div"), 10, 10, 40, 40);
    const child = boxOf(document.createElement("div"), 10, 10, 20, 20);
    root.appendChild(child);
    mockStyles(
      new Map<Element, StyleMap>([
        [child, { ...BASE, backgroundColor: "rgb(9, 9, 9)", borderRadius: "8px 4px" }],
      ]),
    );

    renderIconBackgrounds(makeRenderer().container, positionedRC(1000, 1000, ctx), [
      root,
    ]);

    expect(ctx.roundRect).toHaveBeenCalledWith(10, 10, 20, 20, 8);
  });
});

describe("renderMarkers — asset failure reporting", () => {
  it("counts and deduplicates a sprite it could not load", async () => {
    const ctx = textCtx();
    const root = pinBox(document.createElement("div"), 10, 10, 40, 40);
    const restore = withStyle({
      display: "block",
      visibility: "visible",
      opacity: "1",
      backgroundImage: 'url("sprite.png")',
      backgroundSize: "64px 64px",
      backgroundPosition: "0 0",
      backgroundColor: "transparent",
    });
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
    vi.mocked(UTIL.loadImageBitmap).mockImplementation(
      (_url: string, onError?: (error: unknown) => void) => {
        onError?.(new Error("HTTP 403"));
        return Promise.resolve(null);
      },
    );
    try {
      const rc = positionedRC(1000, 1000, ctx) as RenderContext;
      await renderMarkers(makeRenderer().container, rc, [root]);
      // Two roots referencing the same sprite must not double-report it.
      await renderMarkers(makeRenderer().container, rc, [root]);

      expect(rc.failedAssets).toEqual([{ src: "sprite.png", reason: "HTTP 403" }]);
    } finally {
      restore();
    }
  });
});
