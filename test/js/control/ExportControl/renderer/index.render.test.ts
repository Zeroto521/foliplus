// test/js/control/ExportControl/renderer/index.render — the pass-routing half of the export walk.
//
// Canvas-creation guards, the layer pass routing (canvas / pane / marker),
// the marker pass wrappers, FontAwesome glyph decoding and the inline-SVG
// fallbacks. Split from index.test.ts by aspect; the preamble is the module's
// own setup (real Leaflet, ExportControl CONFIG, hoisted bitmap factory),
// shared by the three aspect files.
import {
  captureSources,
  installTileGlobals,
  makeEPSG3857Mock,
  makeMockCtx,
  makeRC,
  makeRenderer,
  makeTileLayer,
  pinBox,
  withApi,
} from "./fixture.js";
import L from "leaflet";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as CONST from "#control/ExportControl/const.js";
import * as CANVAS from "#control/ExportControl/renderer/canvas.js";
import { ExportRenderer } from "#control/ExportControl/renderer/index.js";
import * as MARKER from "#control/ExportControl/renderer/marker.js";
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

// ── Pass-routing sections ─────────────────────────────────────────────
describe("ExportRenderer — render passes", () => {
  // Tile geometry: a Web-Mercator CRS stub and a TileLayer stand-in, so
  // tilePositions can run without a browser map.
  beforeEach(installTileGlobals);

  describe("ExportRenderer.render — canvas creation", () => {
    let renderer: ExportRenderer;
    let container: HTMLDivElement;
    beforeEach(() => {
      container = document.createElement("div");
      container.id = "test";
      container.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: 800,
          height: 600,
          right: 800,
          bottom: 600,
        }) as DOMRect;
      const map = {
        options: { crs: makeEPSG3857Mock() },
        getContainer: () => container,
        foliplus: {
          layerApi: {
            layers: [],
            getLayerPanes: () => [],
            layerIds: [],
            getExportFacts: () => null,
          },
        },
      };
      renderer = new ExportRenderer(map);
    });

    it("throws when scaled width < 1", async () => {
      await expect(
        renderer.render(
          { left: 0, top: 0, width: 0, height: 100 },
          1,
          undefined,
          undefined,
        ),
      ).rejects.toThrow();
    });

    it("throws when scaled height < 1", async () => {
      await expect(
        renderer.render(
          { left: 0, top: 0, width: 100, height: 0 },
          1,
          undefined,
          undefined,
        ),
      ).rejects.toThrow();
    });

    it("succeeds with a valid rect and scale (no layers)", async () => {
      const canvas = await renderer.render(
        { left: 0, top: 0, width: 200, height: 150 },
        1,
        undefined,
        undefined,
      );
      expect(canvas).toBeInstanceOf(HTMLCanvasElement);
      expect(canvas.width).toBe(200);
      expect(canvas.height).toBe(150);
    });

    it("rounds scaled dimensions to integers", async () => {
      const canvas = await renderer.render(
        { left: 0, top: 0, width: 100.4, height: 80.9 },
        2,
        undefined,
        undefined,
      );
      // 100.4 * 2 = 200.8 → 201; 80.9 * 2 = 161.8 → 162
      expect(canvas.width).toBe(201);
      expect(canvas.height).toBe(162);
    });

    it("does not iterate layers when layerIds is empty", async () => {
      const map = {
        options: { crs: makeEPSG3857Mock() },
        getContainer: () => container,
        foliplus: {
          layerApi: {
            layerIds: [],
            getLayerPanes: () => [],
            getExportFacts: () => null,
          },
        },
      };
      const r = new ExportRenderer(map);
      const canvas = await r.render(
        { left: 0, top: 0, width: 100, height: 100 },
        1,
        undefined,
        undefined,
      );
      expect(canvas).toBeInstanceOf(HTMLCanvasElement);
    });
  });
  //===========================================================================
  //  ExportRenderer.renderTileLayer — onProgress callback.
  //  The renderer reports a percentage after each tile batch; it does not
  // interpret or format the value, so no locale dependency lands here.
  //===========================================================================

  describe("ExportRenderer.render — layer pass routing", () => {
    let savedMapDesc: PropertyDescriptor | undefined;
    let savedLDesc: PropertyDescriptor | undefined;

    beforeEach(() => {
      // render() reads the module-scoped IIFE free variables `map` and `L`.
      // Retargeting them gives this block a renderer whose own map is also the
      // module map, so calcTiles runs unstubbed and the sizing pass works.
      const container = document.createElement("div");
      container.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: 1000,
          height: 1000,
          right: 1000,
          bottom: 1000,
        }) as DOMRect;
      const map: any = {
        options: { crs: makeEPSG3857Mock() },
        getContainer: () => container,
        getZoom: () => 2,
        getCenter: () => ({ lat: 26.08, lng: 119.3 }),
        foliplus: { layerApi: withApi([]) },
      };
      // findLayer's internal handle: resolve an exported id through the same
      // registry list the API hands the renderer.
      map._layers = new Proxy({} as Record<string, unknown>, {
        get: (target: Record<string, unknown>, id: string) =>
          target[id] ??
          map.foliplus?.layerApi?.layers?.find(
            (e: { id?: string; layer?: unknown }) => e.id === id,
          )?.layer,
      });
      savedMapDesc = Object.getOwnPropertyDescriptor(globalThis, "map");
      savedLDesc = Object.getOwnPropertyDescriptor(globalThis, "L");
      Object.defineProperty(globalThis, "map", {
        configurable: true,
        writable: true,
        value: map,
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

    const runRender = (onProgress: (percent: number) => void) =>
      new ExportRenderer((globalThis as { map: L.Map }).map).render(
        { left: 0, top: 0, width: 1000, height: 1000 },
        1,
        undefined,
        { nw: { lat: 26.1, lng: 119.2 }, se: { lat: 26.0, lng: 119.4 } },
        onProgress,
      );

    it("runs the canvas, pane and marker passes for their layer entries", async () => {
      // LayerApi order is top-to-bottom (registry index 0 is the topmost), so
      // the paint order is vector -> tile -> canvas. The layer range therefore
      // advances before the tile range here, and the max-monotonic bar keeps
      // only the later value: a tile layer that is not at the bottom can have
      // its share masked. Each entry is asserted through the pass it exercises,
      // so the routing itself is what the test pins down.
      // render() builds its own canvas; point its getContext at a real no-op ctx
      // so the draw passes complete in jsdom.
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
        makeMockCtx(),
      );
      const canvasLayer = document.createElement("canvas");
      canvasLayer.toDataURL = () => "data:image/png;base64,AAEC";
      vi.spyOn(UTIL, "loadImage").mockResolvedValue(document.createElement("img"));
      canvasLayer.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: 200,
          height: 200,
          right: 200,
          bottom: 200,
        }) as DOMRect;

      const paneSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      paneSvg.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: 100,
          height: 100,
          right: 100,
          bottom: 100,
        }) as DOMRect;
      paneSvg.appendChild(
        document.createElementNS("http://www.w3.org/2000/svg", "circle"),
      );
      const roots = document.createElement("div");
      roots.appendChild(paneSvg);

      const vector = { options: {} };
      const getLayerPanes = vi.fn(() => ["vector-pane"]);
      const map = (globalThis as { map: L.Map }).map;
      Object.assign(map.foliplus!, {
        layerApi: withApi(
          [
            { id: "canvas", visible: true, canvas: canvasLayer },
            { id: "tile", visible: true, layer: makeTileLayer() },
            { id: "vector", visible: true, layer: vector },
          ],
          getLayerPanes,
        ),
      });
      const canvasPane = document.createElement("div");
      canvasPane.appendChild(canvasLayer);
      Object.assign(map, {
        getPane: (name: string) =>
          name === "vector-pane" ? roots : name === "canvas-canvas" ? canvasPane : null,
      });

      // Prototype spies so the calls survive the instance being built per test,
      // and so the tile passes can be stubbed without re-implementing them.
      const proto = ExportRenderer.prototype;
      type SpyName =
        | "renderCanvasElement"
        | "renderPaneSVG"
        | "renderPaneCanvas"
        | "renderTileLayer"
        | "calcTiles"
        | "tilePositions"
        | "collectPaneRoots"
        | "renderMarkers"
        | "renderFontAwesome"
        | "renderTextLabels"
        | "renderRemaining";
      const spy = <K extends SpyName>(name: K) => vi.spyOn(proto, name);
      const canvas = spy("renderCanvasElement");
      const paneSVG = spy("renderPaneSVG");
      const paneCanvas = spy("renderPaneCanvas");
      const tileLayer = spy("renderTileLayer");
      // A one-tile fixture would make the batch assertions vacuous: stub the
      // tile extent and the viewport filter so the tile layer draws four.
      const calcTiles = spy("calcTiles");
      calcTiles.mockReturnValue(
        Array.from({ length: 4 }, (_, i) => ({
          x: i,
          y: 0,
          z: 2,
          url: "https://tile.example.com/2/0/0.png",
          left: i * 256,
          top: 0,
          size: 256,
        })),
      );
      const tilePositions = spy("tilePositions");
      tilePositions.mockImplementation((_rc, tiles) => tiles);
      // The draw pass reports one step per batch, so the callback is what puts a
      // number on the bar at all.
      const onProgress = vi.fn();
      // tile.ts reports the CUMULATIVE tiles drawn, so the renderer must add
      // the per-batch delta. A one-tile fixture would make this vacuous.
      let tileCount = 0;
      tileLayer.mockImplementation(async (_rc, tiles, _opacity, cb) => {
        expect(tiles.length).toBeGreaterThan(2);
        tileCount = tiles.length;
        const expected = (k: number) => Math.round((70 * k) / tileCount);
        cb?.(1);
        expect(onProgress.mock.calls.at(-1)?.[0]).toBe(expected(1));
        cb?.(2);
        expect(onProgress.mock.calls.at(-1)?.[0]).toBe(expected(2));
        cb?.(tileCount);
      });
      const markers = spy("collectPaneRoots");
      // render() reads the sweep's return value to decide whether the marker
      // passes run, so an empty stub keeps them out of this test's scope.
      markers.mockReturnValue([]);
      const markerPasses = spy("renderMarkers");
      const iconPasses = spy("renderFontAwesome");
      const textPasses = spy("renderTextLabels");
      const remainingPasses = spy("renderRemaining");

      await runRender(onProgress);

      expect(canvas).toHaveBeenCalledWith(expect.anything(), canvasLayer);
      expect(paneSVG).toHaveBeenCalledWith(expect.anything(), roots);
      expect(paneCanvas).toHaveBeenCalledWith(expect.anything(), roots);
      // The pane source moved to the one export snapshot read; the sweep
      // assertion below still proves the resolved panes.
      expect(markers).toHaveBeenCalled();
      // The sweep runs over the resolved content panes, not the raw API list.
      expect(markers).toHaveBeenCalledWith(["vector-pane"]);
      expect(markerPasses).not.toHaveBeenCalled();
      expect(iconPasses).not.toHaveBeenCalled();
      expect(textPasses).not.toHaveBeenCalled();
      expect(remainingPasses).not.toHaveBeenCalled();
      // The tile pass runs in the middle and completes the tile share, which
      // is reported with the layer fraction reached so far (one of two
      // entries): 80. The canvas entry then takes the bar to 90. The vector
      // entry is drawn first, but while tiles are loading the bar stays in the
      // tile range, so nothing is reported before that.
      expect(tileLayer).toHaveBeenCalled();
      const progress = onProgress.mock.calls.map(call => call[0]);
      // Each batch advances the tile share by its own delta; a cumulative add
      // reports 70 * (1 + 2) / n after the second batch and this exact
      // sequence fails. The tile share completes at 80 (the vector entry is
      // already drawn), then the canvas entry takes the bar to 90.
      expect(progress).toEqual([
        Math.round(70 / tileCount),
        Math.round((70 * 2) / tileCount),
        80,
        90,
      ]);
    });

    it("enters the layer range when a tile permanently fails", async () => {
      // A tile that never loads still ends its attempt: the pass is over, so
      // its share must complete instead of pinning the bar in the tile range.
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
        makeMockCtx(),
      );
      const canvasLayer = document.createElement("canvas");
      canvasLayer.toDataURL = () => "data:image/png;base64,AAEC";
      vi.spyOn(UTIL, "loadImage").mockResolvedValue(document.createElement("img"));
      canvasLayer.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: 200,
          height: 200,
          right: 200,
          bottom: 200,
        }) as DOMRect;
      const paneSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      paneSvg.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: 100,
          height: 100,
          right: 100,
          bottom: 100,
        }) as DOMRect;
      paneSvg.appendChild(
        document.createElementNS("http://www.w3.org/2000/svg", "circle"),
      );
      const roots = document.createElement("div");
      roots.appendChild(paneSvg);
      const vector = { options: {} };
      const map = (globalThis as { map: L.Map }).map;
      Object.assign(map.foliplus!, {
        layerApi: withApi(
          [
            { id: "canvas", visible: true, canvas: canvasLayer },
            { id: "tile", visible: true, layer: makeTileLayer() },
            { id: "vector", visible: true, layer: vector },
          ],
          () => ["vector-pane"],
        ),
      });
      const canvasPane = document.createElement("div");
      canvasPane.appendChild(canvasLayer);
      Object.assign(map, {
        getPane: (name: string) =>
          name === "vector-pane" ? roots : name === "canvas-canvas" ? canvasPane : null,
      });
      const proto = ExportRenderer.prototype;
      const tileLayer = vi.spyOn(proto, "renderTileLayer");
      tileLayer.mockImplementation(async (_rc, tiles, _opacity, cb) => {
        cb?.(tiles.length - 1); // one tile can never be drawn
      });
      vi.spyOn(proto, "collectPaneRoots").mockReturnValue([]);

      const onProgress = vi.fn();
      await runRender(onProgress);

      const reported = onProgress.mock.calls.map(call => call[0]);
      // The tile share completes because the pass finished, then the layer
      // share closes the bar at 90. Before the fix the last value stayed < 70.
      expect(reported).toContain(80);
      expect(reported[reported.length - 1]).toBe(90);
    });

    it("renders a layer's label labels right after its content", async () => {
      // Each layer's label canvas mounts in its own pane (map.createPane), a
      // sibling of the content panes the walk visits. render() draws it right
      // after the layer's content — before the next layer up covers it — so the
      // exported stack order matches the map's.
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
        makeMockCtx(),
      );
      const map = (globalThis as { map: L.Map }).map;
      const labelPane = document.createElement("div");
      labelPane.className = "foliplus-label-pane";
      const annCanvas = document.createElement("canvas");
      annCanvas.className = "foliplus-label-canvas";
      labelPane.appendChild(annCanvas);
      Object.assign(map, {
        getPane: (name: string) =>
          name === `${CONST.LABEL_PANE_PREFIX}vec` ? labelPane : null,
      });
      Object.assign(map.foliplus!, {
        layerApi: withApi([{ id: "vec", visible: true, layer: { options: {} } }]),
      });

      // The label pass no longer reads the live canvas at pass time: render()
      // snapshots the pane's canvases at export start and draws the frozen pixels
      // after the layer's content. Spy on the canvas module to assert both halves.
      // The pane holds one canvas, so the snapshot returns one entry.
      const snap = vi.spyOn(CANVAS, "snapshotPaneCanvases").mockReturnValue({
        snaps: [
          {
            dataUrl: "data:image/png;base64,PAINTED",
            dx: 0,
            dy: 0,
            dw: 80,
            dh: 40,
            opacity: 1,
          },
        ],
        held: 1,
      });
      const draw = vi.spyOn(CANVAS, "renderCanvasSnapshot").mockResolvedValue();

      await runRender(vi.fn());

      // The pane is snapshotted once, with the label selector, at export
      // start (before the first await), right after the layer's content walk.
      expect(snap).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        labelPane,
        CONST.SEL.LABEL_CANVAS,
      );
      // And the frozen pixels are drawn in the label pass.
      expect(draw).toHaveBeenCalled();
    });

    it("draws a layer's label labels from a snapshot taken at export start, not the live canvas", async () => {
      // Negative control for the silent-loss race: between render()'s synchronous
      // snapshot (before the first await) and the label pass there is an async
      // window (the tile wait and the waitForFrame). If an label refresh
      // clears the label canvas in that window, the export must still draw the
      // pixels the user saw when they pressed Export — the snapshot — and not
      // the cleared canvas. Before the fix the label pass re-reads the live
      // canvas via toDataURL at pass time, so it draws the cleared pixels.
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
        makeMockCtx(),
      );
      const map = (globalThis as { map: L.Map }).map;
      // The SEL.LABEL_CANVAS selector is ".leaflet-map-pane canvas.foliplus-label-canvas",
      // so the label pane must sit inside a .leaflet-map-pane ancestor to match.
      const mapPane = document.createElement("div");
      mapPane.className = "leaflet-map-pane";
      const labelPane = document.createElement("div");
      labelPane.className = "foliplus-label-pane";
      mapPane.appendChild(labelPane);
      const annCanvas = document.createElement("canvas");
      annCanvas.className = "foliplus-label-canvas";
      labelPane.appendChild(annCanvas);
      Object.assign(map, {
        getPane: (name: string) =>
          name === `${CONST.LABEL_PANE_PREFIX}vec` ? labelPane : null,
      });
      Object.assign(map.foliplus!, {
        layerApi: withApi([{ id: "vec", visible: true, layer: { options: {} } }]),
      });

      // The label canvas reports PAINTED pixels at export start.
      const PAINTED = "data:image/png;base64,PAINTED";
      const CLEARED = "data:image/png;base64,CLEARED";
      let current = PAINTED;
      annCanvas.toDataURL = () => current;
      // Label geometry inside the crop.
      annCanvas.getBoundingClientRect = () =>
        ({
          left: 100,
          top: 100,
          width: 80,
          height: 40,
          right: 180,
          bottom: 140,
        }) as DOMRect;

      // Capture what the label pass asked the image loader for.
      const loaded: string[] = [];
      vi.spyOn(UTIL, "loadImage").mockImplementation((src: string) => {
        loaded.push(src);
        return Promise.resolve(Object.assign(document.createElement("img"), { src }));
      });

      // Inject an label refresh at the waitForFrame point — after the snapshot,
      // before the label pass: the canvas is cleared in exactly the async window
      // that used to lose the labels silently.
      vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation(cb => {
        // Clear the label canvas (simulate refresh) before the frame resolves.
        current = CLEARED;
        cb(0);
        return 0;
      });

      await runRender(vi.fn());

      // The export must have drawn the PAINTED snapshot, not the CLEARED live
      // canvas. On the old (gamma-only) code this reads the live canvas at pass
      // time and draws CLEARED — the assertion fails (red), proving the race.
      expect(loaded).toContain(PAINTED);
      expect(loaded).not.toContain(CLEARED);
    });

    it("snapshots the label pane at the enlarged geometry when the map was grown before the export", async () => {
      // Design test-plan item 4 (enlarged path): the map container is grown and
      // setView happens before the export, so the crop is larger than the
      // default 1000x1000. The snapshot must be taken with the CURRENT (enlarged)
      // geometry, not a stale one captured earlier — otherwise labels in the
      // grown band would fall outside the crop and be dropped.
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
        makeMockCtx(),
      );
      const map = (globalThis as { map: L.Map }).map;
      const labelPane = document.createElement("div");
      labelPane.className = "foliplus-label-pane";
      const annCanvas = document.createElement("canvas");
      annCanvas.className = "foliplus-label-canvas";
      // The label sits in the grown band: beyond the old 1000x1000 crop.
      pinBox(annCanvas, 1200, 1200, 80, 40);
      labelPane.appendChild(annCanvas);
      Object.assign(map, {
        getPane: (name: string) =>
          name === `${CONST.LABEL_PANE_PREFIX}vec` ? labelPane : null,
      });
      Object.assign(map.foliplus!, {
        layerApi: withApi([{ id: "vec", visible: true, layer: { options: {} } }]),
      });
      // Grow the container before the export (the enlarge+setView path).
      const container = map.getContainer();
      container.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: 2000,
          height: 2000,
          right: 2000,
          bottom: 2000,
        }) as DOMRect;
      const renderer = new ExportRenderer(map);

      const snap = vi.spyOn(CANVAS, "snapshotPaneCanvases").mockReturnValue({
        snaps: [
          {
            dataUrl: "data:image/png;base64,PAINTED",
            dx: 1200,
            dy: 1200,
            dw: 80,
            dh: 40,
            opacity: 1,
          },
        ],
        held: 1,
      });
      const draw = vi.spyOn(CANVAS, "renderCanvasSnapshot").mockResolvedValue();

      await renderer.render(
        { left: 0, top: 0, width: 2000, height: 2000 },
        1,
        undefined,
        { nw: { lat: 26.1, lng: 119.2 }, se: { lat: 26.0, lng: 119.4 } },
        vi.fn(),
      );

      // The snapshot was taken at the enlarged crop and its geometry is what the
      // label pass draws (the frozen dx/dy from the enlarged rect).
      expect(snap).toHaveBeenCalled();
      expect(draw).toHaveBeenCalled();
      expect(draw.mock.calls[0][1]).toMatchObject({ dx: 1200, dy: 1200 });
    });

    it("runs the four marker passes when the layer's panes hold markers", async () => {
      // The pane passes do not own marker DOM: the sweep strips canvas and svg
      // from the pane and the four marker passes draw whatever is left.
      // Leaving it empty would silently skip all four, so the assertion is that
      // the panes are scanned and the markers survive the sweep.
      const paneSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      paneSvg.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: 100,
          height: 100,
          right: 100,
          bottom: 100,
        }) as DOMRect;
      paneSvg.appendChild(
        document.createElementNS("http://www.w3.org/2000/svg", "circle"),
      );
      const markerEl = document.createElement("img");
      markerEl.src = "data:image/png;base64,AAAA";
      const roots = document.createElement("div");
      roots.appendChild(paneSvg);
      roots.appendChild(markerEl);
      // The sweep strips svg by namespace; the opt-out is a second, independent
      // exclusion carrier, so the root must stay out whichever path runs.
      paneSvg.setAttribute("data-foliplus-export", "exclude");

      const vector = { options: {} };
      const map = (globalThis as { map: L.Map }).map;
      Object.assign(map.foliplus!, {
        layerApi: withApi([{ id: "vec", visible: true, layer: vector }], () => [
          "vector-pane",
        ]),
      });
      // Only the layer's content pane is `roots`; label panes and everything
      // else are absent, so the label snapshot sees no pane and reports nothing.
      Object.assign(map, {
        getPane: (name: string) => (name === "vector-pane" ? roots : null),
      });

      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
        makeMockCtx(),
      );

      const proto = ExportRenderer.prototype;
      // The real sweep is used on purpose: it is the filter that decides these
      // passes run at all.  Everything it feeds is stubbed, so the panes are
      // scanned without fetching or drawing in jsdom.
      vi.spyOn(proto, "renderPaneSVG").mockResolvedValue(undefined);
      vi.spyOn(proto, "renderPaneCanvas").mockResolvedValue(0);
      const markers = vi.spyOn(proto, "collectPaneRoots");
      const markerPasses = vi.spyOn(proto, "renderMarkers").mockResolvedValue([]);
      const iconPasses = vi.spyOn(proto, "renderFontAwesome").mockResolvedValue();
      const textPasses = vi.spyOn(proto, "renderTextLabels").mockResolvedValue();
      const remainingPasses = vi.spyOn(proto, "renderRemaining").mockResolvedValue();

      const onProgress = vi.fn();
      await runRender(onProgress);

      expect(markerPasses).toHaveBeenCalledTimes(1);
      expect(iconPasses).toHaveBeenCalledTimes(1);
      expect(textPasses).toHaveBeenCalledTimes(1);
      expect(remainingPasses).toHaveBeenCalledTimes(1);
      // Same single argument across the chain: the roots the sweep produced.
      const rootsArg: HTMLElement[] = markerPasses.mock.calls[0][1] as HTMLElement[];
      expect(rootsArg).toHaveLength(1);
      expect(rootsArg[0]).toBe(markerEl);
      expect(iconPasses.mock.calls[0][1]).toBe(rootsArg);
      expect(textPasses.mock.calls[0][1]).toBe(rootsArg);
      expect(remainingPasses.mock.calls[0][1]).toBe(rootsArg);
      // The collected element is the one that is NOT the svg pane: the sweep
      // skipped the svg even though it sits first in the pane. The shadow sweep
      // runs first and finds nothing here, so the marker sweep is the last call.
      expect(markers.mock.results.at(-1)!.value).toHaveLength(1);
      // No tile layer, so the range opens at 70 and the one entry closes it.
      expect(onProgress.mock.calls.map(call => call[0])).toEqual([70, 90]);
    });

    it("counts a missing pane as drawn and keeps reporting progress", async () => {
      // map.getPane can return null for a pane name the API still reports, so the
      // guard skips the pane passes — but the layer still consumes its unit of
      // the layer range, otherwise the bar stops short of the top.
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
        makeMockCtx(),
      );
      const vector = { options: {} };
      const map = (globalThis as { map: L.Map }).map;
      Object.assign(map.foliplus!, {
        layerApi: withApi([{ id: "vec", visible: true, layer: vector }], () => [
          "gone-pane",
        ]),
      });
      Object.assign(map, { getPane: () => undefined });

      const proto = ExportRenderer.prototype;
      const paneSVG = vi.spyOn(proto, "renderPaneSVG");
      const paneCanvas = vi.spyOn(proto, "renderPaneCanvas");
      const markers = vi.spyOn(proto, "collectPaneRoots");
      vi.spyOn(proto, "renderTileLayer").mockResolvedValue(undefined);

      const onProgress = vi.fn();
      await runRender(onProgress);

      expect(paneSVG).not.toHaveBeenCalled();
      expect(paneCanvas).not.toHaveBeenCalled();
      expect(markers).toHaveBeenCalledWith(["gone-pane"]);
      // No visible tile layer: 70 opens the layer range, and the single entry
      // closes it at 90 even though its pane was missing.
      expect(onProgress.mock.calls.map(call => call[0])).toEqual([70, 90]);
    });

    it("resolves each entry once and draws the carrier it snapshotted", async () => {
      // The export resolves its layer list once, when it starts, and every pass
      // reads that record. This entry tears itself down as soon as it is read:
      // re-resolving later (the old tile/filter/loop reads) dropped it from the
      // image without a word. The snapshot's carrier is what gets drawn.
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
        makeMockCtx(),
      );
      const fakeLayer = { options: {} };
      let reads = 0;
      const map = (globalThis as { map: L.Map }).map;
      const previous = map.foliplus;
      const previousGetPane = map.getPane;
      const previousLayers = map._layers;
      try {
        Object.assign(map, { getPane: () => undefined });
        // The internal shadow handle resolves the same carrier without
        // re-reading the live entry: the entry is torn down after one read.
        map._layers = { torn: fakeLayer };
        Object.assign(map.foliplus!, {
          layerApi: withApi([
            {
              id: "torn",
              visible: true,
              get layer() {
                reads++;
                return reads === 1 ? fakeLayer : null;
              },
            },
          ]),
        });

        const proto = ExportRenderer.prototype;
        const panes = vi.spyOn(proto, "resolveExportPanes").mockReturnValue([]);
        vi.spyOn(proto, "renderTileLayer").mockResolvedValue(undefined);

        const onProgress = vi.fn();
        await runRender(onProgress);

        // One resolution, at the snapshot; nothing re-reads the live entry.
        expect(reads).toBe(1);
        // The snapshotted carrier is the one the layer pass walks, and the single
        // unit still closes the range.
        expect(panes).toHaveBeenCalledWith(
          fakeLayer,
          expect.anything(),
          expect.anything(),
        );
        expect(onProgress.mock.calls.map(call => call[0])).toEqual([70, 90]);
      } finally {
        map.foliplus = previous;
        map.getPane = previousGetPane;
        map._layers = previousLayers;
      }
    });

    it("reports label canvases it saw but could not serialize, once, by id", async () => {
      // A label pane that holds a canvas the snapshot could not serialize (here
      // toDataURL throws) is a real loss: the user saw labels that the export
      // will not carry. The export used to omit them silently; one aggregated
      // line names them all. A pane that declares labels but never had a canvas
      // (labels off) is NOT a loss — see the next test.
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
        makeMockCtx(),
      );
      const map = (globalThis as { map: L.Map }).map;
      const previous = map.foliplus;
      const previousGetPane = map.getPane;
      try {
        const mapPane = document.createElement("div");
        mapPane.className = "leaflet-map-pane";
        const labelPane = document.createElement("div");
        labelPane.className = "foliplus-label-pane";
        mapPane.appendChild(labelPane);
        // One canvas that the snapshot walks but whose serialization fails.
        const annCanvas = document.createElement("canvas");
        annCanvas.className = "foliplus-label-canvas";
        annCanvas.getBoundingClientRect = () =>
          ({
            left: 0,
            top: 0,
            width: 80,
            height: 40,
            right: 80,
            bottom: 40,
          }) as DOMRect;
        annCanvas.toDataURL = () => {
          throw new Error("boom");
        };
        labelPane.appendChild(annCanvas);
        Object.assign(map, {
          getPane: (name: string) =>
            name.startsWith(CONST.LABEL_PANE_PREFIX) ? labelPane : null,
        });
        Object.assign(map.foliplus!, {
          layerApi: withApi([
            { id: "first", visible: true, layer: { options: {} } },
            { id: "second", visible: true, layer: { options: {} } },
          ]),
        });

        const proto = ExportRenderer.prototype;
        vi.spyOn(proto, "resolveExportPanes").mockReturnValue([]);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

        await runRender(vi.fn());

        const lines = warn.mock.calls
          .map(call => String(call[0]))
          .filter(line => line.includes("label canvas missing"));
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain("first");
        expect(lines[0]).toContain("second");
      } finally {
        map.foliplus = previous;
        map.getPane = previousGetPane;
      }
    });

    it("does not report a label pane that declares labels but holds no canvas", async () => {
      // A layer with the label capability but labels off (show=false) has a pane
      // but no canvas. That is "no labels in this export", not a loss: reporting
      // it would warn on every such export. The loss criterion is held >
      // snaps.length, and an empty pane holds 0 canvases.
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
        makeMockCtx(),
      );
      const map = (globalThis as { map: L.Map }).map;
      const previous = map.foliplus;
      const previousGetPane = map.getPane;
      try {
        const labelPane = document.createElement("div");
        labelPane.className = "foliplus-label-pane";
        Object.assign(map, {
          getPane: (name: string) =>
            name.startsWith(CONST.LABEL_PANE_PREFIX) ? labelPane : null,
        });
        Object.assign(map.foliplus!, {
          layerApi: withApi([{ id: "quiet", visible: true, layer: { options: {} } }]),
        });

        const proto = ExportRenderer.prototype;
        vi.spyOn(proto, "resolveExportPanes").mockReturnValue([]);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

        await runRender(vi.fn());

        const lines = warn.mock.calls
          .map(call => String(call[0]))
          .filter(line => line.includes("label canvas missing"));
        expect(lines).toHaveLength(0);
      } finally {
        map.foliplus = previous;
        map.getPane = previousGetPane;
      }
    });
  });

  describe("ExportRenderer — marker pass wrappers delegate", () => {
    it("calls each marker module function once with the ctx and roots", async () => {
      const renderer = makeRenderer();
      const rc = makeRC(100, 100);
      const roots: HTMLElement[] = [];
      const markers = vi.spyOn(MARKER, "renderMarkers").mockResolvedValue([]);
      const awesome = vi.spyOn(MARKER, "renderFontAwesome").mockResolvedValue();
      const labels = vi.spyOn(MARKER, "renderTextLabels").mockResolvedValue(undefined);
      const remaining = vi.spyOn(MARKER, "renderRemaining").mockResolvedValue();

      const onError = vi.fn();

      await renderer.renderMarkers(rc, roots);
      await renderer.renderFontAwesome(rc, roots);
      await renderer.renderTextLabels(rc, roots);
      await renderer.renderRemaining(rc, roots, onError);

      // Each wrapper is the delegation itself: the module function runs exactly
      // once with the renderer's container, the ctx and the roots.
      for (const spy of [markers, awesome, labels]) {
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy).toHaveBeenCalledWith(expect.anything(), rc, roots);
      }
      // The remaining pass also forwards its load-error reporter.
      expect(remaining).toHaveBeenCalledTimes(1);
      expect(remaining).toHaveBeenCalledWith(expect.anything(), rc, roots, onError);
    });
  });

  describe("ExportRenderer — renderFontAwesome glyph decoding", () => {
    it("decodes the doubled-backslash \\\\fXXXX content form", async () => {
      // FontAwesome's computed ::before content sometimes arrives as the
      // escaped `\\f2b9` form rather than a single `\f2b9`. Both must decode to
      // the same code point, so this pins the second branch.
      const root = document.createElement("div");
      const icon = document.createElement("i");
      root.appendChild(icon);
      document.body.appendChild(root);
      const box = { left: 10, top: 10, width: 20, height: 20 } as DOMRect;
      vi.spyOn(root, "getBoundingClientRect").mockReturnValue({
        ...box,
        right: 30,
        bottom: 30,
        x: 10,
        y: 10,
        toJSON: () => box,
      } as DOMRect);
      vi.spyOn(icon, "getBoundingClientRect").mockReturnValue({
        ...box,
        right: 30,
        bottom: 30,
        x: 10,
        y: 10,
        toJSON: () => box,
      } as DOMRect);
      const computed = {
        content: '"\\\\f2b9"',
        fontWeight: "900",
        fontSize: "14px",
        fontFamily: "FontAwesome",
        color: "#fff",
        opacity: "",
      } as unknown as CSSStyleDeclaration;
      vi.spyOn(window, "getComputedStyle").mockReturnValue(computed);
      const previousFonts = Object.getOwnPropertyDescriptor(document, "fonts");
      Object.defineProperty(document, "fonts", {
        configurable: true,
        value: {
          load: vi.fn().mockResolvedValue([]),
          check: vi.fn().mockReturnValue(true),
          ready: Promise.resolve(),
        },
      });

      const ctx = makeMockCtx();
      const rc = makeRC(100, 100, ctx);
      rc.contRect = { left: 0, top: 0, width: 100, height: 100 } as DOMRect;

      try {
        await makeRenderer().renderFontAwesome(rc, [root]);
        expect(ctx.fillText).toHaveBeenCalledWith(
          "\uf2b9",
          expect.any(Number),
          expect.any(Number),
        );
      } finally {
        root.remove();
        if (previousFonts) Object.defineProperty(document, "fonts", previousFonts);
        else Reflect.deleteProperty(document, "fonts");
      }
    });
  });

  //===========================================================================
  //  tile.ts fallbacks — layerUrl() ?? "" and map.options.crs ?? EPSG3857.
  //  A registry can hold tile entries whose _url was never populated (the basemap
  //  is a var that resolves after the render pass captured its ref), and a
  //  caller can hand a map whose options object has no crs field — both paths
  //  must not throw and must degrade to the documented default.
  //===========================================================================

  describe("renderRemaining — inline SVG fallbacks", () => {
    it("falls back to 24 for a zero-width bbox and inherits the parent's color", async () => {
      // A divIcon SVG with no layout has a zero-size bounding rect; without the
      // `|| 24` fallback the clone would be serialized as width="0" and the
      // exported marker would vanish. When the SVG is nested in a container
      // (the normal divIcon shape), the clone picks up the container's color.
      const ctx = makeMockCtx();
      const renderer = makeRenderer();
      const container = renderer.container;
      pinBox(container, 0, 0, 200, 200);

      const wrapper = document.createElement("div");
      pinBox(wrapper, 0, 0, 24, 24);
      const svg = document.createElementNS(CONST.SVG_NS, "svg");
      pinBox(svg, 0, 0, 0, 0);
      wrapper.appendChild(svg);

      vi.spyOn(window, "getComputedStyle").mockReturnValue({
        color: "rgb(255, 0, 0)",
      } as CSSStyleDeclaration);
      vi.spyOn(UTIL, "loadImage").mockResolvedValue(document.createElement("img"));
      const sources = captureSources();

      await renderer.renderRemaining(makeRC(200, 200, ctx), [wrapper]);

      expect(sources[0]).toContain('width="24"');
      expect(sources[0]).toContain('height="24"');
      expect(sources[0]).toContain('color="rgb(255, 0, 0)"');
    });

    it("omits the color attribute when the svg has no parent and preserves non-zero dimensions", async () => {
      // A root-level SVG (no parent) must not get a color attribute stamped on
      // the clone — the parent is where the color lives, so without it the
      // clone keeps its own inline color. The non-zero width also has to
      // survive untouched; only the zero height takes the 24 fallback.
      const ctx = makeMockCtx();
      const renderer = makeRenderer();
      const container = renderer.container;
      pinBox(container, 0, 0, 200, 200);

      const wrapper = document.createElement("div");
      pinBox(wrapper, 0, 0, 88, 8);
      const svg = document.createElementNS(CONST.SVG_NS, "svg");
      // The svg must be inside the wrapper so root.querySelector("svg")
      // locates it, but its own parentElement must read null to exercise the
      // false side of `colorParent ? … : ""`.
      pinBox(svg, 0, 0, 88, 0);
      wrapper.appendChild(svg);
      vi.spyOn(svg, "parentElement", "get").mockReturnValue(null);

      vi.spyOn(UTIL, "loadImage").mockResolvedValue(document.createElement("img"));
      const sources = captureSources();

      await renderer.renderRemaining(makeRC(200, 200, ctx), [wrapper]);

      expect(sources[0]).toContain('width="88"');
      expect(sources[0]).toContain('height="24"');
      expect(sources[0]).not.toContain("color=");
    });

    it("skips img path when img element has no src", async () => {
      // An img element with no src attribute is falsy on the `?.src` check —
      // the renderer must not attempt to load a missing image.
      const ctx = makeMockCtx();
      const renderer = makeRenderer();
      const container = renderer.container;
      pinBox(container, 0, 0, 200, 200);

      const wrapper = document.createElement("div");
      pinBox(wrapper, 0, 0, 24, 24);
      const img = document.createElement("img");
      wrapper.appendChild(img);

      vi.spyOn(UTIL, "loadImage").mockResolvedValue(document.createElement("img"));
      const sources = captureSources();

      await renderer.renderRemaining(makeRC(200, 200, ctx), [wrapper]);

      expect(sources).toHaveLength(0);
    });

    it("takes img path when img element has a src", async () => {
      // When the img element has a non-empty src, the renderer attempts to
      // load and draw it. Mock loadImage to return a mock image and verify
      // drawImage is called.
      const ctx = makeMockCtx();
      const renderer = makeRenderer();
      const container = renderer.container;
      pinBox(container, 0, 0, 200, 200);

      const wrapper = document.createElement("div");
      pinBox(wrapper, 0, 0, 24, 24);
      const img = document.createElement("img");
      img.src = "data:image/png;base64,AAAA";
      wrapper.appendChild(img);

      const loadImageSpy = vi
        .spyOn(UTIL, "loadImage")
        .mockResolvedValue({} as HTMLImageElement);
      const drawImageSpy = vi.spyOn(ctx, "drawImage");

      await renderer.renderRemaining(makeRC(200, 200, ctx), [wrapper]);

      expect(loadImageSpy).toHaveBeenCalledWith(
        "data:image/png;base64,AAAA",
        "anonymous",
      );
      expect(drawImageSpy).toHaveBeenCalled();
    });
  });
});
