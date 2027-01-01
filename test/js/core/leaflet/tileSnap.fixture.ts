// test/js/core/leaflet/tileSnap.fixture.ts — layout model shared by the tile
// snap unit tests. jsdom has no layout, so each tile gets a small model: its
// stubbed getBoundingClientRect derives the visible screen box from the native
// layout position, inline margins/width/height, the own transform (applied
// around the computed transform-origin) and the ancestor scale. That makes a
// second snap see the first pass's result exactly as a browser would, so
// idempotency and the return to an integer scale are real.
import { vi } from "vitest";

type Tile = {
  /** Native layout position, layout px (Leaflet's tile position). */
  x: number;
  y: number;
  /** Native layout size, layout px (Leaflet writes 256px inline). */
  width?: number;
  height?: number;
  /** Ancestor screen-to-layout scale (level zoom scale × CSS zoom). */
  ancestor?: number;
  /** Own transform scale (Leaflet uses translate3d, so normally 1). */
  own?: number;
  /** Inline transform-origin (CSS default is 50% 50%). */
  origin?: string;
};

const makeTile = (x: number, y: number, options: Partial<Tile> = {}): Tile => ({
  x,
  y,
  ...options,
});

const originalRatio = window.devicePixelRatio;

const setRatio = (value: number): void => {
  Object.defineProperty(window, "devicePixelRatio", {
    configurable: true,
    value,
  });
};

const px = (value: string): number => Number.parseFloat(value) || 0;

/** Parse a CSS `inset(...)` clip into its four layout-px insets. */
const parseInset = (value: string) => {
  const match = /^inset\((.+)\)$/.exec(value);
  if (!match) return { top: 0, right: 0, bottom: 0, left: 0 };
  const parts = match[1].split(/\s+/).map(Number.parseFloat);
  const [top, right, bottom, left] =
    parts.length === 1
      ? [parts[0], parts[0], parts[0], parts[0]]
      : parts.length === 2
        ? [parts[0], parts[1], parts[0], parts[1]]
        : parts.length === 3
          ? [parts[0], parts[1], parts[2], parts[1]]
          : parts;
  return { top, right, bottom, left };
};

type OwnMatrix = {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
};

/** Parse a tile's inline transform in the layout model: the snap rewrites a
 *  pure translation with translate3d; a custom scaled tile keeps matrix(). */
const transformOf = (el: HTMLElement): OwnMatrix | null => {
  const value = el.style.transform;
  if (value === "" || value === "none") {
    return { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  }
  const translate3d = /^translate3d\((.+)\)$/.exec(value);
  if (translate3d) {
    const parts = translate3d[1].split(",").map(Number.parseFloat);
    return { a: 1, b: 0, c: 0, d: 1, tx: parts[0], ty: parts[1] };
  }
  const matrix3d = /^matrix3d\((.+)\)$/.exec(value);
  if (matrix3d) {
    const m = matrix3d[1].split(",").map(Number);
    return { a: m[0], b: m[1], c: m[4], d: m[5], tx: m[12], ty: m[13] };
  }
  const matrix = /^matrix\((.+)\)$/.exec(value);
  if (matrix) {
    const m = matrix[1].split(",").map(Number);
    return { a: m[0], b: m[1], c: m[2], d: m[3], tx: m[4], ty: m[5] };
  }
  return null;
};

/** Leaflet's native inline transform for a tile in the layout model. */
const nativeTransform = (el: HTMLElement): string =>
  `translate3d(${Number(el.dataset.x ?? "0")}px, ${Number(el.dataset.y ?? "0")}px, 0)`;

/** True when the snap has moved the tile off its native layout position
 *  (a rewritten transform for a pure-translate tile, margins otherwise). */
const isSnapped = (el: HTMLElement): boolean => {
  const t = transformOf(el);
  const moved =
    t !== null &&
    /^translate3d\(/.test(el.style.transform) &&
    (Math.abs(t.tx - Number(el.dataset.x ?? "0")) > 1e-3 ||
      Math.abs(t.ty - Number(el.dataset.y ?? "0")) > 1e-3);
  return moved || el.style.marginLeft !== "" || el.style.marginTop !== "";
};

/** Clear a tile's snap, back to Leaflet's native transform. */
const unsnap = (el: HTMLElement): void => {
  el.style.transform = nativeTransform(el);
};

/** One `transform-origin` component in px of the current border box. jsdom
 *  keeps percentages and keywords in computed style, like a browser's computed
 *  px value they resolve to the same point. */
const originPx = (token: string, size: number): number => {
  const keyword: number | undefined = {
    left: 0,
    top: 0,
    center: 0.5,
    right: 1,
    bottom: 1,
  }[token];
  if (keyword !== undefined) return keyword * size;
  if (token.endsWith("%")) return (Number.parseFloat(token) / 100) * size;
  return Number.parseFloat(token) || 0;
};

/** The visible (clipped) screen box of a tile in the layout model.
 *
 *  The model mirrors the browser's geometry: the tile's own transform (a
 *  translation and/or scale, matrix or matrix3d) is applied around the
 *  transform-origin read from computed style, then the ancestor scale. That is
 *  what makes an own-scaled tile's visual edges depend on its origin and width,
 *  so the snap's origin handling is tested for real rather than assumed. */
const screenRect = (el: HTMLElement): DOMRect => {
  const marginLeft = px(el.style.marginLeft);
  const marginTop = px(el.style.marginTop);
  // A tile without an inline width falls back to its layout width (jsdom has
  // no layout, so tests that exercise an empty native width define offsetWidth).
  const width = px(el.style.width) || el.offsetWidth;
  const height = px(el.style.height) || el.offsetHeight;
  const clip = parseInset(el.style.clipPath);
  const ancestor = Number(el.dataset.ancestor ?? "1");
  const transform = transformOf(el) ?? { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  // Leaflet's translate3d encodes the tile's absolute position (layout left 0);
  // a custom matrix keeps the dataset position as its layout left.
  const isTranslate3d = /^translate3d\(/.test(el.style.transform);
  const layoutLeft = isTranslate3d ? 0 : Number(el.dataset.x ?? "0");
  const layoutTop = isTranslate3d ? 0 : Number(el.dataset.y ?? "0");
  const originParts = window.getComputedStyle(el).transformOrigin.trim().split(/\s+/);
  const originX = originPx(originParts[0], width);
  const originY = originPx(originParts[1] ?? "50%", height);
  const { a, b, c, d, tx, ty } = transform;
  // A point (pxX, pxY) of the border box maps to screen coordinates by the
  // own transform about the transform-origin, then by the ancestor scale.
  const mapX = (pxX: number, pxY: number): number =>
    ancestor *
    (layoutLeft +
      marginLeft +
      tx +
      originX +
      a * (pxX - originX) +
      c * (pxY - originY));
  const mapY = (pxX: number, pxY: number): number =>
    ancestor *
    (layoutTop + marginTop + ty + originY + b * (pxX - originX) + d * (pxY - originY));
  const span = (values: number[]) => [Math.min(...values), Math.max(...values)];
  const clipLeft = clip.left;
  const clipRight = width - clip.right;
  const clipTop = clip.top;
  const clipBottom = height - clip.bottom;
  const [edgeLeft, edgeRight] = span([
    mapX(clipLeft, clipTop),
    mapX(clipRight, clipTop),
    mapX(clipLeft, clipBottom),
    mapX(clipRight, clipBottom),
  ]);
  const [edgeTop, edgeBottom] = span([
    mapY(clipLeft, clipTop),
    mapY(clipRight, clipTop),
    mapY(clipLeft, clipBottom),
    mapY(clipRight, clipBottom),
  ]);
  // A composited clip rectangle is snapped outward to the device grid (floor on
  // the leading edge, ceil on the trailing edge). Without a clip the box is
  // anti-aliased at its true position.
  const dpr = window.devicePixelRatio;
  const hasClip = clip.left > 0 || clip.right > 0 || clip.top > 0 || clip.bottom > 0;
  const rectLeft = hasClip ? Math.floor(edgeLeft * dpr) / dpr : edgeLeft;
  const rectTop = hasClip ? Math.floor(edgeTop * dpr) / dpr : edgeTop;
  const rectRight = hasClip ? Math.ceil(edgeRight * dpr) / dpr : edgeRight;
  const rectBottom = hasClip ? Math.ceil(edgeBottom * dpr) / dpr : edgeBottom;
  const rectWidth = rectRight - rectLeft;
  const rectHeight = rectBottom - rectTop;
  return {
    left: rectLeft,
    top: rectTop,
    right: rectRight,
    bottom: rectBottom,
    width: rectWidth,
    height: rectHeight,
    x: rectLeft,
    y: rectTop,
    toJSON: () => "",
  };
};

const makeMap = (
  tiles: Tile[],
  options: { layers?: L.Layer[]; containerNull?: boolean } = {},
) => {
  const elements = tiles.map(tile => {
    const el = document.createElement("div");
    el.className = "leaflet-tile";
    el.style.width = `${tile.width ?? 256}px`;
    el.style.height = `${tile.height ?? 256}px`;
    const own = tile.own ?? 1;
    // Leaflet positions a tile with an inline translate3d; a custom tile may
    // also scale it with its own transform.
    el.style.transform =
      own !== 1
        ? `matrix(${own}, 0, 0, ${own}, 0, 0)`
        : `translate3d(${tile.x}px, ${tile.y}px, 0)`;
    if (tile.origin !== undefined) el.style.transformOrigin = tile.origin;
    el.dataset.x = String(tile.x);
    el.dataset.y = String(tile.y);
    el.dataset.ancestor = String(tile.ancestor ?? 1);
    el.dataset.own = String(own);
    Object.defineProperty(el, "getBoundingClientRect", {
      configurable: true,
      value: () => screenRect(el),
    });
    return el;
  });
  const container = document.createElement("div");
  for (const el of elements) container.appendChild(el);
  document.body.appendChild(container);
  const handlers = new Map<string, Array<(payload?: unknown) => void>>();
  const map = {
    _animatingZoom: false,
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
  };
  /** Fire a map event; the rAF stub runs a scheduled snap synchronously. */
  const settle = (event = "moveend", payload?: unknown) => {
    for (const fn of [...(handlers.get(event) ?? [])]) fn(payload);
  };
  const handlerCount = (event: string) => (handlers.get(event) ?? []).length;
  return { map, container, elements, settle, handlerCount };
};

const applied = (el: HTMLElement) => ({
  marginLeft: el.style.marginLeft,
  marginTop: el.style.marginTop,
  width: el.style.width,
  height: el.style.height,
  clipPath: el.style.clipPath,
});

const NATIVE = {
  marginLeft: "",
  marginTop: "",
  width: "256px",
  height: "256px",
  clipPath: "",
};

/** Stub rAF so a queued snap runs synchronously inside the event that queued it. */
const stubSnapFrame = (): void => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
};

/** Reset the shared DOM and globals after a test, restoring the device ratio. */
const resetSnapTest = (): void => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setRatio(originalRatio);
};

export {
  NATIVE,
  applied,
  isSnapped,
  makeMap,
  makeTile,
  nativeTransform,
  parseInset,
  px,
  resetSnapTest,
  screenRect,
  setRatio,
  stubSnapFrame,
  transformOf,
  unsnap,
};
export type { Tile };
