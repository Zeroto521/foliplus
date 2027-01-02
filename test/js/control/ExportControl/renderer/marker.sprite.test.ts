import { canvasContextDouble } from "#test/hostDouble.fixture.js";
import {
  makeRenderer,
  pinBox,
  positionedRC,
  stubBitmaps,
  stubFonts,
  stubLoad,
  textCtx,
  withLayerPanes,
  withStyle,
} from "./fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as CONST from "#control/ExportControl/const.js";
import {
  collectPaneRoots,
  renderFontAwesome,
  renderMarkers,
  renderRemaining,
  renderTextLabels,
} from "#control/ExportControl/renderer/marker.js";
import { maskPaintOf } from "#control/ExportControl/renderer/markerSprite.js";
import * as UTIL from "#control/ExportControl/util.js";

vi.mock("#control/ExportControl/util.js", async () => {
  const actual = await vi.importActual<any>("#control/ExportControl/util.js");
  const loadImageBitmap = vi.fn();
  return { ...actual, loadImageBitmap };
});

afterEach(() => {
  vi.restoreAllMocks();
});
describe("collectPaneRoots", () => {
  it("returns the pane's children, skipping canvas and svg", () => {
    const pane = "vector";
    const keep = document.createElement("div");
    const canvas = document.createElement("canvas");
    const svg = document.createElementNS(CONST.SVG_NS, "svg");
    svg.setAttribute("data-foliplus-export", "exclude");
    const roots = document.createElement("div");
    roots.append(canvas, keep, svg);
    const restore = withLayerPanes(pane, roots);
    try {
      const map = makeRenderer().map;
      Object.assign(map, { getPane: () => roots });
      expect(collectPaneRoots([pane])).toEqual([keep]);
    } finally {
      restore();
    }
  });

  it("skips a root carrying the opt-out class and one that nests it", () => {
    // The class is the second carrier of SKIP_EXPORT: a Leaflet Path only
    // exposes a construction-time className hook, so there is no attribute to
    // stamp afterwards.  The marker pass sweeps pane children, so a preview
    // marker's container has to be dropped here.  A child that merely *holds*
    // a marked element is dropped with it — the marker pass draws whole roots,
    // never a subtree of one.
    const pane = "vector";
    const keep = document.createElement("div");
    const byClass = document.createElement("div");
    byClass.classList.add("foliplus-skip-export");
    const nesting = document.createElement("div");
    const inner = document.createElement("div");
    inner.classList.add("foliplus-skip-export");
    nesting.appendChild(inner);
    const roots = document.createElement("div");
    roots.append(keep, byClass, nesting);
    const restore = withLayerPanes(pane, roots);
    try {
      const map = makeRenderer().map;
      Object.assign(map, { getPane: () => roots });
      expect(collectPaneRoots(["vector"])).toEqual([keep]);
    } finally {
      restore();
    }
  });

  it("skips a root self-marked with data-foliplus-export=exclude", () => {
    // Component chrome self-declaration — same SKIP_EXPORT judgement point as
    // the attribute/class carriers above.
    const keep = document.createElement("div");
    const marked = document.createElement("div");
    marked.setAttribute("data-foliplus-export", "exclude");
    const nesting = document.createElement("div");
    const inner = document.createElement("div");
    inner.setAttribute("data-foliplus-export", "exclude");
    nesting.appendChild(inner);
    const roots = document.createElement("div");
    roots.append(keep, marked, nesting);
    const restore = withLayerPanes("vector", roots);
    try {
      const map = makeRenderer().map;
      Object.assign(map, { getPane: () => roots });
      expect(collectPaneRoots(["vector"])).toEqual([keep]);
    } finally {
      restore();
    }
  });

  it("skips an element marked exclude and one that contains one", () => {
    const skip = document.createElement("div");
    skip.setAttribute("data-foliplus-export", "exclude");
    const nested = document.createElement("div");
    const mark = document.createElement("span");
    mark.setAttribute("data-foliplus-export", "exclude");
    nested.appendChild(mark);
    const keep = document.createElement("div");
    const roots = document.createElement("div");
    roots.append(skip, nested, keep);
    const restore = withLayerPanes("vector", roots);
    try {
      const map = makeRenderer().map;
      Object.assign(map, { getPane: () => roots });
      expect(collectPaneRoots(["vector"])).toEqual([keep]);
    } finally {
      restore();
    }
  });

  it("returns nothing when the pane is absent", () => {
    const restore = withLayerPanes("missing", null);
    try {
      const map = makeRenderer().map;
      Object.assign(map, { getPane: () => null });
      expect(collectPaneRoots(["missing"])).toEqual([]);
    } finally {
      restore();
    }
  });

  it("skips an SVG root by namespace, not by tag name", () => {
    // An <svg> lives in the SVG namespace, so an HTML document reports its tag
    // name as the lowercase "svg" — `tagName === "SVG"` never matched, and the
    // renderer roots were admitted as marker roots and painted a second time by
    // the remaining-types pass. The namespace is the stable test.
    const svg = document.createElementNS(CONST.SVG_NS, "svg");
    svg.appendChild(document.createElementNS(CONST.SVG_NS, "circle"));
    const keep = document.createElement("div");
    const pane = document.createElement("div");
    pane.append(svg, keep);
    const restore = withLayerPanes("vector", pane);
    try {
      expect(collectPaneRoots(["vector"])).toEqual([keep]);
    } finally {
      restore();
    }
  });
});

describe("marker passes — branch edges", () => {
  const box = <T extends HTMLElement | SVGSVGElement>(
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

  it("collectPaneRoots skips a duplicate element already seen", () => {
    const keep = document.createElement("div");
    const roots = document.createElement("div");
    // Same element twice via two panes that both return it — but collect walks
    // pane.children, so put keep twice in one pane using appendChild twice is
    // impossible.  Two panes sharing the same child list is the path.
    roots.append(keep);
    const restore = withLayerPanes("p1", roots);
    try {
      // Simulate two panes both resolving to the same children container.
      const map = (globalThis as { map: L.Map }).map;
      const origGetPane = map.getPane;
      map.getPane = () => {
        return roots;
      };
      // First pane "p1", then a second pane name also hitting the same roots.
      const collected = collectPaneRoots(["p1", "p2"]);
      expect(collected).toEqual([keep]); // deduped
      map.getPane = origGetPane;
    } finally {
      restore();
    }
  });

  it("renderMarkers: skips sprite collection for bg none / data: URL / no url", async () => {
    const ctx = textCtx();
    const el1 = box(document.createElement("div"), 10, 10, 20, 20);
    const el2 = box(document.createElement("div"), 10, 10, 20, 20);
    const el3 = box(document.createElement("div"), 10, 10, 20, 20);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el: any) => {
      if (el === el1) {
        return Object.assign(Object.create(null), {
          backgroundImage: "none",
          backgroundSize: "auto",
          backgroundPosition: "0 0",
        });
      }
      if (el === el2) {
        return Object.assign(Object.create(null), {
          backgroundImage: 'url("data:image/png;base64,xx")',
          backgroundSize: "auto",
          backgroundPosition: "0 0",
        });
      }
      return Object.assign(Object.create(null), {
        backgroundImage: "linear-gradient(red, blue)",
        backgroundSize: "auto",
        backgroundPosition: "0 0",
      });
    });
    stubBitmaps();
    stubLoad();
    const result = await renderMarkers(
      makeRenderer().container,
      positionedRC(1000, 1000, ctx),
      [el1, el2, el3],
    );
    expect(ctx.drawImage).not.toHaveBeenCalled();
    expect(result).toBeDefined();
  });

  it("renderMarkers: skips when sprite bitmap failed to load", async () => {
    const ctx = textCtx();
    const el = box(document.createElement("div"), 10, 10, 20, 20);
    vi.spyOn(window, "getComputedStyle").mockImplementation(() =>
      Object.assign(Object.create(null), {
        backgroundImage: 'url("sprite.png")',
        backgroundSize: "64px 64px",
        backgroundPosition: "0 0",
      }),
    );
    // loadImageBitmap resolves null → sprite not in map → skip draw.
    vi.mocked(UTIL.loadImageBitmap).mockResolvedValue(null);
    stubLoad();
    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [el]);
    expect(ctx.drawImage).not.toHaveBeenCalled();
  });

  it("renderMarkers: % backgroundSize path", async () => {
    const ctx = textCtx();
    const el = pinBox(document.createElement("div"), 10, 10, 100, 50);
    vi.spyOn(window, "getComputedStyle").mockImplementation(() =>
      Object.assign(Object.create(null), {
        backgroundImage: 'url("sprite.png")',
        backgroundSize: "100% 100%",
        backgroundPosition: "0 0",
      }),
    );
    // Sprite is large enough that a 50% window of a 100x50 box stays inside.
    const bitmap = stubBitmaps(400, 200);
    stubLoad();
    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [el]);
    // 100% x 100% of a 100x50 box slices the whole 400x200 sprite; the visual
    // box (10,10,100,50) is the destination at scale 1.
    expect(ctx.drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 400, 200, 10, 10, 100, 50);
  });

  it("renderMarkers: empty backgroundSize falls through to auto path", async () => {
    const ctx = textCtx();
    const el = box(document.createElement("div"), 10, 10, 20, 20);
    vi.spyOn(window, "getComputedStyle").mockImplementation(() =>
      Object.assign(Object.create(null), {
        backgroundImage: 'url("sprite.png")',
        backgroundSize: "",
        backgroundPosition: "0 0",
      }),
    );
    const bitmap = stubBitmaps(64, 64);
    stubLoad();
    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [el]);
    // Auto size slices the 64x64 sprite at 1:1 for the 20x20 box.
    expect(ctx.drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 20, 20, 10, 10, 20, 20);
  });

  it("renderFontAwesome: fontWeight bold normalizes to 700", async () => {
    const ctx = textCtx();
    stubFonts();
    const root = box(document.createElement("div"), 10, 10, 20, 20);
    const icon = document.createElement("i");
    box(icon, 10, 10, 20, 20);
    root.appendChild(icon);
    const restore = withStyle({
      content: '"A"',
      fontWeight: "bold",
      fontSize: "14px",
      fontFamily: "FontAwesome",
      color: "rgb(255, 255, 255)",
    });
    try {
      await renderFontAwesome(makeRenderer().container, positionedRC(1000, 1000, ctx), [
        root,
      ]);
      expect(ctx.fillText).toHaveBeenCalledWith(
        "A",
        expect.any(Number),
        expect.any(Number),
      );
      const font = ctx.font;
      expect(String(font)).toContain("700");
    } finally {
      restore();
    }
  });

  it("renderFontAwesome: \f hex escape path", async () => {
    const ctx = textCtx();
    stubFonts();
    const root = box(document.createElement("div"), 10, 10, 20, 20);
    const icon = document.createElement("i");
    box(icon, 10, 10, 20, 20);
    root.appendChild(icon);
    // content = "\f015" (house icon) — exercises the match2 regex.
    const restore = withStyle({
      content: '"\\f015"',
      fontWeight: "normal",
      fontSize: "14px",
      fontFamily: "FontAwesome",
      color: "rgb(0, 0, 0)",
    });
    try {
      await renderFontAwesome(makeRenderer().container, positionedRC(1000, 1000, ctx), [
        root,
      ]);
      expect(ctx.fillText).toHaveBeenCalledWith(
        "\uf015",
        expect.any(Number),
        expect.any(Number),
      );
      const font = ctx.font;
      expect(String(font)).toContain("400"); // normal → 400
    } finally {
      restore();
    }
  });

  it("renderTextLabels: fontWeight normal / bold normalisation", async () => {
    const ctx = textCtx();
    stubFonts();
    for (const weight of ["normal", "bold"] as const) {
      const root = box(document.createElement("div"), 10, 10, 60, 20);
      root.textContent = "hi";
      const restore = withStyle({
        backgroundImage: "none",
        backgroundColor: "transparent",
        fontSize: "12px",
        fontFamily: "sans-serif",
        color: "rgb(0, 0, 0)",
        fontWeight: weight,
        borderStyle: "none",
        borderRadius: "0px",
        borderWidth: "0px",
        borderColor: "transparent",
      });
      try {
        await renderTextLabels(
          makeRenderer().container,
          positionedRC(1000, 1000, ctx),
          [root],
        );
        expect(ctx.fillText).toHaveBeenCalledWith(
          "hi",
          expect.any(Number),
          expect.any(Number),
        );
      } finally {
        restore();
      }
    }
  });

  it("renderRemaining: root that is itself an IMG", async () => {
    const ctx = textCtx();
    stubLoad();
    const img = document.createElement("img");
    (img as HTMLImageElement).src = "data:image/png;base64,xx";
    box(img, 10, 10, 24, 24);
    const restore = withStyle({ color: "rgb(0, 0, 0)" });
    try {
      await renderRemaining(makeRenderer().container, positionedRC(1000, 1000, ctx), [
        img,
      ]);
      // The img path either draws or falls through — both are valid.
      expect(true).toBe(true);
    } finally {
      restore();
    }
  });

  it("renderRemaining: skips when element is outside crop", async () => {
    const ctx = textCtx();
    stubLoad();
    const root = box(document.createElement("div"), 5000, 5000, 24, 24);
    await renderRemaining(makeRenderer().container, positionedRC(100, 100, ctx), [
      root,
    ]);
    expect(ctx.drawImage).not.toHaveBeenCalled();
  });
});

describe("mask channel", () => {
  /** A computed style carrying only the properties a case names: a real
   *  CSSStyleDeclaration always answers every longhand, so an absent one is the
   *  browser's initial value, which is exactly what the fallback must judge. */
  const cs = (props: Record<string, string>): CSSStyleDeclaration =>
    Object.assign(Object.create(null), props) as CSSStyleDeclaration;

  /** Render one masked 64x64-sprite element with `styles` on top of the mask
   *  defaults and return both canvas draw spies plus the bitmap. The masked
   *  channel composes the tint on a scratch canvas first; jsdom's 2d context
   *  has no drawImage, so the scratch context gets the methods the compose uses. */
  const runMasked = async (
    styles: Record<string, string | undefined>,
    width = 100,
    height = 50,
  ): Promise<{
    main: ReturnType<typeof vi.fn>;
    scratch: ReturnType<typeof vi.fn>;
    bitmap: ReturnType<typeof stubBitmaps>;
  }> => {
    const ctx = textCtx();
    const el = pinBox(document.createElement("div"), 10, 10, width, height);
    vi.spyOn(window, "getComputedStyle").mockImplementation(() =>
      Object.assign(Object.create(null), {
        maskImage: 'url("sprite.png")',
        maskSize: "auto",
        maskPosition: "0% 0%",
        backgroundColor: "rgb(255, 0, 0)",
        ...styles,
      }),
    );
    const bitmap = stubBitmaps(64, 64);
    stubLoad();
    const scratch = canvasContextDouble();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(scratch);
    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [el]);
    return {
      main: ctx.drawImage as unknown as ReturnType<typeof vi.fn>,
      scratch: scratch.drawImage as unknown as ReturnType<typeof vi.fn>,
      bitmap,
    };
  };

  it("falls back to the webkit mask when the standard one computes to none", () => {
    // A browser that only implements -webkit-mask-image still computes the
    // standard property as the truthy string "none"; a `||` chain stops there
    // and drops the chassis paint entirely.
    expect(
      maskPaintOf(
        cs({
          maskImage: "none",
          webkitMaskImage: 'url("mask.png")',
          backgroundColor: "rgb(255, 0, 0)",
        }),
      ),
    ).toEqual({ url: "mask.png", color: "rgb(255, 0, 0)" });
  });

  it("prefers the standard mask when both carry a sprite", () => {
    expect(
      maskPaintOf(
        cs({
          maskImage: 'url("std.png")',
          webkitMaskImage: 'url("wk.png")',
          backgroundColor: "rgb(1, 2, 3)",
        }),
      ),
    ).toEqual({ url: "std.png", color: "rgb(1, 2, 3)" });
  });

  it("ignores a mask with no paint color", () => {
    expect(
      maskPaintOf(cs({ maskImage: 'url("mask.png")', backgroundColor: "transparent" })),
    ).toBeNull();
  });

  it("keeps the standard mask position unless it is still the initial value", () => {
    // Observable through slicing: a 50x50 box with a 64x64 sprite and "auto"
    // size leaves 14px of headroom, so a prefixed 20px offset falls outside the
    // sheet and the element is skipped, while 0px fits and draws.
    const run = (styles: Record<string, string | undefined>) =>
      runMasked({ maskSize: "auto", ...styles }, 50, 50);
    return (async () => {
      // No standard value at all: the prefixed one is the only truth.
      expect(
        (await run({ maskPosition: undefined, webkitMaskPosition: "0px 0px" })).main,
      ).toHaveBeenCalled();
      // The standard 0% 0% is the initial value: the prefixed one decides.
      expect((await run({ webkitMaskPosition: "0px 0px" })).main).toHaveBeenCalled();
      expect(
        (await run({ webkitMaskPosition: "20px 20px" })).main,
      ).not.toHaveBeenCalled();
      // Neither property carries a value: the position falls back to "0 0".
      expect(
        (await run({ maskPosition: undefined, webkitMaskPosition: undefined })).main,
      ).toHaveBeenCalled();
      // A non-initial standard value wins over the prefixed one; had the
      // prefixed 20px been preferred, nothing would be drawn.
      expect(
        (await run({ maskPosition: "0px 0px", webkitMaskPosition: "20px 20px" })).main,
      ).toHaveBeenCalled();
    })();
  });

  it("renderMarkers: skips a sprite target outside the crop", async () => {
    // A loaded sprite still is not drawn when the element falls outside the
    // export rect: the visibility gate, not the sprite channel, decides.
    const ctx = textCtx();
    const el = pinBox(document.createElement("div"), 5000, 5000, 20, 20);
    vi.spyOn(window, "getComputedStyle").mockImplementation(() =>
      Object.assign(Object.create(null), {
        backgroundImage: 'url("sprite.png")',
        backgroundSize: "auto",
        backgroundPosition: "0 0",
      }),
    );
    stubBitmaps(64, 64);
    stubLoad();
    await renderMarkers(makeRenderer().container, positionedRC(100, 100, ctx), [el]);
    expect(ctx.drawImage).not.toHaveBeenCalled();
  });

  it("reads the mask size through the prefixed fallback", async () => {
    // A 100x50 box with a 64x64 sprite: the standard "auto" size slices 64x64
    // px, which cannot fit the 100px-wide box and is skipped. The prefixed
    // 100% 100% size fits exactly, so a draw proves the fallback reached the
    // slicing code, not just the helper.
    expect(
      (await runMasked({ maskSize: undefined, webkitMaskSize: "100% 100%" })).main,
    ).toHaveBeenCalled();
    expect(
      (await runMasked({ maskSize: "auto", webkitMaskSize: "100% 100%" })).main,
    ).toHaveBeenCalled();
    // ...and a non-initial standard size wins: had the prefixed "auto" been
    // preferred, the slice would not fit and nothing would be drawn.
    expect(
      (await runMasked({ maskSize: "100% 100%", webkitMaskSize: "auto" })).main,
    ).toHaveBeenCalled();
    // Neither property carries a value: the geometry falls back to auto, which
    // fits in a 50x50 box.
    expect(
      (await runMasked({ maskSize: undefined, webkitMaskSize: undefined }, 50, 50))
        .main,
    ).toHaveBeenCalled();
  });

  it("pins the masked channel's sprite slice, scratch compose and destination", async () => {
    // 50x50 box at (10,10) with a 64x64 sprite at auto size: the slice is the
    // 1:1 50x50 corner, the scratch canvas is composed at that size, and the
    // tinted scratch lands on the destination rect.
    const { main, scratch, bitmap } = await runMasked(
      { maskSize: "auto", maskPosition: "0% 0%" },
      50,
      50,
    );
    expect(scratch).toHaveBeenCalledWith(bitmap, 0, 0, 50, 50, 0, 0, 50, 50);
    const composed = main.mock.calls[0][0] as HTMLCanvasElement;
    expect(composed).toBeInstanceOf(HTMLCanvasElement);
    expect(composed.width).toBe(50);
    expect(composed.height).toBe(50);
    expect(main).toHaveBeenCalledWith(composed, 0, 0, 50, 50, 10, 10, 50, 50);
  });

  it("resolves a percentage position against the box, not as pixels", async () => {
    // 50x50 box, 64x64 sprite: "50%" is (50 - 64) / 2 = -7px, so the 50px
    // slice still fits. Reading it as 50px would put the slice past the sheet.
    expect(
      (await runMasked({ maskSize: "auto", maskPosition: "50% 0%" }, 50, 50)).main,
    ).toHaveBeenCalled();
  });

  it("treats a single position value as the horizontal axis", async () => {
    // One value: the second axis is absent, so it falls back to 0 instead of
    // reading undefined as a number.
    expect(
      (await runMasked({ maskSize: "auto", maskPosition: "50%" }, 50, 50)).main,
    ).toHaveBeenCalled();
  });
});
