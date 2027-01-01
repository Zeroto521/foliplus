// test/js/core/leaflet/tileSnap.test.ts — device-grid tile snap unit tests.
//
// jsdom has no layout, so each tile gets a small layout model: its stubbed
// getBoundingClientRect derives the screen box from the native layout position
// and inline margin/width (scaled by the ancestor scale and the tile's own
// transform). That makes a second snap see the first pass's result exactly as
// a browser would, so idempotency and the return to an integer scale are real.
import {
  NATIVE,
  applied,
  isSnapped,
  makeMap,
  makeTile,
  parseInset,
  px,
  resetSnapTest,
  screenRect,
  setRatio,
  stubSnapFrame,
  unsnap,
} from "./tileSnap.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureTileSnap } from "#core/leaflet/index.js";

beforeEach(stubSnapFrame);
afterEach(resetSnapTest);

describe("ensureTileSnap", () => {
  it("snaps both edges to the device grid at a fractional ratio", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)]);

    ensureTileSnap(map);
    settle();

    // left 22.66 -> 23, top 45.54 -> 46, right 585.86 -> 586, bottom 608.74 -> 609
    const rect = screenRect(elements[0]);
    expect(rect.left).toBeCloseTo(23 / 2.2, 3);
    expect(rect.top).toBeCloseTo(46 / 2.2, 3);
    expect(rect.right).toBeCloseTo(586 / 2.2, 3);
    expect(rect.bottom).toBeCloseTo(609 / 2.2, 3);
    // The box is grown past every edge and clipped back to the snapped box.
    expect(applied(elements[0]).clipPath).not.toBe("");
  });

  it("pulls the clip edge just inside the snapped box so outward rounding lands on it", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)]);

    ensureTileSnap(map);
    settle();

    // The effective scale is 2.2, so each edge is covered by ceil(2.2) / 2.2
    // CSS px. The clip edge sits one base epsilon plus one layout unit of the
    // tile's device scale inside the grown box, so the compositor's outward
    // rounding (floor on the leading edge, ceil on the trailing one) lands on
    // the snapped device-pixel box instead of one pixel past it.
    const cover = Math.ceil(2.2) / 2.2;
    const epsilon = 0.1 + 2.2 / 64;
    const inset = parseInset(elements[0].style.clipPath);
    expect(inset.left).toBeCloseTo(cover + epsilon / 2.2, 3);
    expect(inset.top).toBeCloseTo(cover + epsilon / 2.2, 3);
  });

  it("leaves neighbouring tiles exactly adjacent, with no overlap", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([
      makeTile(10.3, 20.7),
      makeTile(10.3 + 256, 20.7),
    ]);

    ensureTileSnap(map);
    settle();

    const a = screenRect(elements[0]);
    const b = screenRect(elements[1]);
    expect(b.left - a.right).toBeCloseTo(0, 3);
    expect(b.top).toBeCloseTo(a.top, 3);
    // Both edges of each tile are device pixels.
    for (const tile of elements) {
      const r = screenRect(tile);
      for (const v of [r.left, r.top, r.right, r.bottom]) {
        expect(Math.abs(v * 2.2 - Math.round(v * 2.2))).toBeLessThan(1e-3);
      }
    }
  });

  it("leaves vertically neighbouring tiles exactly adjacent too", () => {
    setRatio(2.2);
    const below = makeMap([makeTile(10.3, 20.7), makeTile(10.3, 20.7 + 256)]);
    ensureTileSnap(below.map);
    below.settle();
    const b = screenRect(below.elements[1]);
    const a = screenRect(below.elements[0]);
    expect(b.top - a.bottom).toBeCloseTo(0, 3);

    // DOM order is not spatial order: the later tile may be above the earlier.
    const above = makeMap([makeTile(10.3, 20.7 + 256), makeTile(10.3, 20.7)]);
    ensureTileSnap(above.map);
    above.settle();
    const a2 = screenRect(above.elements[0]);
    const b2 = screenRect(above.elements[1]);
    expect(b2.bottom - a2.top).toBeCloseTo(0, 3);
  });

  it("leaves an integer effective scale untouched", () => {
    setRatio(2);
    const { map, elements, settle } = makeMap([
      makeTile(10, 20),
      makeTile(10 + 256, 20),
    ]);

    ensureTileSnap(map);
    settle();

    for (const el of elements) {
      expect(el.style.marginLeft).toBe("");
      expect(el.style.width).toBe("256px");
      expect(el.style.clipPath).toBe("");
    }
  });

  it("is idempotent across repeated snaps", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([
      makeTile(10.3, 20.7),
      makeTile(10.3 + 256, 20.7),
    ]);
    ensureTileSnap(map);
    settle();
    const first = elements.map(applied);

    // Each pass resets to Leaflet's native geometry before measuring, so the
    // second pass sees the native box again and writes the same values (the
    // old accumulate behaviour would drift the margins/widths).
    settle("moveend");
    settle("zoomend");
    settle("resize");
    settle("viewreset");
    expect(elements.map(applied)).toEqual(first);
  });

  it("restores Leaflet's native geometry when the scale becomes integer", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10, 20)]);
    ensureTileSnap(map);
    settle();
    // Fractional scale: the right edge was off-grid and got snapped.
    expect(elements[0].style.width).not.toBe("256px");

    setRatio(1);
    settle();
    expect(applied(elements[0])).toEqual(NATIVE);
  });

  it("queues an initial snap for tiles that are already settled", () => {
    setRatio(2.2);
    const { map, elements } = makeMap([makeTile(10.3, 20.7)]);

    // No map event fired: the tiles are already loaded when the control mounts.
    ensureTileSnap(map);
    expect(isSnapped(elements[0])).toBe(true);
  });

  it("waits for the zoom animation instead of snapping mid-flight", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)]);
    // Leaflet's own animation flag is the gate; it is always cleared when the
    // animation ends or is stopped, so the gate cannot stay shut.
    map._animatingZoom = true;

    ensureTileSnap(map);
    settle("moveend");
    expect(applied(elements[0])).toEqual(NATIVE);

    map._animatingZoom = false;
    settle("moveend");
    expect(isSnapped(elements[0])).toBe(true);
  });

  it("re-checks the zoom flag when the queued frame fires", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)]);
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});

    ensureTileSnap(map);
    expect(frames).toHaveLength(1);
    // The zoom started after the frame was queued: the callback must not snap.
    map._animatingZoom = true;
    frames[0](0);
    expect(applied(elements[0])).toEqual(NATIVE);

    // Once the animation ends, a settled event queues a fresh frame.
    map._animatingZoom = false;
    settle("moveend");
    expect(frames).toHaveLength(2);
    frames[1](0);
    expect(isSnapped(elements[0])).toBe(true);
  });

  it("installs once per map", () => {
    setRatio(2.2);
    const { map, handlerCount } = makeMap([makeTile(10.3, 20.7)]);
    const events = [
      "moveend",
      "zoomend",
      "viewreset",
      "resize",
      "layeradd",
      "layerremove",
      "unload",
    ];

    ensureTileSnap(map);
    const counts = events.map(handlerCount);
    ensureTileSnap(map);

    expect(events.map(handlerCount)).toEqual(counts);
    expect(handlerCount("moveend")).toBe(1);
  });

  it("coalesces several settled events into one animation frame", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)]);
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});

    ensureTileSnap(map);
    // The install queued the initial snap; the events below share that frame.
    settle("moveend");
    settle("zoomend");
    settle("resize");
    expect(frames).toHaveLength(1);
    // Nothing has been written while the frame is still pending.
    expect(applied(elements[0])).toEqual(NATIVE);

    frames[0](0);
    expect(isSnapped(elements[0])).toBe(true);
    // The frame cleared the pending slot: the next event schedules again.
    settle("moveend");
    expect(frames).toHaveLength(2);
  });

  it("skips a tile with no layout box", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([
      makeTile(10.3, 20.7, { width: 0, height: 0 }),
    ]);
    ensureTileSnap(map);
    settle();

    expect(applied(elements[0])).toEqual({
      marginLeft: "",
      marginTop: "",
      width: "0px",
      height: "0px",
      clipPath: "",
    });
  });

  it("snaps when a watched tile layer loads tiles", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)]);
    ensureTileSnap(map);
    unsnap(elements[0]);
    const layer = new window.L.GridLayer();

    settle("layeradd", { layer });
    expect(layer.on).toHaveBeenCalledWith("load tileload", expect.any(Function));
    const onTiles = layer.on.mock.calls[0][1];
    onTiles();
    expect(isSnapped(elements[0])).toBe(true);

    // A layer can be re-added without a layerremove: still bound once.
    settle("layeradd", { layer });
    expect(layer.on).toHaveBeenCalledTimes(1);
  });

  it("watches a tile layer already on the map", () => {
    setRatio(2.2);
    const layer = new window.L.GridLayer();
    const { map } = makeMap([makeTile(10.3, 20.7)], { layers: [layer] });

    ensureTileSnap(map);

    expect(layer.on).toHaveBeenCalledWith("load tileload", expect.any(Function));
  });

  it("ignores a non-tile layer added to the map", () => {
    setRatio(2.2);
    const { map, settle } = makeMap([makeTile(10.3, 20.7)]);
    ensureTileSnap(map);

    settle("layeradd", { layer: {} });
    const layer = new window.L.GridLayer();
    settle("layeradd", { layer });

    expect(layer.on).toHaveBeenCalledWith("load tileload", expect.any(Function));
  });

  it("unbinds a removed layer's listeners and re-binds on re-add", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)]);
    ensureTileSnap(map);
    const layer = new window.L.GridLayer();

    settle("layeradd", { layer });
    const onTiles = layer.on.mock.calls[0][1];
    settle("layerremove", { layer });
    expect(layer.off).toHaveBeenCalledWith("load tileload", onTiles);
    expect(layer.on).toHaveBeenCalledTimes(1);

    // Re-adding binds a fresh listener (the previous one was unbound above).
    settle("layeradd", { layer });
    expect(layer.on).toHaveBeenCalledTimes(2);
    const onTilesAgain = layer.on.mock.calls[1][1];
    expect(onTilesAgain).not.toBe(onTiles);
    unsnap(elements[0]);
    onTilesAgain();
    expect(isSnapped(elements[0])).toBe(true);
  });

  it("keeps per-map layer listeners when a layer is shared across maps", () => {
    setRatio(2.2);
    const layer = new window.L.GridLayer();
    const a = makeMap([makeTile(10.3, 20.7)]);
    const b = makeMap([makeTile(10.3, 20.7)]);
    ensureTileSnap(a.map);
    ensureTileSnap(b.map);

    a.settle("layeradd", { layer });
    b.settle("layeradd", { layer });
    expect(layer.on).toHaveBeenCalledTimes(2);
    const onA = layer.on.mock.calls[0][1];
    const onB = layer.on.mock.calls[1][1];

    // Removing the layer from map A unbinds only map A's listener.
    a.settle("layerremove", { layer });
    expect(layer.off).toHaveBeenCalledWith("load tileload", onA);
    unsnap(a.elements[0]);
    unsnap(b.elements[0]);
    onB();
    expect(isSnapped(b.elements[0])).toBe(true);
    expect(isSnapped(a.elements[0])).toBe(false);
  });

  it("releases on unload and can be installed again", () => {
    setRatio(2.2);
    const { map, container, elements, settle } = makeMap([makeTile(10.3, 20.7)]);
    ensureTileSnap(map);
    expect(container.classList.contains("foliplus-tile-snap")).toBe(true);
    expect(isSnapped(elements[0])).toBe(true);

    // Queue a frame so the unload path has a pending snap to cancel.
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    const cancelled: number[] = [];
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      cancelled.push(id);
    });
    settle("moveend");
    expect(frames).toHaveLength(1);

    settle("unload");
    expect(cancelled).toEqual([1]);
    // Unload restores Leaflet's native geometry and drops the marker class.
    expect(applied(elements[0])).toEqual(NATIVE);
    expect(container.classList.contains("foliplus-tile-snap")).toBe(false);

    // A fresh install binds again and snaps again.
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    });
    ensureTileSnap(map);
    expect(container.classList.contains("foliplus-tile-snap")).toBe(true);
    expect(isSnapped(elements[0])).toBe(true);
  });

  it("unloads cleanly with no pending frame and unbinds map and layer handlers", () => {
    setRatio(2.2);
    const layer = new window.L.GridLayer();
    const { map, handlerCount, settle } = makeMap([makeTile(10.3, 20.7)]);
    ensureTileSnap(map);
    settle("layeradd", { layer });
    const onTiles = layer.on.mock.calls[0][1];
    expect(handlerCount("moveend")).toBe(1);

    settle("unload");
    for (const event of [
      "moveend",
      "zoomend",
      "viewreset",
      "resize",
      "layeradd",
      "layerremove",
      "unload",
    ]) {
      expect(handlerCount(event)).toBe(0);
    }
    expect(layer.off).toHaveBeenCalledWith("load tileload", onTiles);

    // The unloaded map is a fresh install target again.
    ensureTileSnap(map);
    expect(handlerCount("moveend")).toBe(1);
  });

  it("converts screen deltas to layout units under CSS zoom", () => {
    setRatio(2.2);
    // Ancestor scale 1.1: rect is screen px (zoom applied), margins/width are
    // layout px the browser multiplies by the zoom again.
    const { map, elements, settle } = makeMap([makeTile(10, 20, { ancestor: 1.1 })]);

    ensureTileSnap(map);
    settle();

    const rect = screenRect(elements[0]);
    expect(rect.left).toBeCloseTo(24 / 2.2, 3);
    expect(rect.top).toBeCloseTo(48 / 2.2, 3);
    expect(rect.right).toBeCloseTo(644 / 2.2, 3);
    expect(rect.width).toBeCloseTo((644 - 24) / 2.2, 3);
  });

  it("does not double the width when a tile level is scaled (fractional zoom)", () => {
    setRatio(2.2);
    // A fractional map zoom scales the whole tile-level container by ~0.7071.
    const ancestor = Math.SQRT1_2;
    const { map, elements, settle } = makeMap([
      makeTile(100, 50, { ancestor }),
      makeTile(100 + 256, 50, { ancestor }),
    ]);

    ensureTileSnap(map);
    settle();

    const a = screenRect(elements[0]);
    const b = screenRect(elements[1]);
    // Visual width stays the native tile size times the level scale, not
    // squared by the scale (the old code wrote screen px as layout px).
    const targetWidth = (554 - 156) / 2.2;
    expect(a.width).toBeCloseTo(targetWidth, 2);
    expect(a.height).toBeCloseTo((476 - 78) / 2.2, 2);
    expect(b.width).toBeCloseTo(targetWidth, 2);
    expect(b.left - a.right).toBeCloseTo(0, 3);
    expect(Math.abs(a.right * 2.2 - Math.round(a.right * 2.2))).toBeLessThan(0.05);
  });

  it("does not double the width above maxNativeZoom", () => {
    setRatio(2.2);
    // Map zoom 18 over maxNativeZoom 16: the level container is scaled 4x.
    const ancestor = 4;
    const { map, elements, settle } = makeMap([
      makeTile(100, 50, { ancestor }),
      makeTile(100 + 256, 50, { ancestor }),
    ]);

    ensureTileSnap(map);
    settle();

    const a = screenRect(elements[0]);
    const b = screenRect(elements[1]);
    expect(a.width).toBeCloseTo(256 * ancestor, 0);
    expect(a.width).toBeLessThan(256 * ancestor * 1.1);
    expect(b.left - a.right).toBeCloseTo(0, 2);
  });

  it("does nothing for a non-positive or non-finite ratio", () => {
    setRatio(0);
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)]);
    ensureTileSnap(map);
    settle();
    expect(elements[0].style.marginLeft).toBe("");

    setRatio(Number.POSITIVE_INFINITY);
    settle();
    expect(elements[0].style.marginLeft).toBe("");
  });

  it("does nothing when the map reports no container", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)], {
      containerNull: true,
    });
    ensureTileSnap(map);

    settle();
    expect(applied(elements[0])).toEqual(NATIVE);
  });

  it("skips a tile that has no layout box in either dimension", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([
      makeTile(10.3, 20.7, { width: 0 }),
      makeTile(10.3, 20.7, { height: 0 }),
    ]);

    ensureTileSnap(map);
    settle();

    for (const el of elements) {
      expect(el.style.marginLeft).toBe("");
    }
  });

  it("snaps tiles in different tile containers independently", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([
      makeTile(10.3, 20.7),
      makeTile(10.3 + 256, 20.7),
    ]);
    // A second tile container (another tile layer) shares the map container.
    const container = map.getContainer();
    if (!container) throw new Error("test container missing");
    const other = document.createElement("div");
    const second = document.createElement("div");
    second.className = "leaflet-tile";
    second.style.width = "256px";
    second.style.height = "256px";
    second.dataset.x = "10.3";
    second.dataset.y = "20.7";
    second.dataset.ancestor = "1";
    second.dataset.own = "1";
    Object.defineProperty(second, "getBoundingClientRect", {
      configurable: true,
      value: () => screenRect(second),
    });
    other.appendChild(second);
    container.appendChild(other);

    ensureTileSnap(map);
    settle();

    for (const el of [...elements, second]) {
      const r = screenRect(el);
      expect(Math.abs(r.left * 2.2 - Math.round(r.left * 2.2))).toBeLessThan(1e-3);
      expect(Math.abs(r.right * 2.2 - Math.round(r.right * 2.2))).toBeLessThan(1e-3);
    }
  });

  it("installs on an empty container and picks up a tile added later", () => {
    setRatio(2.2);
    const { map, container, settle, handlerCount } = makeMap([]);

    ensureTileSnap(map);
    expect(container.classList.contains("foliplus-tile-snap")).toBe(true);
    expect(handlerCount("moveend")).toBe(1);
    settle();

    // A tile that arrives after the initial (empty) snap is snapped on the next
    // settled event.
    const late = document.createElement("div");
    late.className = "leaflet-tile";
    late.style.width = "256px";
    late.style.height = "256px";
    late.style.transform = "translate3d(10.3px, 20.7px, 0)";
    late.dataset.x = "10.3";
    late.dataset.y = "20.7";
    late.dataset.ancestor = "1";
    late.dataset.own = "1";
    Object.defineProperty(late, "getBoundingClientRect", {
      configurable: true,
      value: () => screenRect(late),
    });
    container.appendChild(late);
    settle();

    const rect = screenRect(late);
    expect(rect.left).toBeCloseTo(Math.round(10.3 * 2.2) / 2.2, 3);
    expect(rect.right).toBeCloseTo(Math.round((10.3 + 256) * 2.2) / 2.2, 3);
  });

  it("skips a tile whose native size is unknown", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)]);
    const tile = elements[0];
    tile.style.width = "";
    tile.style.height = "";
    // The tile still has a layout box, but jsdom reports no offsetWidth: with
    // no remembered native size there is nothing to measure against, so the
    // snap skips it rather than writing a box from nothing.
    Object.defineProperty(tile, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        left: 10,
        top: 20,
        right: 266,
        bottom: 276,
        width: 256,
        height: 256,
        x: 10,
        y: 20,
        toJSON: () => "",
      }),
    });

    ensureTileSnap(map);
    settle();

    expect(applied(tile)).toEqual({
      marginLeft: "",
      marginTop: "",
      width: "",
      height: "",
      clipPath: "",
    });

    // Unload leaves the unknown size alone as well.
    settle("unload");
    expect(tile.style.width).toBe("");
    expect(tile.style.height).toBe("");
  });

  it("clears the snap width when the tile has no native inline width", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)]);
    const tile = elements[0];
    // A non-Leaflet custom tile has no inline width/height; jsdom reports
    // offsetWidth from the layout width the style carries (a real browser's
    // offsetWidth reflects a stale snap width the same way).
    tile.style.width = "";
    tile.style.height = "";
    Object.defineProperty(tile, "offsetWidth", {
      configurable: true,
      get: () => px(tile.style.width) || 256,
    });
    Object.defineProperty(tile, "offsetHeight", {
      configurable: true,
      get: () => px(tile.style.height) || 256,
    });

    ensureTileSnap(map);
    settle();
    const first = screenRect(tile);
    expect(first.left).toBeCloseTo(Math.round(10.3 * 2.2) / 2.2, 3);
    expect(tile.style.width).not.toBe("");

    // Leaflet moves the tile: pass 0 must clear the snap's width back to the
    // empty native value, or the next pass measures the snap output as native
    // and the tile keeps growing.
    tile.dataset.x = "40.3";
    tile.style.transform = "translate3d(40.3px, 20.7px, 0)";
    settle();
    const moved = screenRect(tile);
    expect(moved.left).toBeCloseTo(Math.round(40.3 * 2.2) / 2.2, 3);
    expect(moved.width).toBeCloseTo(256, 0);
    expect(moved.width).toBeLessThan(259);

    settle("unload");
    expect(tile.style.width).toBe("");
    expect(tile.style.height).toBe("");
  });

  it("ignores removal of a layer it never watched", () => {
    setRatio(2.2);
    const { map, settle } = makeMap([makeTile(10.3, 20.7)]);
    ensureTileSnap(map);

    settle("layerremove", { layer: {} });
    const stray = new window.L.GridLayer();
    settle("layerremove", { layer: stray });

    expect(stray.off).not.toHaveBeenCalled();
  });

  it("unloads cleanly when the map has no container", () => {
    setRatio(2.2);
    const { map, handlerCount, settle } = makeMap([makeTile(10.3, 20.7)], {
      containerNull: true,
    });
    ensureTileSnap(map);
    expect(handlerCount("moveend")).toBe(1);

    settle("unload");
    expect(handlerCount("moveend")).toBe(0);
  });

  it("leaves a tile added after the snap alone on unload", () => {
    setRatio(2.2);
    const { map, container, settle } = makeMap([makeTile(10.3, 20.7)]);
    ensureTileSnap(map);
    const late = document.createElement("div");
    late.className = "leaflet-tile";
    late.style.width = "256px";
    late.style.height = "256px";
    container.appendChild(late);

    settle("unload");

    expect(late.style.width).toBe("256px");
    expect(late.style.height).toBe("256px");
    expect(late.style.clipPath).toBe("");
  });

  it("installs nothing on a map without a layer set", () => {
    // The map stub only has a container: the capability check returns early
    // instead of binding listeners to an object that cannot hold layers.
    const container = document.createElement("div");
    const on = vi.fn();
    ensureTileSnap({ getContainer: () => container, on });
    expect(on).not.toHaveBeenCalled();
    expect(container.childElementCount).toBe(0);
    expect(container.classList.contains("foliplus-tile-snap")).toBe(false);
  });

  it("installs nothing when the map cannot bind or unbind events", () => {
    // The snap binds map listeners (moveend, layeradd, unload, ...), so a map
    // stub missing `on` or `off` is not a snap host: nothing may be installed.
    const container = document.createElement("div");
    const eachLayer = vi.fn();
    const on = vi.fn();
    const off = vi.fn();
    const missingOn = {
      getContainer: () => container,
      eachLayer,
      off,
    } as unknown as L.Map;
    const missingOff = {
      getContainer: () => container,
      eachLayer,
      on,
    } as unknown as L.Map;
    const missingContainer = { eachLayer, on, off } as unknown as L.Map;
    ensureTileSnap(missingOn);
    ensureTileSnap(missingOff);
    ensureTileSnap(missingContainer);

    expect(eachLayer).not.toHaveBeenCalled();
    expect(on).not.toHaveBeenCalled();
    expect(off).not.toHaveBeenCalled();
    expect(container.classList.contains("foliplus-tile-snap")).toBe(false);
    expect(container.childElementCount).toBe(0);
  });

  it("installs on a map stub with container, layer set and event binding", () => {
    const container = document.createElement("div");
    const eachLayer = vi.fn();
    const on = vi.fn();
    const off = vi.fn();
    ensureTileSnap({
      getContainer: () => container,
      eachLayer,
      on,
      off,
    } as unknown as L.Map);

    expect(container.classList.contains("foliplus-tile-snap")).toBe(true);
    expect(on).toHaveBeenCalledWith("moveend", expect.any(Function));
    expect(on).toHaveBeenCalledWith("unload", expect.any(Function));
    expect(eachLayer).toHaveBeenCalledTimes(1);
    expect(off).not.toHaveBeenCalled();
  });

  it("ignores a custom tile layer outside the Leaflet GridLayer family", () => {
    setRatio(2.2);
    const { map, settle } = makeMap([makeTile(10.3, 20.7)]);
    ensureTileSnap(map);
    // A duck-typed non-GridLayer object is ignored even though it has tile-like
    // methods; every Leaflet layer has on/off, so duck-typing would over-match.
    const custom = {
      on: vi.fn(),
      off: vi.fn(),
      createTile: () => document.createElement("img"),
      getTileSize: () => ({ x: 256, y: 256 }),
    };
    settle("layeradd", { layer: custom });
    expect(custom.on).not.toHaveBeenCalled();

    // A GridLayer subclass (including Leaflet's TileLayer in a real browser)
    // is still watched.
    const CustomGridLayer = class extends window.L.GridLayer {};
    const subclass = new CustomGridLayer();
    settle("layeradd", { layer: subclass });
    expect(subclass.on).toHaveBeenCalledWith("load tileload", expect.any(Function));
  });
});
