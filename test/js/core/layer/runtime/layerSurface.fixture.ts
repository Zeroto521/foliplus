// test/js/core/layer/runtime/layerSurface.fixture — Leaflet shapes, pane specs and map stub shared by the layerSurface aspects.
import { asLayer } from "#test/core/fixture.js";
import { vi } from "vitest";
import { PaneManager, type PaneSpec } from "#core/layer/index.js";

// Minimal Leaflet shapes: the surface only reads `options`, `eachLayer`
// (groups), `getElement` + `_map` (attached DOM) and the `instanceof`
// identities the pane decision turns on. The move itself lives in
// `PaneManager.pinLateContent`, which reads the same fields.
class Path {
  options: Record<string, unknown> = {};
  _map: unknown = null;
  element: Element | null = null;
  getElement() {
    return this.element;
  }
}

class Polygon {
  options: Record<string, unknown> = {};
}

class Polyline {
  options: Record<string, unknown> = {};
}

/** A pixel-radius leaf — the only carrier of the size axis. `_radius` is the
 *  pixel value `setRadius` writes; the absence of `_mRadius` is what keeps a
 *  metre-radius circle out of the match. */
class CircleMarker {
  options: Record<string, unknown> = {};
  _radius: number;
  constructor(radius = 10) {
    this._radius = radius;
  }
  setRadius(radius: number) {
    this._radius = radius;
    return this;
  }
  getRadius() {
    return this._radius;
  }
}

class Marker {
  options: Record<string, unknown> = {};
  _map: unknown = null;
  element: HTMLElement | null = null;
  _shadow: HTMLElement | null = null;
  getElement() {
    return this.element;
  }
}

class GridLayer {
  options: Record<string, unknown> = {};
}

class TileLayer extends GridLayer {}

class MarkerClusterGroup {
  options: Record<string, unknown> = {};
}

class ImageOverlay {
  options: Record<string, unknown> = {};
}

/** A group: `eachLayer` is what makes `pinLateContent` recurse instead of
 *  treating it as a leaf. */
class Group {
  options: Record<string, unknown> = {};
  children: unknown[] = [];
  constructor(children: unknown[] = []) {
    this.children = children;
  }
  eachLayer(fn: (child: unknown) => void) {
    this.children.forEach(fn);
  }
  addLayer(layer: unknown) {
    this.children.push(layer);
    return this;
  }
}

let stampId = 0;

/** The pane spec list `createLayers` derives from an ordered name list: the
 *  first name is the base pane, everything after it a `sub`, each one draw
 *  offset above the previous. */
const specs = (...names: string[]): PaneSpec[] =>
  names.map((name, i) => ({ role: i === 0 ? "base" : "sub", order: i, name }));

const makeMap = () => {
  const panes: Record<string, HTMLElement> = {};
  const map = {
    getPane: (name: string) => panes[name] ?? null,
    createPane: (name: string) => {
      const el = document.createElement("div");
      el.classList.add("foliplus-layer-pane");
      panes[name] = el;
      return el;
    },
    hasLayer: () => true,
    removeLayer: vi.fn(),
    _panes: panes,
    _paneRenderers: {} as Record<string, unknown>,
  };
  return { map, panes, host: new PaneManager(map) };
};

export const resetSurfaceMocks = (): void => {
  stampId = 0;
  window.L.svg = vi.fn(() => ({
    addTo: vi.fn(),
    _container: document.createElement("div"),
  }));
  window.L.stamp = vi.fn((obj: { __id?: number }) => (obj.__id ??= ++stampId));
  window.L.Path = Path;
  window.L.Polygon = Polygon;
  window.L.Polyline = Polyline;
  window.L.Marker = Marker;
  window.L.GridLayer = GridLayer;
  window.L.TileLayer = TileLayer;
  window.L.MarkerClusterGroup = MarkerClusterGroup;
  window.L.ImageOverlay = ImageOverlay;
  window.L.Renderer = class {};
};

export {
  asLayer,
  Path,
  Polygon,
  Polyline,
  CircleMarker,
  Marker,
  GridLayer,
  TileLayer,
  MarkerClusterGroup,
  ImageOverlay,
  Group,
  makeMap,
  specs,
};
