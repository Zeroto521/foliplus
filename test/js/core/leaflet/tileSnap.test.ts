// test/js/core/leaflet/tileSnap.test.ts — device-grid tile snap unit tests.
//
// jsdom has no layout, so each tile's box is stubbed: the snap is a pure
// function of the measured rects plus the previously applied inline values.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureTileSnap } from "#core/leaflet/index.js";

type Tile = { rect: { left: number; top: number; width: number; height: number } };

const makeTile = (left: number, top: number, width = 256, height = 256): Tile => ({
  rect: { left, top, width, height },
});

const originalRatio = window.devicePixelRatio;

const setRatio = (value: number): void => {
  Object.defineProperty(window, "devicePixelRatio", {
    configurable: true,
    value,
  });
};

const makeMap = (
  tiles: Tile[],
  options: {
    width?: number;
    offsetWidth?: number;
    nest?: boolean;
    layers?: L.Layer[];
    containerNull?: boolean;
  } = {},
) => {
  const elements = tiles.map(tile => {
    const el = document.createElement("div");
    Object.defineProperty(el, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        left: tile.rect.left,
        top: tile.rect.top,
        right: tile.rect.left + tile.rect.width,
        bottom: tile.rect.top + tile.rect.height,
        width: tile.rect.width,
        height: tile.rect.height,
        x: tile.rect.left,
        y: tile.rect.top,
        toJSON: () => "",
      }),
    });
    return el;
  });
  const container = document.createElement("div");
  // jsdom has no layout: the container's screen and layout widths are the
  // only numbers the snap's zoom conversion reads.
  const width = options.width ?? 0;
  Object.defineProperty(container, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      left: 0,
      top: 0,
      right: width,
      bottom: 0,
      width,
      height: 0,
      x: 0,
      y: 0,
      toJSON: () => "",
    }),
  });
  Object.defineProperty(container, "offsetWidth", {
    configurable: true,
    value: options.offsetWidth ?? 0,
  });
  for (const el of elements) {
    el.className = "leaflet-tile";
    if (options.nest) {
      // A real map can hold several tile containers (one per tile layer): the
      // tiles then share the map container but not their immediate parent.
      const wrapper = document.createElement("div");
      wrapper.appendChild(el);
      container.appendChild(wrapper);
    } else {
      container.appendChild(el);
    }
  }
  document.body.appendChild(container);
  const handlers = new Map<string, Array<(payload?: unknown) => void>>();
  const map = {
    getContainer: () => (options.containerNull ? null : container),
    eachLayer: (fn: (layer: L.Layer) => void) => {
      for (const layer of options.layers ?? []) fn(layer);
    },
    on: (event: string, fn: (payload?: unknown) => void) => {
      handlers.set(event, [...(handlers.get(event) ?? []), fn]);
    },
    off: (event: string, fn: (payload?: unknown) => void) => {
      handlers.set(
        event,
        (handlers.get(event) ?? []).filter(registered => registered !== fn),
      );
    },
  } as unknown as L.Map;
  /** Fire a map event; the rAF stub runs a scheduled snap synchronously. */
  const settle = (event = "moveend", payload?: unknown) => {
    for (const fn of [...(handlers.get(event) ?? [])]) fn(payload);
  };
  const handlerCount = (event: string) => (handlers.get(event) ?? []).length;
  return { map, elements, settle, handlerCount };
};

const applied = (el: HTMLElement) => ({
  marginLeft: el.style.marginLeft,
  marginTop: el.style.marginTop,
  width: el.style.width,
  height: el.style.height,
});

const EMPTY = { marginLeft: "", marginTop: "", width: "", height: "" };

beforeEach(() => {
  // The snap is rAF-coalesced; run it synchronously so a test is one event.
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setRatio(originalRatio);
});

describe("ensureTileSnap", () => {
  it("snaps both edges to the device grid at a fractional ratio", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)]);

    ensureTileSnap(map);
    settle();

    // left 22.66 -> 23, top 45.54 -> 46, right 585.86 -> 586, bottom 608.74 -> 609
    // (jsdom normalizes the written px strings, so compare numerically)
    const style = applied(elements[0]);
    expect(parseFloat(style.marginLeft)).toBeCloseTo(23 / 2.2 - 10.3, 3);
    expect(parseFloat(style.marginTop)).toBeCloseTo(46 / 2.2 - 20.7, 3);
    expect(parseFloat(style.width)).toBeCloseTo((586 - 23) / 2.2, 3);
    expect(parseFloat(style.height)).toBeCloseTo((609 - 46) / 2.2, 3);
  });

  it("grows the later tile one source pixel over the shared edge", () => {
    setRatio(2.2);
    // A shared edge is one real coordinate, so nearest rounding gives both
    // tiles the same integer; the later tile then extends over the earlier one
    // so its opaque interior owns the boundary pixel.
    const { map, elements, settle } = makeMap([
      makeTile(10.3, 20.7),
      makeTile(10.3 + 256, 20.7),
    ]);

    ensureTileSnap(map);
    settle();

    const bases = [10.3, 10.3 + 256];
    const boxes = elements.map((el, index) => ({
      left: bases[index] + parseFloat(el.style.marginLeft),
      right:
        bases[index] + parseFloat(el.style.marginLeft) + parseFloat(el.style.width),
    }));
    // Screen px: one source pixel = ceil(2.2) = 3 device pixels at ratio 2.2.
    expect(boxes[1].left - boxes[0].right).toBeCloseTo(-3 / 2.2, 3);
    expect(boxes[1].left).toBeLessThan(boxes[0].right);
  });

  it("grows the later tile over a vertical shared edge too", () => {
    setRatio(2.2);
    // Later tile below the earlier one: it extends upward.
    const below = makeMap([makeTile(10.3, 20.7), makeTile(10.3, 20.7 + 256)]);
    ensureTileSnap(below.map);
    below.settle();
    const belowTops = [20.7, 20.7 + 256];
    const belowBoxes = below.elements.map((el, index) => ({
      top: belowTops[index] + parseFloat(el.style.marginTop),
      bottom:
        belowTops[index] + parseFloat(el.style.marginTop) + parseFloat(el.style.height),
    }));
    expect(belowBoxes[1].top - belowBoxes[0].bottom).toBeCloseTo(-3 / 2.2, 3);

    // Later tile above the earlier one: it extends downward.
    const above = makeMap([makeTile(10.3, 20.7 + 256), makeTile(10.3, 20.7)]);
    ensureTileSnap(above.map);
    above.settle();
    const aboveTops = [20.7 + 256, 20.7];
    const aboveBoxes = above.elements.map((el, index) => ({
      top: aboveTops[index] + parseFloat(el.style.marginTop),
      bottom:
        aboveTops[index] + parseFloat(el.style.marginTop) + parseFloat(el.style.height),
    }));
    expect(aboveBoxes[1].bottom - aboveBoxes[0].top).toBeCloseTo(3 / 2.2, 3);
  });

  it("leaves an integer effective scale untouched", () => {
    setRatio(2);
    const { map, elements, settle } = makeMap([
      makeTile(10, 20),
      makeTile(10 + 256, 20),
    ]);

    ensureTileSnap(map);
    settle();

    // Integer device grid: no edge is half covered, so no overlap is added.
    for (const el of elements) {
      expect(el.style.marginLeft).toBe("0px");
      expect(el.style.width).toBe("256px");
    }
  });

  it("covers toward the earlier tile regardless of spatial order", () => {
    setRatio(2.2);
    // DOM order is paint order, not spatial order: the later tile here is the
    // LEFT one, so it must extend right over the boundary.
    const { map, elements, settle } = makeMap([
      makeTile(10.3 + 256, 20.7),
      makeTile(10.3, 20.7),
    ]);

    ensureTileSnap(map);
    settle();

    const bases = [10.3 + 256, 10.3];
    const boxes = elements.map((el, index) => ({
      left: bases[index] + parseFloat(el.style.marginLeft),
      right:
        bases[index] + parseFloat(el.style.marginLeft) + parseFloat(el.style.width),
    }));
    expect(boxes[1].right - boxes[0].left).toBeCloseTo(3 / 2.2, 3);
  });

  it("waits for the zoom animation instead of snapping mid-flight", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)]);

    ensureTileSnap(map);
    // Leaflet's own animation flag is the gate; it is always cleared when the
    // animation ends or is stopped, so the gate cannot stay shut.
    (map as unknown as { _animatingZoom: boolean })._animatingZoom = true;
    settle("moveend");
    expect(applied(elements[0])).toEqual(EMPTY);

    (map as unknown as { _animatingZoom: boolean })._animatingZoom = false;
    settle("moveend");
    expect(applied(elements[0]).marginLeft).not.toBe("");
  });

  it("installs once per map", () => {
    setRatio(2.2);
    const { map, handlerCount } = makeMap([makeTile(10.3, 20.7)]);

    ensureTileSnap(map);
    const counts = [
      "moveend",
      "zoomend",
      "viewreset",
      "resize",
      "layeradd",
      "unload",
    ].map(handlerCount);
    ensureTileSnap(map);

    expect(
      ["moveend", "zoomend", "viewreset", "resize", "layeradd", "unload"].map(
        handlerCount,
      ),
    ).toEqual(counts);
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

    settle("moveend");
    settle("zoomend");
    settle("resize");
    expect(frames).toHaveLength(1);
    // Nothing has been written while the frame is still pending.
    expect(applied(elements[0])).toEqual(EMPTY);

    frames[0](0);
    expect(applied(elements[0]).marginLeft).not.toBe("");
    // The frame cleared the pending slot: the next event schedules again.
    settle("moveend");
    expect(frames).toHaveLength(2);
  });

  it("skips a tile with no layout box", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7, 0, 0)]);

    ensureTileSnap(map);
    settle();

    expect(applied(elements[0])).toEqual(EMPTY);
  });

  it("snaps when a watched tile layer loads tiles", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)]);
    ensureTileSnap(map);
    const layer = new (
      window.L as unknown as { GridLayer: new () => L.GridLayer }
    ).GridLayer();

    settle("layeradd", { layer });
    expect(layer.on).toHaveBeenCalledWith("load tileload", expect.any(Function));
    const onTiles = (layer.on as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1];
    onTiles();
    expect(elements[0].style.marginLeft).not.toBe("");

    // A layer can be re-added: the watch is bound once per layer.
    settle("layeradd", { layer });
    expect(layer.on).toHaveBeenCalledTimes(1);
  });

  it("watches a tile layer already on the map", () => {
    setRatio(2.2);
    const layer = new (
      window.L as unknown as { GridLayer: new () => L.GridLayer }
    ).GridLayer();
    const { map } = makeMap([makeTile(10.3, 20.7)], { layers: [layer] });

    ensureTileSnap(map);

    expect(layer.on).toHaveBeenCalledWith("load tileload", expect.any(Function));
  });

  it("ignores a non-tile layer added to the map", () => {
    setRatio(2.2);
    const { map, settle } = makeMap([makeTile(10.3, 20.7)]);
    ensureTileSnap(map);

    settle("layeradd", { layer: {} });
    const layer = new (
      window.L as unknown as { GridLayer: new () => L.GridLayer }
    ).GridLayer();
    settle("layeradd", { layer });

    expect(layer.on).toHaveBeenCalledWith("load tileload", expect.any(Function));
  });

  it("releases on unload and can be installed again", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)]);
    ensureTileSnap(map);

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
    // The queued frame never lands.
    expect(elements[0].style.marginLeft).toBe("");

    // A fresh install binds again.
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    });
    ensureTileSnap(map);
    settle("moveend");
    expect(elements[0].style.marginLeft).not.toBe("");
  });

  it("unloads cleanly with no pending frame and unbinds the map handlers", () => {
    setRatio(2.2);
    const { map, handlerCount, settle } = makeMap([makeTile(10.3, 20.7)]);
    ensureTileSnap(map);
    expect(handlerCount("moveend")).toBe(1);

    settle("unload");
    expect(handlerCount("moveend")).toBe(0);
    expect(handlerCount("zoomend")).toBe(0);
    expect(handlerCount("viewreset")).toBe(0);
    expect(handlerCount("resize")).toBe(0);
    expect(handlerCount("layeradd")).toBe(0);

    // The unloaded map is a fresh install target again.
    ensureTileSnap(map);
    expect(handlerCount("moveend")).toBe(1);
  });

  it("converts the measured delta from screen to layout units", () => {
    setRatio(2.2);
    // Container: 110 screen px over 100 layout px = CSS zoom 1.1. The margin
    // must be the screen delta divided by that zoom, or the browser scales it
    // a second time.
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)], {
      width: 110,
      offsetWidth: 100,
    });

    ensureTileSnap(map);
    settle();

    expect(parseFloat(elements[0].style.marginLeft)).toBeCloseTo(
      (23 / 2.2 - 10.3) / 1.1,
      3,
    );
    expect(parseFloat(elements[0].style.marginTop)).toBeCloseTo(
      (46 / 2.2 - 20.7) / 1.1,
      3,
    );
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
    expect(applied(elements[0])).toEqual(EMPTY);
  });

  it("skips a tile that has no layout box in either dimension", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([
      makeTile(10.3, 20.7, 0, 256),
      makeTile(10.3, 20.7, 256, 0),
    ]);

    ensureTileSnap(map);
    settle();

    for (const el of elements) {
      expect(el.style.marginLeft).toBe("");
    }
  });

  it("does not pair tiles that live in different tile containers", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap(
      [makeTile(10.3, 20.7), makeTile(10.3 + 256, 20.7)],
      { nest: true },
    );

    ensureTileSnap(map);
    settle();

    const bases = [10.3, 10.3 + 256];
    const boxes = elements.map((el, index) => ({
      left: bases[index] + parseFloat(el.style.marginLeft),
      right:
        bases[index] + parseFloat(el.style.marginLeft) + parseFloat(el.style.width),
    }));
    // Different containers: no overlap is added, they only meet at the edge.
    expect(boxes[1].left - boxes[0].right).toBeCloseTo(0, 3);
  });

  it("does not extend tiles that overlap only on one axis", () => {
    setRatio(2.2);
    // Same row but far apart: the vertical spans overlap, neither horizontal
    // edge is shared, so no extension is added.
    const row = makeMap([makeTile(10.3, 20.7), makeTile(10.3 + 512, 20.7)]);
    ensureTileSnap(row.map);
    row.settle();
    for (const el of row.elements) {
      expect(parseFloat(el.style.marginLeft) || 0).toBeLessThan(1);
    }
    // Same column but far apart: the horizontal spans overlap, neither
    // vertical edge is shared.
    const column = makeMap([makeTile(10.3, 20.7), makeTile(10.3, 20.7 + 512)]);
    ensureTileSnap(column.map);
    column.settle();
    for (const el of column.elements) {
      expect(parseFloat(el.style.marginTop) || 0).toBeLessThan(1);
    }
  });

  it("falls back to scale 1 when the container has no measurable width", () => {
    setRatio(2.2);
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)], {
      width: 0,
      offsetWidth: 100,
    });

    ensureTileSnap(map);
    settle();

    expect(parseFloat(elements[0].style.marginLeft)).toBeCloseTo(23 / 2.2 - 10.3, 3);
  });

  it("does nothing when the container holds no tiles", () => {
    setRatio(2.2);
    const { map, settle } = makeMap([]);

    ensureTileSnap(map);
    settle();
    expect(document.body.innerHTML).not.toContain("leaflet-tile");
  });

  it("installs nothing on a map without a layer set", () => {
    // The map stub only has a container: the second capability check returns
    // early instead of binding listeners to an object that cannot hold layers.
    const container = document.createElement("div");
    ensureTileSnap({ getContainer: () => container } as unknown as L.Map);
    expect(container.childElementCount).toBe(0);
  });
});
