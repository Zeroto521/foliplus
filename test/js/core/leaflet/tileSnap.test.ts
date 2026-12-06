import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureTileSnap } from "#core/leaflet/index.js";

// jsdom has no layout, so each tile's box is stubbed: the snap is a pure
// function of the measured rects plus the previously applied inline values.
type Tile = { rect: { left: number; top: number; width: number; height: number } };

const makeTile = (left: number, top: number, width = 256, height = 256): Tile => ({
  rect: { left, top, width, height },
});

const makeMap = (tiles: Tile[]) => {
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
  for (const el of elements) {
    el.className = "leaflet-tile";
    container.appendChild(el);
  }
  document.body.appendChild(container);
  const handlers = new Map<string, Array<() => void>>();
  const map = {
    getContainer: () => container,
    eachLayer: () => {},
    on: (event: string, fn: () => void) => {
      handlers.set(event, [...(handlers.get(event) ?? []), fn]);
    },
    off: () => {},
  } as unknown as L.Map;
  /** Fire a settled map event and run the rAF-coalesced snap synchronously. */
  const settle = (event = "moveend") => {
    for (const fn of handlers.get(event) ?? []) fn();
  };
  return { map, elements, settle };
};

const applied = (el: HTMLElement) => ({
  marginLeft: el.style.marginLeft,
  marginTop: el.style.marginTop,
  width: el.style.width,
  height: el.style.height,
});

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
});

describe("ensureTileSnap", () => {
  it("snaps both edges outward to the device grid at a fractional ratio", () => {
    Object.defineProperty(window, "devicePixelRatio", {
      configurable: true,
      value: 2.2,
    });
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)]);

    ensureTileSnap(map);
    settle();

    // left 22.66 -> 22, top 45.54 -> 45, right 585.86 -> 586, bottom 608.74 -> 609
    // (jsdom normalizes the written px strings, so compare numerically)
    const style = applied(elements[0]);
    expect(parseFloat(style.marginLeft)).toBeCloseTo(22 / 2.2 - 10.3, 3);
    expect(parseFloat(style.marginTop)).toBeCloseTo(45 / 2.2 - 20.7, 3);
    expect(parseFloat(style.width)).toBeCloseTo((586 - 22) / 2.2, 3);
    expect(parseFloat(style.height)).toBeCloseTo((609 - 45) / 2.2, 3);
  });

  it("never shrinks a tile: both edges round outward", () => {
    Object.defineProperty(window, "devicePixelRatio", {
      configurable: true,
      value: 2.2,
    });
    // Device edges 22.66 and 585.86: nearest would give 23..586 (width 563),
    // outward gives 22..586 (width 564) -- the overlap that closes a seam.
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)]);

    ensureTileSnap(map);
    settle();

    const width = parseFloat(elements[0].style.width);
    const height = parseFloat(elements[0].style.height);
    expect(width * 2.2).toBeGreaterThanOrEqual(563.2);
    expect(height * 2.2).toBeGreaterThanOrEqual(563.2);
  });

  it("waits for zoomend instead of snapping during a zoom animation", () => {
    Object.defineProperty(window, "devicePixelRatio", {
      configurable: true,
      value: 2.2,
    });
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7)]);

    ensureTileSnap(map);
    settle("zoomstart");
    settle("moveend");
    expect(applied(elements[0])).toEqual({
      marginLeft: "",
      marginTop: "",
      width: "",
      height: "",
    });

    settle("zoomend");
    expect(applied(elements[0]).marginLeft).not.toBe("");
  });

  it("skips a tile with no layout box", () => {
    Object.defineProperty(window, "devicePixelRatio", {
      configurable: true,
      value: 2.2,
    });
    const { map, elements, settle } = makeMap([makeTile(10.3, 20.7, 0, 0)]);

    ensureTileSnap(map);
    settle();

    expect(applied(elements[0])).toEqual({
      marginLeft: "",
      marginTop: "",
      width: "",
      height: "",
    });
  });
});
