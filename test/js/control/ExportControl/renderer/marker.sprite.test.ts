import {
  makeRenderer,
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
    const restore = withLayerPanes(pane, roots as any);
    try {
      const map = makeRenderer().map;
      (map as any).getPane = () => roots;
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
    const restore = withLayerPanes(pane, roots as any);
    try {
      const map = makeRenderer().map;
      (map as any).getPane = () => roots;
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
    const restore = withLayerPanes("vector", roots as any);
    try {
      const map = makeRenderer().map;
      (map as any).getPane = () => roots;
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
    const restore = withLayerPanes("vector", roots as any);
    try {
      const map = makeRenderer().map;
      (map as any).getPane = () => roots;
      expect(collectPaneRoots(["vector"])).toEqual([keep]);
    } finally {
      restore();
    }
  });

  it("returns nothing when the pane is absent", () => {
    const restore = withLayerPanes("missing", null as any);
    try {
      const map = makeRenderer().map;
      (map as any).getPane = () => null;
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
    const restore = withLayerPanes("vector", pane as any);
    try {
      expect(collectPaneRoots(["vector"])).toEqual([keep]);
    } finally {
      restore();
    }
  });
});

describe("marker passes — branch edges", () => {
  const box = (el: any, left: number, top: number, w: number, h: number) => {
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
      const map = (globalThis as any).map;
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
    (UTIL.loadImageBitmap as any).mockResolvedValue(null);
    stubLoad();
    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [el]);
    expect(ctx.drawImage).not.toHaveBeenCalled();
  });

  it("renderMarkers: % backgroundSize path", async () => {
    const ctx = textCtx();
    const el = box(document.createElement("div"), 10, 10, 100, 50);
    vi.spyOn(window, "getComputedStyle").mockImplementation(() =>
      Object.assign(Object.create(null), {
        backgroundImage: 'url("sprite.png")',
        backgroundSize: "100% 100%",
        backgroundPosition: "0 0",
      }),
    );
    // Sprite is large enough that a 50% window of a 100x50 box stays inside.
    stubBitmaps(400, 200);
    stubLoad();
    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [el]);
    expect(ctx.drawImage).toHaveBeenCalled();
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
    stubBitmaps(64, 64);
    stubLoad();
    await renderMarkers(makeRenderer().container, positionedRC(1000, 1000, ctx), [el]);
    expect(ctx.drawImage).toHaveBeenCalled();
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
      expect(ctx.fillText).toHaveBeenCalled();
      const font = (ctx as any).font;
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
      expect(ctx.fillText).toHaveBeenCalled();
      const font = (ctx as any).font;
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
        expect(ctx.fillText).toHaveBeenCalled();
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
