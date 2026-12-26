// test/js/control/ExportControl/renderer/index.compositing.test.ts
// The export draws layers in painter's order: LayerAPI is top-to-bottom
// (core/layer/runtime/z.ts: index 0 is the topmost), so the render passes must
// paint the last registry entry first and the topmost entry last. A forward
// walk over api.layers paints the bottom layer last and it covers the top one.
//
// The fixtures below therefore list layers top-first, exactly like
// api.layers: the entry at index 0 is the one drawn last.
import { MockTileLayer, makeMockCtx, makeRenderer, makeTileLayer } from "./fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExportRenderer } from "#control/ExportControl/renderer/index.js";
import * as UTIL from "#control/ExportControl/util.js";

vi.mock("#control/ExportControl/util.js", async () => {
  const actual = await vi.importActual<any>("#control/ExportControl/util.js");
  const loadImageBitmap = vi.fn();
  return { ...actual, loadImageBitmap };
});

const RED = { r: 255, g: 0, b: 0, a: 1 };
const GREEN = { r: 0, g: 255, b: 0, a: 1 };
const COLOR: Record<string, typeof RED> = { bottom: RED, top: GREEN };
const W = 256;

/** A pixel-level 2D context: opaque/alpha-blended draws land in real channel
 *  buffers, so the assertion reads the exported image, not the call log. */
const makePixelCtx = () => {
  const r = new Float64Array(W * W);
  const g = new Float64Array(W * W);
  const b = new Float64Array(W * W);
  const a = new Float64Array(W * W);
  const order: string[] = [];
  const ctx = Object.assign(makeMockCtx(), {
    globalAlpha: 1,
    fillStyle: "",
    drawImage: (bmp: any, dx: number, dy: number, dw: number, dh: number) => {
      order.push(bmp.name);
      const src = COLOR[bmp.name];
      const sa = ctx.globalAlpha * src.a;
      for (let y = Math.max(0, dy); y < Math.min(W, dy + dh); y++) {
        for (let x = Math.max(0, dx); x < Math.min(W, dx + dw); x++) {
          const i = y * W + x;
          r[i] = src.r * sa + r[i] * (1 - sa);
          g[i] = src.g * sa + g[i] * (1 - sa);
          b[i] = src.b * sa + b[i] * (1 - sa);
          a[i] = sa + a[i] * (1 - sa);
        }
      }
    },
  });
  return {
    ctx,
    order,
    pixel: (x: number, y: number) => {
      const i = y * W + x;
      return { r: Math.round(r[i]), g: Math.round(g[i]), b: Math.round(b[i]), a: a[i] };
    },
  };
};

describe("ExportRenderer.render paint order", () => {
  let renderer: ExportRenderer;
  let savedMapDesc: PropertyDescriptor | undefined;
  let savedLDesc: PropertyDescriptor | undefined;

  beforeEach(() => {
    renderer = makeRenderer();
    vi.spyOn(renderer.map, "getZoom").mockReturnValue(0);
    vi.spyOn(renderer.map, "getCenter").mockReturnValue(L.latLng(0, 0));
    vi.spyOn(renderer.map, "getPane").mockReturnValue(null);
    vi.spyOn(renderer.map.getContainer(), "getBoundingClientRect").mockImplementation(
      () => ({
        left: 0,
        top: 0,
        width: W,
        height: W,
        right: W,
        bottom: W,
      }),
    );
    savedMapDesc = Object.getOwnPropertyDescriptor(globalThis, "map")!;
    savedLDesc = Object.getOwnPropertyDescriptor(globalThis, "L")!;
    Object.defineProperty(globalThis, "map", {
      configurable: true,
      writable: true,
      value: renderer.map,
    });
    Object.defineProperty(globalThis, "L", {
      configurable: true,
      writable: true,
      value: { ...L, TileLayer: MockTileLayer },
    });
  });

  afterEach(() => {
    if (savedMapDesc) Object.defineProperty(globalThis, "map", savedMapDesc);
    if (savedLDesc) Object.defineProperty(globalThis, "L", savedLDesc);
    document.body.replaceChildren();
  });

  /** Two basemap TileLayers, registered top-first exactly like the registry
   *  (api.layers index 0 is the topmost). Returns the recorded paint order and
   *  the pixel at the center of the export. */
  const renderTwoBasemaps = async (topOpacity: number) => {
    const topLayer = makeTileLayer();
    topLayer.options.opacity = topOpacity;
    const bottomLayer = makeTileLayer();
    bottomLayer.options.opacity = 1;
    const { ctx, order, pixel } = makePixelCtx();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
    vi.mocked(UTIL.loadImageBitmap).mockImplementation((url: string) =>
      Promise.resolve({ name: url, width: W, height: W, close: () => {} }),
    );
    vi.spyOn(renderer, "calcTiles").mockImplementation(tile => {
      const name = tile.urlTemplate;
      return [{ x: 0, y: 0, z: 0, url: name, left: 0, top: 0, size: W }];
    });
    vi.spyOn(renderer, "tilePositions").mockImplementation((_rc, tiles) =>
      tiles.map(t => ({ ...t, dx: 0, dy: 0, dw: W, dh: W })),
    );
    renderer.map.foliplus = {
      LayerAPI: {
        layers: [
          { id: "top", layer: topLayer },
          { id: "bottom", layer: bottomLayer },
        ],
        getLayerPanes: () => [],
        getVisibility: () => ({ visible: true, intentVisible: true, reason: null }),
        layerIds: ["top", "bottom"],
        getExportFacts: (id: string) => ({
          id,
          kind: "tile",
          panes: [],
          shadowPanes: [],
          canvasPane: null,
          tile: {
            urlTemplate: id,
            subdomains: "abc",
            tileSize: W,
            opacity: id === "top" ? topOpacity : 1,
          },
        }),
      },
    };
    await renderer.render({ left: 0, top: 0, width: W, height: W }, 1, undefined, {
      nw: { lat: 10, lng: 10 },
      se: { lat: 5, lng: 15 },
    });
    return { order, pixel: pixel(W / 2, W / 2) };
  };

  it("paints the bottom basemap first and the top basemap last", async () => {
    const { order, pixel } = await renderTwoBasemaps(1);
    expect(order).toEqual(["bottom", "top"]);
    // 100% opacity: the top basemap owns the pixel.
    expect(pixel).toEqual({ r: 0, g: 255, b: 0, a: 1 });
  });

  it("composites a half-transparent top basemap over the bottom one", async () => {
    const { pixel } = await renderTwoBasemaps(0.5);
    expect(pixel).toEqual({ r: 128, g: 128, b: 0, a: 1 });
  });

  it("draws a solid basemap and a tile basemap in the same stack order", async () => {
    // Two carriers in one stack: the tile pass used to run before every layer
    // pass, so a solid-color basemap below a tile basemap still painted over
    // it. Registry order is top-first: tile on top, solid below.
    const tileLayer = makeTileLayer();
    const solid = document.createElement("canvas");
    const order: string[] = [];
    vi.spyOn(ExportRenderer.prototype, "renderTileLayer").mockImplementation(
      async () => {
        order.push("tile");
      },
    );
    vi.spyOn(ExportRenderer.prototype, "renderCanvasElement").mockImplementation(
      async () => {
        order.push("solid");
      },
    );
    vi.spyOn(renderer.map, "getContainer").mockReturnValue(
      document.createElement("div"),
    );
    vi.spyOn(renderer.map.getContainer(), "getBoundingClientRect").mockImplementation(
      () => ({
        left: 0,
        top: 0,
        width: W,
        height: W,
        right: W,
        bottom: W,
      }),
    );
    vi.spyOn(renderer, "calcTiles").mockReturnValue([
      { x: 0, y: 0, z: 0, url: "tile", left: 0, top: 0, size: W },
    ]);
    vi.spyOn(renderer, "tilePositions").mockImplementation((_rc, tiles) => tiles);
    renderer.map.foliplus = {
      LayerAPI: {
        layers: [
          { id: "tile", layer: tileLayer },
          { id: "solid", canvas: solid },
        ],
        getLayerPanes: () => [],
        getVisibility: () => ({ visible: true, intentVisible: true, reason: null }),
        layerIds: ["tile", "solid"],
        getExportFacts: (id: string) =>
          id === "tile"
            ? {
                id,
                kind: "tile",
                panes: [],
                shadowPanes: [],
                canvasPane: null,
                tile: { urlTemplate: "tile", subdomains: "abc", tileSize: W },
              }
            : {
                id,
                kind: "dom",
                panes: [],
                shadowPanes: [],
                canvasPane: "solid-pane",
              },
      },
    };
    const solidPane = document.createElement("div");
    solidPane.appendChild(solid);
    vi.spyOn(renderer.map, "getPane").mockImplementation(((name: string) =>
      name === "solid-pane" ? solidPane : (null as unknown as HTMLElement)) as never);
    await renderer.render({ left: 0, top: 0, width: W, height: W }, 1, undefined, {
      nw: { lat: 10, lng: 10 },
      se: { lat: 5, lng: 15 },
    });
    expect(order).toEqual(["solid", "tile"]);
  });
});
