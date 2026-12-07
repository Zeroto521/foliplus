import { installDomEventStub, resetDom } from "./panelHost.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computePlacement,
  createRowPanel,
  pinRowPanel,
  unpinRowPanel,
} from "#ui/index.js";

// The row panel's layout policy is private; mirror the module constants so the
// assertions keep naming the policy instead of bare pixels.
const ROW_PANEL_EDGE = 8;
const ROW_PANEL_MIN_HEIGHT = 120;
const ROW_PANEL_TOP_INSET = 8;

beforeEach(installDomEventStub);
afterEach(resetDom);

describe("createRowPanel", () => {
  const opts = {
    cssClass: "foliplus-layer-style-panel",
    title: "Style",
    iconSvg: "<svg></svg>",
    closeTitle: "Collapse",
    iconClass: "foliplus-layer-style-icon foliplus-header-icon",
  };

  it("builds the shared row-panel shell with a dialog role", () => {
    const { panel, header, content } = createRowPanel(opts);

    expect(panel.classList.contains("foliplus-panel")).toBe(true);
    expect(panel.classList.contains("foliplus-row-panel")).toBe(true);
    expect(panel.classList.contains(opts.cssClass)).toBe(true);
    expect(panel.getAttribute("role")).toBe("dialog");
    expect(panel.contains(header)).toBe(true);
    expect(panel.contains(content)).toBe(true);
    expect(content.classList.contains("foliplus-panel-content")).toBe(true);
  });

  it("names the dialog after the header title by default", () => {
    // Most row panels are named by the same string they show; the attributes
    // panel overrides it because its header shows the layer, not the surface.
    expect(createRowPanel(opts).panel.getAttribute("aria-label")).toBe("Style");
  });

  it("takes an explicit accessible name when the two differ", () => {
    const { panel } = createRowPanel({ ...opts, ariaLabel: "Layer attributes" });

    expect(panel.getAttribute("aria-label")).toBe("Layer attributes");
    expect(panel.querySelector(".foliplus-header-title")?.textContent).toContain(
      "Style",
    );
  });

  it("sizes the icon through the caller's class", () => {
    const { header } = createRowPanel(opts);

    const icon = header.querySelector(".foliplus-header-icon");
    expect(icon?.className).toContain("foliplus-layer-style-icon");
    expect(header.querySelector(".foliplus-close-btn")).not.toBeNull();
  });
});

describe("pinRowPanel", () => {
  type Box = { top: number; left: number; width: number; height: number };

  const stubBox = (el: HTMLElement, box: Box): void => {
    el.getBoundingClientRect = () =>
      ({
        top: box.top,
        left: box.left,
        width: box.width,
        height: box.height,
        right: box.left + box.width,
        bottom: box.top + box.height,
        x: box.left,
        y: box.top,
        toJSON: () => ({}),
      }) as DOMRect;
  };

  const setViewport = (width: number, height: number): void => {
    Object.defineProperty(window, "innerWidth", {
      value: width,
      configurable: true,
    });
    Object.defineProperty(window, "innerHeight", {
      value: height,
      configurable: true,
    });
  };

  const make = (card: { width: number; height: number }) => {
    const row = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(row, panel);
    stubBox(panel, { top: 0, left: 0, ...card });
    return { row, panel };
  };

  beforeEach(() => setViewport(1024, 720));

  it("drops the card under its row, right-aligned with it", () => {
    const { row, panel } = make({ width: 280, height: 200 });
    stubBox(row, { top: 100, left: 10, width: 300, height: 30 });

    pinRowPanel(panel, row);

    // Right edge == row right (310), clamped inside the viewport.
    expect(panel.style.left).toBe("30px");
    expect(panel.style.top).toBe("132px");
  });

  it("flips upward when the strip below the row is the tight side", () => {
    // A bottom-row anchor has 88px below it and 598px above: the card lands
    // above the row and keeps its full natural height inside the upper strip.
    const { row, panel } = make({ width: 280, height: 400 });
    stubBox(row, { top: 600, left: 10, width: 300, height: 30 });

    pinRowPanel(panel, row);

    expect(panel.classList.contains("foliplus-row-panel-up")).toBe(true);
    expect(panel.style.top).toBe("198px");
    expect(panel.style.getPropertyValue("--foliplus-row-panel-max-height")).toBe(
      "400px",
    );
  });

  it("caps a long card to the strip below its row", () => {
    // 388px below, 298px above, 600px of content: flipping would be tighter,
    // so the card stays under the row and its content scrolls inside the cap.
    const { row, panel } = make({ width: 280, height: 600 });
    stubBox(row, { top: 300, left: 10, width: 300, height: 30 });

    pinRowPanel(panel, row);

    expect(panel.classList.contains("foliplus-row-panel-up")).toBe(false);
    expect(panel.style.top).toBe("332px");
    expect(panel.style.getPropertyValue("--foliplus-row-panel-max-height")).toBe(
      "388px",
    );
  });

  it("reads the natural height from the content's scroll box", () => {
    // The card is the flex column; `.foliplus-panel-content` is what scrolls.
    // 300px of visible content over 700px of natural content adds 400px of
    // unseen rows to the measured card, so the cap must use 800px, not 400px.
    const { row, panel } = make({ width: 280, height: 400 });
    stubBox(row, { top: 100, left: 10, width: 300, height: 30 });
    const content = document.createElement("div");
    content.className = "foliplus-panel-content";
    Object.defineProperty(content, "clientHeight", { value: 300 });
    Object.defineProperty(content, "scrollHeight", { value: 700 });
    panel.appendChild(content);

    pinRowPanel(panel, row);

    // 588px below the row, 98px above -> stay down and cap to the strip.
    expect(panel.classList.contains("foliplus-row-panel-up")).toBe(false);
    expect(panel.style.getPropertyValue("--foliplus-row-panel-max-height")).toBe(
      "588px",
    );
  });

  const flushPlacement = (): Promise<void> =>
    new Promise(resolve => requestAnimationFrame(() => resolve()));

  it("clamps to the map box rather than the raw viewport", () => {
    // A map embedded in a page: its right edge is at 500 and its top at 100,
    // well inside the 1024x720 test viewport. The row sits past the right edge
    // and near the map's bottom, so both axes must use the map's box.
    const map = document.createElement("div");
    map.className = "leaflet-container";
    const row = document.createElement("div");
    const panel = document.createElement("div");
    map.append(row);
    row.append(panel);
    document.body.append(map);
    stubBox(map, { top: 100, left: 100, width: 400, height: 400 });
    stubBox(row, { top: 450, left: 400, width: 200, height: 30 });
    stubBox(panel, { top: 0, left: 0, width: 280, height: 200 });

    pinRowPanel(panel, row);

    // row.right - card.width = 320, clamped to map right (500) - 280 - 8.
    expect(panel.style.left).toBe("212px");
    expect(panel.classList.contains("foliplus-row-panel-up")).toBe(true);
    expect(panel.style.top).toBe("248px");
  });

  it("shrinks the card when the map is narrower than the card", () => {
    const map = document.createElement("div");
    map.className = "leaflet-container";
    const row = document.createElement("div");
    const panel = document.createElement("div");
    map.append(row);
    row.append(panel);
    document.body.append(map);
    stubBox(map, { top: 100, left: 100, width: 200, height: 400 });
    stubBox(row, { top: 200, left: 110, width: 180, height: 30 });
    stubBox(panel, { top: 0, left: 0, width: 280, height: 200 });

    pinRowPanel(panel, row);

    // 200px map - 2 * 8px edge. The card aligns to the map's left edge.
    expect(panel.style.maxWidth).toBe("184px");
    expect(panel.style.left).toBe("108px");
  });

  it("keeps a narrowed card capped when a later pass measures the narrowed box", async () => {
    const map = document.createElement("div");
    map.className = "leaflet-container";
    const row = document.createElement("div");
    const panel = document.createElement("div");
    map.append(row);
    row.append(panel);
    document.body.append(map);
    stubBox(map, { top: 100, left: 100, width: 200, height: 400 });
    stubBox(row, { top: 200, left: 110, width: 180, height: 30 });
    stubBox(panel, { top: 0, left: 0, width: 280, height: 200 });

    pinRowPanel(panel, row);
    expect(panel.style.maxWidth).toBe("184px");

    // A browser now reports the narrowed box. Re-reading that as the natural
    // width would clear the cap and grow the card back off the map.
    stubBox(panel, { top: 0, left: 0, width: 184, height: 200 });
    window.dispatchEvent(new Event("resize"));
    await flushPlacement();

    expect(panel.style.maxWidth).toBe("184px");
    expect(panel.style.left).toBe("108px");
  });

  it("clears the width cap and re-aligns when the map grows back", async () => {
    const map = document.createElement("div");
    map.className = "leaflet-container";
    const row = document.createElement("div");
    const panel = document.createElement("div");
    map.append(row);
    row.append(panel);
    document.body.append(map);
    stubBox(map, { top: 100, left: 100, width: 200, height: 400 });
    stubBox(row, { top: 200, left: 110, width: 180, height: 30 });
    stubBox(panel, { top: 0, left: 0, width: 280, height: 200 });

    pinRowPanel(panel, row);
    expect(panel.style.maxWidth).toBe("184px");

    // The map grows while the browser still reports the narrowed card. The
    // remembered natural width (280) wins: the cap clears and the card
    // right-aligns to the row again (450 - 280 = 170), instead of staying at
    // the narrowed width (266).
    stubBox(map, { top: 100, left: 100, width: 500, height: 400 });
    stubBox(row, { top: 200, left: 150, width: 300, height: 30 });
    stubBox(panel, { top: 0, left: 0, width: 184, height: 200 });
    window.dispatchEvent(new Event("resize"));
    await flushPlacement();

    expect(panel.style.maxWidth).toBe("");
    expect(panel.style.left).toBe("170px");
  });

  it("holds the floor inside the map's top edge on a short map", () => {
    // 8px below, 58px above, 300px of content: the flip lands on the wider
    // strip but the 120px floor is taller than it, so the top clamps to the
    // map's edge instead of escaping above it.
    const map = document.createElement("div");
    map.className = "leaflet-container";
    const row = document.createElement("div");
    const panel = document.createElement("div");
    map.append(row);
    row.append(panel);
    document.body.append(map);
    stubBox(map, { top: 100, left: 100, width: 400, height: 100 });
    stubBox(row, { top: 160, left: 120, width: 200, height: 30 });
    stubBox(panel, { top: 0, left: 0, width: 280, height: 300 });

    pinRowPanel(panel, row);

    expect(panel.classList.contains("foliplus-row-panel-up")).toBe(true);
    // 100px map - 2 * 8px edge: the 120px floor shrinks to the usable box.
    expect(panel.style.getPropertyValue("--foliplus-row-panel-max-height")).toBe(
      "84px",
    );
    expect(panel.style.top).toBe("108px");
  });

  it("keeps the last placement while the row is hidden (folded role)", async () => {
    const { row, panel } = make({ width: 280, height: 200 });
    stubBox(row, { top: 100, left: 10, width: 300, height: 30 });
    pinRowPanel(panel, row);

    stubBox(row, { top: 0, left: 0, width: 0, height: 0 });
    window.dispatchEvent(new Event("resize"));
    await flushPlacement();

    expect(panel.style.left).toBe("30px");
    expect(panel.style.top).toBe("132px");
  });

  it("follows the row on a scroll and a resize", async () => {
    const { row, panel } = make({ width: 280, height: 400 });
    stubBox(row, { top: 300, left: 10, width: 300, height: 30 });
    pinRowPanel(panel, row);
    expect(panel.style.top).toBe("332px");

    stubBox(row, { top: 200, left: 20, width: 300, height: 30 });
    window.dispatchEvent(new Event("resize"));
    await flushPlacement();
    expect(panel.style.top).toBe("232px");

    stubBox(row, { top: 100, left: 20, width: 300, height: 30 });
    window.dispatchEvent(new Event("scroll"));
    await flushPlacement();
    expect(panel.style.top).toBe("132px");
    // Placement never writes an inline height cap.
    expect(panel.style.maxHeight).toBe("");
  });

  it("returns the card to its CSS box once unpinned", async () => {
    const { row, panel } = make({ width: 280, height: 200 });
    stubBox(row, { top: 100, left: 10, width: 300, height: 30 });
    pinRowPanel(panel, row);
    expect(panel.style.top).toBe("132px");

    unpinRowPanel(row);
    expect(panel.classList.contains("foliplus-is-pinned")).toBe(false);
    expect(panel.classList.contains("foliplus-row-panel-up")).toBe(false);
    expect(panel.style.top).toBe("");
    expect(panel.style.left).toBe("");
    expect(panel.style.getPropertyValue("--foliplus-row-panel-max-height")).toBe("");

    // The page-level listener pair goes away with the last card, so a later
    // resize cannot move the released box.
    stubBox(row, { top: 400, left: 10, width: 300, height: 30 });
    window.dispatchEvent(new Event("resize"));
    await flushPlacement();
    expect(panel.style.top).toBe("");
  });

  it("releases the previous card when the same row is pinned again", () => {
    const row = document.createElement("div");
    const first = document.createElement("div");
    const second = document.createElement("div");
    document.body.append(row, first, second);
    stubBox(row, { top: 100, left: 10, width: 300, height: 30 });
    stubBox(first, { top: 0, left: 0, width: 280, height: 200 });
    stubBox(second, { top: 0, left: 0, width: 280, height: 200 });

    pinRowPanel(first, row);
    pinRowPanel(second, row);

    expect(first.classList.contains("foliplus-is-pinned")).toBe(false);
    expect(first.style.top).toBe("");
    expect(second.classList.contains("foliplus-is-pinned")).toBe(true);
    expect(second.style.top).toBe("132px");
  });

  it("drops a detached card instead of positioning it", async () => {
    const { row, panel } = make({ width: 280, height: 200 });
    stubBox(row, { top: 100, left: 10, width: 300, height: 30 });
    pinRowPanel(panel, row);
    const placed = panel.style.top;

    panel.remove();
    stubBox(row, { top: 400, left: 10, width: 300, height: 30 });
    expect(() => window.dispatchEvent(new Event("resize"))).not.toThrow();
    await flushPlacement();
    expect(panel.style.top).toBe(placed);
  });

  it("accepts a missing row on unpin", () => {
    // Close paths read the row back off the card; a card whose row was rebuilt
    // away answers null, and unpinning must stay a no-op instead of throwing.
    expect(() => unpinRowPanel(null)).not.toThrow();
  });

  it("adds the pinned marker on pin and takes it off on unpin", () => {
    const { row, panel } = make({ width: 280, height: 200 });
    stubBox(row, { top: 100, left: 10, width: 300, height: 30 });
    expect(panel.classList.contains("foliplus-is-pinned")).toBe(false);

    pinRowPanel(panel, row);
    expect(panel.classList.contains("foliplus-is-pinned")).toBe(true);

    unpinRowPanel(row);
    expect(panel.classList.contains("foliplus-is-pinned")).toBe(false);
  });

  it("leaves a createRowPanel card unpinned (plain absolute row card)", () => {
    // #724's filter panel builds a row panel without knowing about pinning.
    // The shared shell must keep working for it: no marker, no inline
    // placement, so it renders as the plain row-anchored absolute card.
    const { panel } = createRowPanel({
      cssClass: "foliplus-filter-panel",
      title: "Filter",
      iconSvg: "<svg></svg>",
      closeTitle: "Close",
      iconClass: "foliplus-header-icon",
    });

    expect(panel.classList.contains("foliplus-row-panel")).toBe(true);
    expect(panel.classList.contains("foliplus-is-pinned")).toBe(false);
    expect(panel.style.position).toBe("");
    expect(panel.style.top).toBe("");
    expect(panel.style.left).toBe("");
  });

  it("leaves a zero-height row's card unplaced on the vertical axis", () => {
    // A row inside a collapsed group still reports its width but no height.
    // There is no strip to fit, so the card keeps the horizontal placement it
    // already got and writes no top / cap.
    const { row, panel } = make({ width: 280, height: 200 });
    stubBox(row, { top: 100, left: 10, width: 300, height: 0 });

    pinRowPanel(panel, row);

    expect(panel.style.left).toBe("30px");
    expect(panel.style.top).toBe("");
    expect(panel.style.getPropertyValue("--foliplus-row-panel-max-height")).toBe("");
  });

  it("falls back to the map's own box when the map is fully off screen", () => {
    // A page scrolled past the map leaves an empty intersection with the
    // viewport. Snapping to the viewport then would park the card in the page
    // corner; keeping the map coordinates leaves it where the row is.
    const map = document.createElement("div");
    map.className = "leaflet-container";
    const row = document.createElement("div");
    const panel = document.createElement("div");
    map.append(row);
    row.append(panel);
    document.body.append(map);
    stubBox(map, { top: 800, left: 100, width: 400, height: 400 });
    stubBox(row, { top: 900, left: 200, width: 200, height: 30 });
    stubBox(panel, { top: 0, left: 0, width: 280, height: 200 });

    pinRowPanel(panel, row);

    expect(panel.style.left).toBe("120px");
    expect(panel.style.top).toBe("932px");
  });

  it("keeps the card's own width when the map leaves no usable strip", () => {
    // A 10px map cannot hold the card minus both edge insets. Shrinking it to
    // the negative remainder would set `max-width: 0`; keep the card's width
    // and let the horizontal clamp land it on the map's inset instead.
    const map = document.createElement("div");
    map.className = "leaflet-container";
    const row = document.createElement("div");
    const panel = document.createElement("div");
    map.append(row);
    row.append(panel);
    document.body.append(map);
    stubBox(map, { top: 100, left: 100, width: 10, height: 400 });
    stubBox(row, { top: 200, left: 100, width: 10, height: 30 });
    stubBox(panel, { top: 0, left: 0, width: 280, height: 200 });

    pinRowPanel(panel, row);

    expect(panel.style.maxWidth).toBe("");
    expect(panel.style.left).toBe("108px");
    expect(panel.style.top).toBe("232px");
  });

  it("ignores an unpin for a row it never pinned", () => {
    const { row, panel } = make({ width: 280, height: 200 });
    stubBox(row, { top: 100, left: 10, width: 300, height: 30 });
    pinRowPanel(panel, row);

    expect(() => unpinRowPanel(document.createElement("div"))).not.toThrow();

    // The real card is untouched: a close path that read back the wrong row
    // must not tear down the placement of the one that is open.
    expect(panel.classList.contains("foliplus-is-pinned")).toBe(true);
    expect(panel.style.top).toBe("132px");
  });

  it("does not touch the page listeners when nothing is pinned", async () => {
    // Drain any bookkeeping a previous test left behind, so the early return
    // in the teardown path is what runs below.
    window.dispatchEvent(new Event("resize"));
    await flushPlacement();

    const remove = vi.spyOn(window, "removeEventListener");
    try {
      unpinRowPanel(document.createElement("div"));
      expect(remove).not.toHaveBeenCalled();
    } finally {
      remove.mockRestore();
    }
  });

  it("keeps the card inside a narrow viewport (map edge to edge)", () => {
    // A phone-width viewport with the map flush to both edges: the card is
    // wider than the strip, so it shrinks to the usable width and stays
    // inside the bounds on every axis (no overflow past the right edge).
    setViewport(320, 568);
    const map = document.createElement("div");
    map.className = "leaflet-container";
    const row = document.createElement("div");
    const panel = document.createElement("div");
    map.append(row);
    row.append(panel);
    document.body.append(map);
    stubBox(map, { top: 0, left: 0, width: 320, height: 568 });
    stubBox(row, { top: 200, left: 0, width: 320, height: 30 });
    stubBox(panel, { top: 0, left: 0, width: 280, height: 400 });

    pinRowPanel(panel, row);

    // Usable width = 320 - 2*8 = 304; the 280 card fits, so no maxWidth.
    expect(panel.style.maxWidth).toBe("");
    expect(panel.style.left).toBe("32px");
    expect(panel.style.top).toBe("232px");
  });

  it("does not overflow when the row sits at the map's bottom edge", () => {
    // The row's bottom is at the map's bottom edge: the below strip is just
    // the gap, so the card flips above and must land inside the map's box.
    const map = document.createElement("div");
    map.className = "leaflet-container";
    const row = document.createElement("div");
    const panel = document.createElement("div");
    map.append(row);
    row.append(panel);
    document.body.append(map);
    stubBox(map, { top: 100, left: 100, width: 400, height: 400 });
    stubBox(row, { top: 468, left: 120, width: 200, height: 30 });
    stubBox(panel, { top: 0, left: 0, width: 280, height: 200 });

    pinRowPanel(panel, row);

    expect(panel.classList.contains("foliplus-row-panel-up")).toBe(true);
    expect(panel.style.top).toBe("266px");
    expect(panel.style.getPropertyValue("--foliplus-row-panel-max-height")).toBe(
      "200px",
    );
  });

  it("keeps a wide card inside the bounds on a short map", () => {
    // The map is narrower than the card but tall enough: the card shrinks to
    // the usable width and the placement keeps it inside the map's box.
    const map = document.createElement("div");
    map.className = "leaflet-container";
    const row = document.createElement("div");
    const panel = document.createElement("div");
    map.append(row);
    row.append(panel);
    document.body.append(map);
    stubBox(map, { top: 100, left: 100, width: 240, height: 300 });
    stubBox(row, { top: 150, left: 110, width: 220, height: 30 });
    stubBox(panel, { top: 0, left: 0, width: 400, height: 300 });

    pinRowPanel(panel, row);

    // Usable width = 240 - 2*8 = 224, so the 400px card shrinks to 224.
    expect(panel.style.maxWidth).toBe("224px");
    expect(panel.style.left).toBe("108px");
    expect(panel.style.top).toBe("182px");
  });

  it("keeps the card on screen when the map is degenerate (offscreen)", () => {
    // The map is fully off the viewport bottom, so visibleRowPanelBounds
    // returns the map's own box (not the viewport). The card must stay within
    // that box rather than snapping to the page corner, and the cap must not
    // exceed the box height (the strip clamp from #846).
    const map = document.createElement("div");
    map.className = "leaflet-container";
    const row = document.createElement("div");
    const panel = document.createElement("div");
    map.append(row);
    row.append(panel);
    document.body.append(map);
    stubBox(map, { top: 800, left: 100, width: 400, height: 100 });
    stubBox(row, { top: 860, left: 200, width: 200, height: 30 });
    stubBox(panel, { top: 0, left: 0, width: 280, height: 400 });

    pinRowPanel(panel, row);

    // bounds = map box (top 800, bottom 900, height 100). The 400px card caps
    // to the usable box (100 - 16 = 84) and the top clamps to the map's edge.
    expect(panel.style.getPropertyValue("--foliplus-row-panel-max-height")).toBe(
      "84px",
    );
    expect(parseFloat(panel.style.top)).toBeGreaterThanOrEqual(808);
    expect(parseFloat(panel.style.top)).toBeLessThanOrEqual(900);
  });

  it("keeps its own floor and edge policy while applying the kernel box", () => {
    // The row panel passes its policy as options: edgeGap x = ROW_PANEL_EDGE,
    // minTop = ROW_PANEL_TOP_INSET, and a comfort floor (ROW_PANEL_MIN_HEIGHT).
    // It does not pass minRows/rowHeight (no kernel row-floor) and does not
    // write max-width; the adapter applies the resulting left/top.
    //
    // Fixture: map box 100..500 x 100..500 (bounds 400 tall), row at top 300
    // bottom 330, natural card 280x400. The kernel picks above (the larger
    // strip, 198 vs 168) and caps the height to 198. The adapter's own floor
    // (ROW_PANEL_MIN_HEIGHT=120) is smaller than that cap, so it does not
    // override the strip cap — the cap stays the kernel's.
    const map = document.createElement("div");
    map.className = "leaflet-container";
    const row = document.createElement("div");
    const panel = document.createElement("div");
    map.append(row);
    row.append(panel);
    document.body.append(map);
    stubBox(map, { top: 100, left: 100, width: 400, height: 400 });
    stubBox(row, { top: 300, left: 120, width: 200, height: 30 });
    stubBox(panel, { top: 0, left: 0, width: 280, height: 400 });

    const bounds = { top: 100, right: 500, bottom: 500, left: 100 };
    const anchor = { top: 300, right: 320, bottom: 330, left: 120 };
    const kernel = computePlacement(anchor, { width: 280, height: 400 }, bounds, {
      gap: 2,
    });
    expect(kernel.side).toBe("above");
    expect(kernel.maxHeight).toBe(198);
    expect(kernel.maxWidth).toBe(280);
    // The kernel has no edge inset: top and left are the raw computed values.
    expect(kernel.top).toBe(100);
    expect(kernel.left).toBe(100);

    pinRowPanel(panel, row);

    // The kernel call above has no edge inset; the surface's edgeGap (x) and
    // minTop move the card to bounds edge + 8 on both axes. The adapter writes
    // left/top; max-width stays unwritten (the 280 card fits the usable 384
    // strip).
    expect(panel.classList.contains("foliplus-row-panel-up")).toBe(
      kernel.side === "above",
    );
    expect(panel.style.getPropertyValue("--foliplus-row-panel-max-height")).toBe(
      `${kernel.maxHeight}px`,
    );
    expect(panel.style.maxWidth).toBe("");
    expect(panel.style.left).toBe(`${bounds.left + ROW_PANEL_EDGE}px`);
    expect(panel.style.top).toBe(`${bounds.top + ROW_PANEL_TOP_INSET}px`);
  });

  it("applies its own comfort floor after the kernel on a short strip", () => {
    // The kernel caps to the chosen strip (88px below a low row). That cap is
    // BELOW the adapter's ROW_PANEL_MIN_HEIGHT (120), so the adapter's own
    // comfort floor kicks in after the kernel and raises the cap to 120 — the
    // kernel's maxHeight is not the final word on a short strip.
    const map = document.createElement("div");
    map.className = "leaflet-container";
    const row = document.createElement("div");
    const panel = document.createElement("div");
    map.append(row);
    row.append(panel);
    document.body.append(map);
    stubBox(map, { top: 100, left: 100, width: 400, height: 200 });
    stubBox(row, { top: 180, left: 120, width: 200, height: 30 });
    stubBox(panel, { top: 0, left: 0, width: 280, height: 400 });

    const bounds = { top: 100, right: 500, bottom: 300, left: 100 };
    const anchor = { top: 180, right: 320, bottom: 210, left: 120 };
    const kernel = computePlacement(anchor, { width: 280, height: 400 }, bounds, {
      gap: 2,
    });
    expect(kernel.side).toBe("below");
    expect(kernel.maxHeight).toBe(88);

    pinRowPanel(panel, row);

    // The kernel would cap to 88; the adapter's floor (120, below the usable
    // 184) wins, so the written cap is 120 — floor applied AFTER the kernel.
    expect(panel.classList.contains("foliplus-row-panel-up")).toBe(false);
    expect(panel.style.getPropertyValue("--foliplus-row-panel-max-height")).toBe(
      `${ROW_PANEL_MIN_HEIGHT}px`,
    );
    expect(panel.style.left).toBe(`${bounds.left + ROW_PANEL_EDGE}px`);
    expect(panel.style.top).toBe("180px");
  });
});
