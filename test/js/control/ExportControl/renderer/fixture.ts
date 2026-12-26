// Shared fixtures for ExportControl renderer/* tests.
// Extracted from renderer.test.ts so each module test can import only what it
// needs without dragging the orchestration suite along.
import { vi } from "vitest";
import { ExportRenderer } from "#control/ExportControl/renderer/index.js";
import * as UTIL from "#control/ExportControl/util.js";

// renderer binds its logger to CONFIG.name at module-import time, so the
// component name has to be set before the import resolves — setup.ts leaves it
// at "SearchControl".  Must run before the import, not in beforeEach.
window.CONFIG = { ...window.CONFIG, name: "ExportControl" };

export function makeEPSG3857Mock() {
  const worldSize = (z: number) => 256 * Math.pow(2, z);
  return {
    infinite: false,
    wrapLat: [-90, 90],
    wrapLng: [-180, 180],
    latLngToPoint(ll: { lat: number; lng: number }, zoom: number) {
      const w = worldSize(zoom);
      const d = Math.PI / 180;
      const x = ((ll.lng + 180) / 360) * w;
      const y = (1 - Math.log(Math.tan(Math.PI / 4 + (ll.lat * d) / 2)) / Math.PI) * w;
      return { x, y };
    },
  };
}

export class MockTileLayer {
  _url = "";
  options: Record<string, unknown> = {};
}

export function installTileGlobals() {
  Object.assign(L.CRS, { EPSG3857: makeEPSG3857Mock() });
  Object.assign(L, { TileLayer: MockTileLayer });
}

export function makeTileLayer(
  overrides: Partial<MockTileLayer> & { _url?: string } = {},
) {
  const url = overrides._url ?? "https://{s}.tile.example.com/{z}/{x}/{y}.png";
  const { _url: _ignored, ...rest } = overrides;
  const layer = new MockTileLayer();
  layer._url = url;
  layer.options = { tileSize: 256, subdomains: "abc", ...rest };
  return layer as unknown as L.TileLayer;
}

export function makeRenderer(
  crs: L.CRS = Object.assign({}, makeEPSG3857Mock()) as L.CRS,
): ExportRenderer {
  const container = document.createElement("div");
  container.id = "test";
  const panes = new Map<string, HTMLElement>();
  type FixtureLayerEntry = { id?: string; canvas?: HTMLElement; layer?: unknown };
  const map: {
    options: { crs: L.CRS };
    getZoom: () => number;
    getCenter: () => L.LatLng;
    getContainer: () => HTMLElement;
    getPane: (name: string) => HTMLElement | null;
    foliplus: {
      LayerAPI: {
        layers: FixtureLayerEntry[];
        layerIds: string[];
        getLayerPanes: () => never[];
        getVisibility: () => { visible: boolean; intentVisible: boolean; reason: null };
        getExportFacts: () => null;
      };
    };
    _layers?: unknown;
  } = {
    options: { crs },
    getZoom: () => 0,
    getCenter: () => L.latLng(0, 0),
    getContainer: () => container,
    // The renderer resolves a canvas (and any other pane content) through
    // the map's pane DOM, exactly like a real map. A test that needs a
    // missing pane overrides this.
    getPane: (name: string) => {
      const known = panes.get(name);
      if (known) return known;
      const entry = map.foliplus?.LayerAPI?.layers?.find(
        (e: { id?: string; canvas?: HTMLElement }) =>
          e.canvas && name === `${e.id}-canvas`,
      );
      if (!entry?.canvas) return null;
      const holder = document.createElement("div");
      holder.appendChild(entry.canvas);
      panes.set(name, holder);
      return holder;
    },
    foliplus: {
      LayerAPI: {
        layers: [],
        layerIds: [],
        getLayerPanes: () => [],
        getVisibility: () => ({ visible: true, intentVisible: true, reason: null }),
        getExportFacts: () => null,
      },
    },
  };
  // findLayer's internal handle: a real map indexes layers by stamp, so the
  // fixture answers by the id the export passes, from the same registry list.
  map._layers = new Proxy({} as Record<string, unknown>, {
    get: (target: Record<string, unknown>, id: string) =>
      target[id] ??
      map.foliplus?.LayerAPI?.layers?.find(
        (e: { id?: string; layer?: unknown }) => e.id === id,
      )?.layer,
  });
  return new ExportRenderer(map);
}

export function makeMockCtx() {
  return {
    drawImage: vi.fn(),
    fillRect: vi.fn(),
    fillText: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    fillStyle: "",
    globalAlpha: 1,
    clearRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D;
}

export function makeRC(w: number, h: number, ctx = makeMockCtx(), scale = 1) {
  return {
    ctx,
    rect: { left: 0, top: 0, width: w, height: h },
    scale,
    contRect: {
      x: 0,
      y: 0,
      width: w,
      height: h,
      left: 0,
      top: 0,
      right: w,
      bottom: h,
      toJSON: () => ({}),
    } as DOMRect,
    cw: w,
    ch: h,
    sw: w,
    sh: h,
  };
}

export const tilesNearCenter = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    x: 1,
    y: 1,
    z: 2,
    url: `url${i}`,
    left: 256 + (i % 3) * 256,
    top: 512 + Math.floor(i / 3) * 256,
    size: 256,
  }));

export const withPixels = <T extends { left: number; top: number; size: number }>(
  tiles: T[],
) =>
  tiles.map(t => ({
    ...t,
    dx: t.left,
    dy: t.top,
    dw: t.size,
    dh: t.size,
  }));

export function stubBitmaps(width = 64, height = 64) {
  vi.mocked(UTIL.loadImageBitmap).mockResolvedValue({
    width,
    height,
    close: () => undefined,
  });
}

export const pinBox = <T extends HTMLElement | SVGSVGElement>(
  el: T,
  left = 0,
  top = 0,
  width = 100,
  height = 100,
): T => {
  el.getBoundingClientRect = () =>
    ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
    }) as DOMRect;
  return el;
};

export const stubLoad = () =>
  vi.spyOn(UTIL, "loadImage").mockResolvedValue(document.createElement("img"));

export const captureSources = () => {
  const real = XMLSerializer.prototype.serializeToString;
  const sources: string[] = [];
  vi.spyOn(XMLSerializer.prototype, "serializeToString").mockImplementation(function (
    this: XMLSerializer,
    node: Node,
  ) {
    const src = real.call(this, node);
    sources.push(src);
    return src;
  });
  return sources;
};

export const withLayerPanes = (pane: string, roots: unknown) => {
  const prev = (globalThis as { map?: unknown }).map;
  Object.defineProperty(globalThis, "map", {
    value: {
      foliplus: {
        LayerAPI: {
          getLayerPanes: () => [pane],
          layerIds: ["L1"],
          getExportFacts: () => null,
        },
      },
      getPane: () => roots,
    },
    configurable: true,
  });
  return () => {
    Object.defineProperty(globalThis, "map", { value: prev, configurable: true });
  };
};

export const textCtx = () =>
  ({
    ...makeMockCtx(),
    beginPath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    strokeRect: vi.fn(),
    roundRect: vi.fn(),
    fillText: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 0,
    font: "",
    textAlign: "",
    textBaseline: "",
  }) as unknown as CanvasRenderingContext2D;

export const positionedRC = (w: number, h: number, ctx: CanvasRenderingContext2D) => {
  const rc = makeRC(w, h, ctx);
  rc.contRect = { left: 0, top: 0, width: w, height: h } as DOMRect;
  return rc;
};

export const stubFonts = () => {
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: {
      load: vi.fn().mockResolvedValue(undefined),
      check: vi.fn().mockReturnValue(true),
      ready: Promise.resolve(),
    },
  });
};

/** A LayerAPI mock whose getVisibility derives from each entry's `visible`
 *  field (defaulting to true) and whose pane answer is the caller's function. */
export const withApi = (
  layers: Array<{ id: string; visible?: boolean; layer?: unknown; canvas?: unknown }>,
  getLayerPanes: (layer: unknown) => string[] = () => [],
) => ({
  layers,
  layerIds: layers.map(entry => entry.id),
  getLayerPanes,
  getVisibility: (id: string) => {
    const entry = layers.find(l => l.id === id);
    const visible = entry?.visible ?? true;
    return { visible, intentVisible: visible, reason: null };
  },
  getExportFacts: (id: string) => {
    const entry = layers.find(l => l.id === id);
    if (!entry) return null;
    // One read of the live entry per facts call: the carrier is cached before
    // any other field touches it.
    const carrier = entry.layer as {
      _icon?: HTMLElement;
      _shadow?: HTMLElement;
      _url?: string;
      options?: { subdomains?: string | string[]; [key: string]: unknown };
    };
    const urlTemplate: string = carrier?._url ?? "";
    const options = carrier?.options ?? {};
    return {
      id,
      panes: getLayerPanes(carrier),
      kind: urlTemplate ? "tile" : "dom",
      shadowPanes: [],
      canvasPane: entry.canvas ? `${id}-canvas` : null,
      tile: urlTemplate
        ? {
            urlTemplate,
            subdomains: options.subdomains,
            tileSize: options.tileSize,
            zoomOffset: options.zoomOffset,
            opacity: options.opacity,
            minZoom: options.minZoom ?? null,
            maxZoom: options.maxZoom ?? null,
          }
        : undefined,
    };
  },
});

export const withStyle = (props: Record<string, string>) => {
  const real = window.getComputedStyle;
  vi.spyOn(window, "getComputedStyle").mockImplementation(() =>
    Object.assign(Object.create(null), props, {
      getPropertyValue: (prop: string) => props[prop] || "",
    }),
  );
  return () => real;
};
