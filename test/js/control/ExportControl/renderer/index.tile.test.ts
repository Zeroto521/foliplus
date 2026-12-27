// test/js/control/ExportControl/renderer/index.tile — the tile half of the export walk.
//
// Tile geometry, onProgress accounting, failure records and the tile fallbacks
// for one render() pass. Split from index.test.ts by aspect; the preamble is
// the module's own setup (real Leaflet, ExportControl CONFIG, hoisted bitmap
// factory), shared by the three aspect files.
import {
  installTileGlobals,
  makeEPSG3857Mock,
  makeMockCtx,
  makeRC,
  makeRenderer,
  makeTileLayer,
  stubBitmaps,
  tilesNearCenter,
  withApi,
  withPixels,
} from "./fixture.js";
import L from "leaflet";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as CONST from "#control/ExportControl/const.js";
import {
  ExportRenderer,
  isCorsBlocked,
} from "#control/ExportControl/renderer/index.js";
import * as UTIL from "#control/ExportControl/util.js";

// index.ts binds its logger and translator to CONFIG.name at module-import
// time, so the component name has to be set before the import resolves.
vi.hoisted(() => {
  window.CONFIG = { ...window.CONFIG, name: "ExportControl" };
});

// The shared mock window.L is swapped for the real library for this file.
window.L = L as unknown as typeof window.L;

// renderMarkers loads its sprites through the hoisted factory: the module
// exports are getters, so a plain vi.spyOn on it throws from inside pooledEach.
vi.mock("#control/ExportControl/util.js", async () => {
  const actual = await vi.importActual<any>("#control/ExportControl/util.js");
  const loadImageBitmap = vi.fn();
  return { ...actual, loadImageBitmap };
});

let savedMapDesc: PropertyDescriptor | undefined;

beforeEach(() => {
  savedMapDesc = Object.getOwnPropertyDescriptor(globalThis, "map");
});

afterEach(() => {
  if (savedMapDesc) Object.defineProperty(globalThis, "map", savedMapDesc);
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

/** renderTileLayer takes the clipped list, not the layer: build the input it
 *  draws by running the real viewport filter over `tilesNearCenter`. The
 *  filter is what decides the count, so the drawing tests exercise it for
 *  real instead of feeding a hand-built survivor list. */
const rcTiles = (rc: ReturnType<typeof makeRC>, n: number) => {
  const map: any = {
    options: { crs: makeEPSG3857Mock() },
    getZoom: () => 2,
    getCenter: () => ({ lat: 26.08, lng: 119.3 }),
    getContainer: () => document.createElement("div"),
    foliplus: { layerApi: withApi([]) },
  };
  return new ExportRenderer(map).tilePositions(rc, withPixels(tilesNearCenter(n)));
};

// ── Tile sections ─────────────────────────────────────────────────────
describe("ExportRenderer — render passes", () => {
  // Tile geometry: a Web-Mercator CRS stub and a TileLayer stand-in, so
  // tilePositions can run without a browser map.
  beforeEach(installTileGlobals);

  describe("ExportRenderer.renderTileLayer — onProgress", () => {
    const mockOpacity = 1;

    it("reports the cumulative tiles drawn after each batch", async () => {
      const total = CONST.TILE_CONCURRENCY * 2;
      stubBitmaps();
      const rc = makeRC(4096, 4096);
      const onProgress = vi.fn();

      await makeRenderer().renderTileLayer(
        rc,
        rcTiles(rc, total),
        mockOpacity,
        onProgress,
      );

      // One report per batch, counting the tiles actually painted so far —
      // never the batch index, which would credit tiles that were still loading.
      expect(onProgress.mock.calls.map(c => c[0])).toEqual([
        CONST.TILE_CONCURRENCY,
        total,
      ]);
    });

    it("never calls onProgress when no tiles survive the viewport clip", async () => {
      // render() does the clipping before calling, so an empty list is the only
      // way this pass starts.  The early return must not report anything.
      const onProgress = vi.fn();
      await makeRenderer().renderTileLayer(
        makeRC(100, 100),
        [],
        mockOpacity,
        onProgress,
      );
      expect(onProgress).not.toHaveBeenCalled();
    });

    it("drops tiles that fall outside the crop rect, so the count tracks what is drawn", async () => {
      // 7 tiles enumerated, one sits off the 1536x512 crop: the batch splits and
      // the final report is the surviving count, not the concurrency cap.
      const survivors = rcTiles(makeRC(1536, 512), CONST.TILE_CONCURRENCY + 1);
      stubBitmaps();

      const onProgress = vi.fn();
      await makeRenderer().renderTileLayer(
        makeRC(1536, 512),
        survivors,
        mockOpacity,
        onProgress,
      );
      expect(onProgress.mock.calls.map(c => c[0])).toEqual([
        CONST.TILE_CONCURRENCY,
        survivors.length,
      ]);
    });

    it("returns without drawing when a tile's drawImage throws", async () => {
      // drawImage is wrapped in a try/catch so one bad tile cannot abort the
      // whole layer: it is simply left out of the count and the rest is drawn.
      stubBitmaps();
      const ctx = makeMockCtx();
      vi.mocked(ctx.drawImage).mockImplementation((src?: unknown) => {
        if (src && typeof src === "object" && (src as { _bad?: boolean })._bad) {
          throw new Error("draw failed");
        }
      });
      // negative: deliberately malformed bitmap triggers drawImage failure branch
      vi.mocked(UTIL.loadImageBitmap)
        .mockImplementationOnce(() =>
          Promise.resolve(
            Object.assign(
              { width: 64, height: 64, close: () => {} },
              { _bad: true },
            ) as unknown as ImageBitmap,
          ),
        )
        .mockResolvedValue({ width: 64, height: 64, close: () => {} } as ImageBitmap);

      const onProgress = vi.fn();
      await makeRenderer().renderTileLayer(
        makeRC(4096, 4096, ctx),
        rcTiles(makeRC(4096, 4096, ctx), 2),
        mockOpacity,
        onProgress,
      );

      // Only the second tile was painted, so it is the only one that counts.
      expect(onProgress.mock.calls.map(c => c[0])).toEqual([1]);
    });

    it("caps the final batch at the tile count when it is not a multiple of the concurrency", async () => {
      const total = CONST.TILE_CONCURRENCY + 1;
      stubBitmaps();

      const onProgress = vi.fn();
      await makeRenderer().renderTileLayer(
        makeRC(4096, 4096),
        rcTiles(makeRC(4096, 4096), total),
        mockOpacity,
        onProgress,
      );
      // Two batches: a full one, then the single leftover tile — the last report
      // is the tile count, never the concurrency plus one.
      expect(onProgress.mock.calls.map(c => c[0])).toEqual([
        CONST.TILE_CONCURRENCY,
        total,
      ]);
    });

    it("does not count a tile whose bitmap failed to load", async () => {
      vi.mocked(UTIL.loadImageBitmap).mockResolvedValue(null);

      const onProgress = vi.fn();
      await makeRenderer().renderTileLayer(
        makeRC(4096, 4096),
        rcTiles(makeRC(4096, 4096), CONST.TILE_CONCURRENCY),
        mockOpacity,
        onProgress,
      );
      // The tile was fetched and enumerated but nothing reached the canvas, so it
      // earns no progress: counting it would say the map is more done than it is.
      expect(onProgress.mock.calls.map(c => c[0])).toEqual([0]);
    });

    it("falls back to the 1x tile when the retina fetch fails", async () => {
      // A source without retina tiles 404s every {r} URL; the draw pass must
      // retry the recorded 1x fallback instead of blanking the whole layer —
      // otherwise a scale>1 export loses the layer and misreports it as CORS
      // blocking.
      vi.mocked(UTIL.loadImageBitmap).mockClear();
      vi.mocked(UTIL.loadImageBitmap)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ width: 64, height: 64, close: () => {} });
      const rc = makeRC(4096, 4096);
      const renderer = makeRenderer();
      const tiles = withPixels([
        {
          x: 1,
          y: 1,
          z: 2,
          url: "tile@2x",
          fallback: "tile",
          left: 256,
          top: 512,
          size: 256,
        },
      ]);

      await renderer.renderTileLayer(rc, tiles, mockOpacity);

      expect(UTIL.loadImageBitmap).toHaveBeenNthCalledWith(1, "tile@2x");
      expect(UTIL.loadImageBitmap).toHaveBeenNthCalledWith(2, "tile");
      expect(renderer.tileFailures).toEqual([{ total: 1, failed: 0 }]);
    });

    it("still draws every tile when no onProgress callback is passed", async () => {
      // render() always forwards its own callback, but renderTileLayer is also
      // reachable on its own, so the report has to stay optional.
      const ctx = makeMockCtx();
      vi.mocked(UTIL.loadImageBitmap).mockClear();
      stubBitmaps();

      await makeRenderer().renderTileLayer(
        makeRC(4096, 4096, ctx),
        rcTiles(makeRC(4096, 4096, ctx), CONST.TILE_CONCURRENCY),
        mockOpacity,
      );

      expect(ctx.drawImage).toHaveBeenCalledTimes(CONST.TILE_CONCURRENCY);
    });
  });

  //===========================================================================
  //  tileFailures / isCorsBlocked — per-layer failure stats behind the
  //  post-export CORS warning.  renderTileLayer records what each tile layer's
  //  fetch achieved; the manager turns a predominantly-failed layer into a
  //  warning instead of a bare success.
  //===========================================================================

  describe("ExportRenderer.tileFailures", () => {
    const mockOpacity = 1;

    it("records one entry per rendered layer, split into drawn and failed", async () => {
      stubBitmaps();
      const rc = makeRC(4096, 4096);
      const renderer = makeRenderer();
      await renderer.renderTileLayer(
        rc,
        rcTiles(rc, CONST.TILE_CONCURRENCY),
        mockOpacity,
      );
      expect(renderer.tileFailures).toEqual([
        { total: CONST.TILE_CONCURRENCY, failed: 0 },
      ]);
    });

    it("counts failed loads as failed tiles — the CORS-blocked profile", async () => {
      vi.mocked(UTIL.loadImageBitmap).mockClear();
      vi.mocked(UTIL.loadImageBitmap).mockResolvedValue(null);
      const rc = makeRC(4096, 4096);
      const renderer = makeRenderer();
      await renderer.renderTileLayer(
        rc,
        rcTiles(rc, CONST.TILE_CONCURRENCY),
        mockOpacity,
      );
      expect(renderer.tileFailures).toEqual([
        { total: CONST.TILE_CONCURRENCY, failed: CONST.TILE_CONCURRENCY },
      ]);
      expect(renderer.tileFailures.some(isCorsBlocked)).toBe(true);
    });

    it("does not record a layer with no tiles to draw", async () => {
      const renderer = makeRenderer();
      await renderer.renderTileLayer(makeRC(100, 100), [], mockOpacity);
      expect(renderer.tileFailures).toEqual([]);
    });
  });

  describe("ExportRenderer.render — onProgress across tile layers", () => {
    let renderer: ExportRenderer;
    let savedMapDesc: PropertyDescriptor | undefined;
    let savedLDesc: PropertyDescriptor | undefined;
    beforeEach(() => {
      // render() reads the module-scoped IIFE free variables `map` and `L`.
      // Redefining the globals retargets them, so the renderer's own map doubles
      // as the module's map and L gains a TileLayer constructor for instanceof.
      renderer = makeRenderer();
      vi.spyOn(renderer.map, "getZoom").mockReturnValue(2);
      vi.spyOn(renderer.map, "getCenter").mockReturnValue(L.latLng(26.08, 119.3));
      vi.spyOn(renderer.map, "getPane").mockReturnValue(null);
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
        value: L,
      });
    });
    afterEach(() => {
      if (savedMapDesc) Object.defineProperty(globalThis, "map", savedMapDesc);
      if (savedLDesc) Object.defineProperty(globalThis, "L", savedLDesc);
    });
    const bigCenter = () => {
      vi.spyOn(renderer.map.getContainer(), "getBoundingClientRect").mockImplementation(
        () => ({
          left: 0,
          top: 0,
          width: 1000,
          height: 1000,
          right: 1000,
          bottom: 1000,
        }),
      );
      renderer.map.getCenter = () => ({ lat: 26.08, lng: 119.3 });
    };
    const runRender = (onProgress: (percent: number) => void) =>
      renderer.render(
        { left: 0, top: 0, width: 1000, height: 1000 },
        1,
        undefined,
        { nw: { lat: 26.1, lng: 119.2 }, se: { lat: 26.0, lng: 119.4 } },
        onProgress,
      );

    const stubCanvas = (ctx: CanvasRenderingContext2D = makeMockCtx()) => {
      // render() builds its own canvas and reads getContext on it; point that at
      // the stub so the drawing passes complete in jsdom.
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
      return ctx;
    };

    it("fills the canvas background when a bg color is passed", async () => {
      const ctx = stubCanvas();
      await renderer.render(
        { left: 0, top: 0, width: 100, height: 100 },
        1,
        "#ff0000",
        undefined,
        vi.fn(),
      );
      expect(ctx.fillStyle).toBe("#ff0000");
      expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 100, 100);
    });

    it("climbs monotonically across layers and stops short of 100", async () => {
      bigCenter();
      const c = CONST.TILE_CONCURRENCY;
      // The bottom layer has the fewest tiles, so a per-layer denominator would
      // restart the bar at 0 halfway through — the exact regression here.
      stubBitmaps();
      stubCanvas();
      const bottomLayer = makeTileLayer();
      const topLayer = makeTileLayer();
      const counts = new Map<unknown, number>([
        [topLayer, c * 3],
        [bottomLayer, c],
      ]);
      vi.spyOn(renderer, "calcTiles").mockImplementation((tileLayer: unknown) =>
        tilesNearCenter(counts.get(tileLayer) ?? 0),
      );
      // A vector layer, so the layer range is consumed too: it is what lifts the
      // bar from the top of the tile range to the end of render()'s budget.
      const vector = { options: {} };
      renderer.map.foliplus = {
        layerApi: withApi([
          { id: "bottom", visible: true, layer: bottomLayer },
          { id: "top", visible: true, layer: topLayer },
          { id: "vector", visible: true, layer: vector },
        ]),
      };

      const onProgress = vi.fn();
      await runRender(onProgress);

      const got = onProgress.mock.calls.map(call => call[0]);
      // 4 batches across 2 layers, each one a share of all 24 tiles: the bar
      // never resets when the second layer starts.  It caps at 90 rather than
      // 100 — the canvas still has to be encoded, and that is the manager's.
      expect(got[got.length - 1]).toBe(90);
      expect(got).toEqual([...got].sort((a, b) => a - b));
      expect(Math.min(...got)).toBeGreaterThan(0);
    });

    it("skips invisible and non-tile layers when sizing the denominator", async () => {
      bigCenter();
      const visible = makeTileLayer();
      const hidden = makeTileLayer();
      const calcTiles = vi
        .spyOn(renderer, "calcTiles")
        .mockReturnValue(tilesNearCenter(CONST.TILE_CONCURRENCY));
      stubBitmaps();
      stubCanvas();
      renderer.map.foliplus = {
        layerApi: withApi([
          { id: "hidden", visible: false, layer: hidden },
          { id: "empty", visible: true, layer: {} },
          { id: "visible", visible: true, layer: visible },
        ]),
      };

      const onProgress = vi.fn();
      await runRender(onProgress);

      // Only the visible TileLayer is sized: the hidden one and the non-tile
      // entry are filtered out before the denominator is summed.  One call —
      // the extent is enumerated once per export and threaded into the draw
      // pass, which is what keeps numerator and denominator in agreement.
      expect(calcTiles).toHaveBeenCalledTimes(1);
      expect(calcTiles.mock.calls[0][0].urlTemplate).toBe(visible._url);

      const got = onProgress.mock.calls.map(call => call[0]);
      // Tiles take the tile range, then the non-tile entries take the layer
      // range: the bar ends at 90 and never claims 100 inside render().
      expect(got[got.length - 1]).toBe(90);
      expect(Math.max(...got)).toBeLessThan(100);
    });

    it("keeps a positive progress when every tile layer is clipped out of view", async () => {
      vi.spyOn(renderer.map.getContainer(), "getBoundingClientRect").mockImplementation(
        () => ({
          left: 0,
          top: 0,
          width: 100,
          height: 100,
          right: 100,
          bottom: 100,
        }),
      );
      renderer.map.getCenter = () => ({ lat: 26.08, lng: 119.3 });
      stubCanvas();
      const layer = makeTileLayer();
      // All tiles sit far outside the 100x100 crop, so the sized denominator is
      // zero and this layer never reaches the draw pass.
      vi.spyOn(renderer, "calcTiles").mockReturnValue([
        { x: 99, y: 99, z: 2, url: "far", left: 99999, top: 99999, size: 256 },
      ]);
      const renderTileLayer = vi.spyOn(renderer, "renderTileLayer");
      // A vector entry completes the layer range: with no tile layer left, the
      // bar must still leave the 0-70 range rather than sit at 0.
      const vector = { options: {} };
      renderer.map.foliplus = {
        layerApi: withApi([
          { id: "a", visible: true, layer },
          { id: "vector", visible: true, layer: vector },
        ]),
      };

      const onProgress = vi.fn();
      await renderer.render(
        { left: 0, top: 0, width: 100, height: 100 },
        1,
        undefined,
        { nw: { lat: 26.1, lng: 119.2 }, se: { lat: 26.0, lng: 119.4 } },
        onProgress,
      );

      // A zero denominator must not divide by zero: the tile share is complete
      // by definition, so the bar starts at the layer range instead of 0.
      expect(onProgress.mock.calls.map(call => call[0])).toEqual([70, 90]);
      expect(renderTileLayer).not.toHaveBeenCalled();
    });

    it("excludes a tile layer with no visible tiles from the denominator", async () => {
      bigCenter();
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      stubCanvas();
      const emptyLayer = makeTileLayer({ _url: "empty" });
      const realLayer = makeTileLayer({ _url: "real" });
      vi.spyOn(renderer, "calcTiles").mockImplementation((tile: any) =>
        tile.urlTemplate === "empty" ? [] : tilesNearCenter(CONST.TILE_CONCURRENCY),
      );
      stubBitmaps();
      const renderTileLayer = vi.spyOn(renderer, "renderTileLayer");
      renderer.map.foliplus = {
        layerApi: withApi([
          { id: "empty", visible: true, layer: emptyLayer },
          { id: "real", visible: true, layer: realLayer },
        ]),
      };

      const onProgress = vi.fn();
      await runRender(onProgress);

      const got = onProgress.mock.calls.map(call => call[0]);
      // The empty layer is dropped before the sum, so the denominator is the real
      // layer's tiles only — without that the bar could never reach the top of
      // the tile range, since the empty layer contributes no draws to the total.
      expect(got[got.length - 1]).toBe(70);
      expect(got).toEqual([...got].sort((a, b) => a - b));
      // renderTileLayer is entered only for the layer that has tiles.
      expect(renderTileLayer.mock.calls.map(c => c[1])).toHaveLength(1);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it("reports the layer range instead of tiles when no tile layers are visible", async () => {
      bigCenter();
      stubCanvas();
      const renderTileLayer = vi.spyOn(renderer, "renderTileLayer");
      const calcTiles = vi.spyOn(renderer, "calcTiles");
      // A vector layer, not a TileLayer instance: a makeTileLayer() fixture would
      // pass the `instanceof L.TileLayer` gate and be sized as a tile layer.
      renderer.map.foliplus = {
        layerApi: withApi([{ id: "vec", visible: true, layer: { options: {} } }]),
      };

      const onProgress = vi.fn();
      await runRender(onProgress);

      // No visible tile layer: the tile range is handed straight to the caller
      // rather than reported as 0/0, and the single vector layer consumes the
      // layer range to reach 90.
      expect(calcTiles).not.toHaveBeenCalled();
      expect(renderTileLayer).not.toHaveBeenCalled();
      expect(onProgress.mock.calls.map(call => call[0])).toEqual([70, 90]);
    });

    it("records failing tiles end-to-end and resets stats between renders", async () => {
      bigCenter();
      // Every tile of the single visible layer fails: the CORS-blocked profile
      // through the real render() → renderTileLayer pipeline.
      vi.mocked(UTIL.loadImageBitmap).mockResolvedValue(null);
      stubCanvas();
      const layer = makeTileLayer();
      vi.spyOn(renderer, "calcTiles").mockReturnValue(
        tilesNearCenter(CONST.TILE_CONCURRENCY),
      );
      renderer.map.foliplus = {
        layerApi: withApi([{ id: "a", visible: true, layer }]),
      };

      await runRender(() => {});
      expect(renderer.tileFailures).toEqual([
        { total: CONST.TILE_CONCURRENCY, failed: CONST.TILE_CONCURRENCY },
      ]);
      expect(renderer.tileFailures.some(isCorsBlocked)).toBe(true);

      // A second render starts from a clean slate — the previous export's
      // failures must not be carried into the next one.
      await runRender(() => {});
      expect(renderer.tileFailures).toEqual([
        { total: CONST.TILE_CONCURRENCY, failed: CONST.TILE_CONCURRENCY },
      ]);
      expect(renderer.tileFailures).toHaveLength(1);
    });

    it("skips a layer when LayerControl's intent says hidden", async () => {
      // getVisibilityVerdict().intentVisible returns false even though the layer
      // is still on the map — the layer should be skipped, no tiles drawn.
      bigCenter();
      stubCanvas();
      const hidden = makeTileLayer();
      const calcTiles = vi.spyOn(renderer, "calcTiles");
      renderer.map.foliplus = {
        layerApi: {
          layers: [{ id: "hidden", layer: hidden }],
          layerIds: ["hidden"],
          getLayerPanes: () => [],
          getExportFacts: () => null,
          getVisibilityVerdict: () => ({
            visible: true,
            intentVisible: false,
            reason: null,
          }),
        },
      };
      const renderTileLayer = vi.spyOn(renderer, "renderTileLayer");
      await runRender(vi.fn());
      expect(calcTiles).not.toHaveBeenCalled();
      expect(renderTileLayer).not.toHaveBeenCalled();
    });

    it("renders a tile layer when no LayerControl is present (fallback to true)", async () => {
      // No LayerControl on the map → getVisibilityVerdict answers null → the
      // `?? true` fallback applies, so a tile layer with a URL is sized and
      // handed to renderTileLayer.
      bigCenter();
      stubCanvas();
      stubBitmaps();
      const layer = makeTileLayer();
      const calcTiles = vi
        .spyOn(renderer, "calcTiles")
        .mockReturnValue(tilesNearCenter(CONST.TILE_CONCURRENCY));
      renderer.map.foliplus = {
        layerApi: {
          layers: [{ id: "tile", layer }],
          getLayerPanes: () => [],
          getVisibilityVerdict: () => null,
          layerIds: ["tile"],
          getExportFacts: () => ({
            id: "tile",
            kind: "tile",
            panes: [],
            shadowPanes: [],
            canvasPane: null,
            tile: { urlTemplate: layer._url, tileSize: 256, subdomains: "abc" },
          }),
        },
      };
      const renderTileLayer = vi.spyOn(renderer, "renderTileLayer");
      await runRender(vi.fn());
      expect(calcTiles).toHaveBeenCalledTimes(1);
      expect(calcTiles.mock.calls[0][0].urlTemplate).toBe(layer._url);
      expect(renderTileLayer).toHaveBeenCalled();
    });
  });

  describe("tile fallbacks", () => {
    it("calcTiles returns empty URLs when a tile fact carries no urlTemplate", async () => {
      // The facts producer only emits a tile fact with a URL, but calcTiles is a
      // pure expansion and must not choke on an empty template: it produces the
      // empty-string URL the tile build documents as its fallback.
      const tile = {
        urlTemplate: "",
        tileSize: 256,
        subdomains: "abc",
      };
      const tiles = makeRenderer().calcTiles(
        tile,
        { nw: { lat: 26.1, lng: 119.2 }, se: { lat: 26.0, lng: 119.4 } },
        2,
        1,
      );

      expect(tiles).toHaveLength(1);
      expect(tiles[0].url).toBe("");
      // No retina placeholder in the empty template means no fallback URL is
      // recorded either — a fallback that only exists to differ from the
      // primary would otherwise be a duplicate.
      expect(tiles[0]).not.toHaveProperty("fallback");
    });

    it("tilePositions falls back to L.CRS.EPSG3857 when map.options.crs is undefined", async () => {
      // Some callers construct the renderer with a map whose options object has
      // no crs field at all (rather than an explicit crs). The fallback must
      // kick in — a hard-coded EPSG3857 reference would not be observable as
      // distinct, so spy on L.CRS.EPSG3857 and assert it is the crs that
      // actually performed the projection.
      const epsg = {
        ...makeEPSG3857Mock(),
        latLngToPoint: vi.fn().mockReturnValue({ x: 256, y: 256 }),
      };
      Object.assign(L.CRS, { EPSG3857: epsg });
      const map = {
        options: {},
        getZoom: () => 2,
        getCenter: () => ({ lat: 26.08, lng: 119.3 }),
        getContainer: () => document.createElement("div"),
        foliplus: { layerApi: withApi([]) },
      };

      const rc = makeRC(4096, 4096);
      const tiles = withPixels(tilesNearCenter(CONST.TILE_CONCURRENCY));
      const out = new ExportRenderer(map).tilePositions(rc, tiles);

      expect(epsg.latLngToPoint).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
      );
      expect(out).toHaveLength(tiles.length);
    });
  });

  //===========================================================================
  //  marker.ts renderRemaining SVG branch — zero-bbox fallback (width || 24,
  //  height || 24) and the colorParent conditional (with vs without a parent).
  //  Both branches sit inside the inline-SVG path, so exercise them by letting
  //  renderRemaining reach the SVG element and capturing the serialized XML
  //  that feeds loadImage; the width/height attributes on the clone reflect
  //  which side of each `||` was taken.
  //===========================================================================
});
