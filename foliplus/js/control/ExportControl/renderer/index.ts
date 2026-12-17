// ExportControl mixed-mode renderer — orchestrates independent rendering passes.
// render() stays here (the class method that calls the other passes via `this`);
// each pass's implementation lives in its own module and is delegated to by
// the class method of the same name.
import * as CONST from "../const.js";
import type { RenderCtx, RenderStats, TileDesc, TileLoadStats } from "../type.js";
import {
  type PaneSnapshot,
  renderCanvasElement,
  renderCanvasSnapshot,
  renderPaneCanvas,
  snapshotPaneCanvases,
} from "./canvas.js";
import {
  collectLayerShadows,
  collectPaneRoots,
  renderFontAwesome,
  renderIconBackgrounds,
  renderMarkers,
  renderRemaining,
  renderTextLabels,
} from "./marker.js";
import { renderPaneSVG } from "./svg.js";
import { calcTiles, renderTileLayer, tilePositions } from "./tile.js";
import { isCorsBlocked, pooledEach } from "./util.js";
import {
  type LayerExportFacts,
  contentPanesOf,
  findLayer,
  labelPaneNameOf,
  layerPaneNamesOf,
} from "#core/layer/index.js";
import type { ConfigExport } from "#foliplus/config-schema.js";
import { dom } from "#platform/dom.js";
import { createScopedTranslator } from "#platform/locale.js";
import { createLogger } from "#platform/log.js";

/** Panes a layer's content walk must visit: what the layer API reports, minus
 *  every pane the export's shadow channel owns.
 *
 *  `shadowPanes` is collected across the whole export before the first pane is
 *  resolved (see `render()`), not per layer: a custom shadow pane can be
 *  shared by several layers, and layer A's content walk must not paint the pane
 *  that carries layer B's shadows either.  The subtraction also keeps the
 *  channel single-source — a pane named as a shadow is drawn once, by the
 *  shadow pass, from the owning leaves, never as a content root.
 *
 *  The subtraction itself lives in `core/layer/carrierTarget`, next to the
 *  writer's carrier token: both sides read one declaration of "the panes this
 *  layer's paint lives in", so a write and an export cannot wander apart. */
/** Report a shadow image the canvas could not read back.  A cross-origin
 *  `shadowUrl` without CORS headers is the usual cause; the shadow is left out
 *  of the picture, so say so instead of producing a silently shadowless
 *  export. */
/** Wait one animation frame so the browser commits layout the caller just
 *  forced.  `session.doRender` hides the export chrome and reads
 *  `offsetHeight` in the same task that calls `render()`; a rect read before
 *  that layout is committed is a transient one (a shadow pane measured at
 *  (-128,-72) painted its shadow 256x144 canvas px away from the icon — the
 *  "icon drawn, shadow missing" export).  One frame before the first pass makes
 *  every measurement read the settled layout; the draw passes still re-measure
 *  right before drawing, which is the second half of the same guard. */
const nextFrame = (): Promise<void> =>
  new Promise(resolve => requestAnimationFrame(() => resolve()));

// ==================== ExportRenderer ====================
// Mixed-mode renderer with independent rendering passes.
// render() orchestrates the passes in painter's-algorithm order:
//   1. tiles → 2. SVG → 3. canvas → 4. markers (sprites) → 5. FontAwesome →
//   6. text labels → 7. remaining (img, inline SVG, bg-color)

/** One layer as the export saw it when it started: the pure export facts, the
 *  internal rendering handle the shadow walk needs, and the visibility intent.
 *  Every pass below reads this record, never the live registry. */
type RenderEntry = {
  id: string;
  /** Pane names the layer's content lives in, from the one snapshot read. */
  panes: readonly string[];
  /** The runtime layer, resolved internally for the shadow element walk only. */
  layer: L.Layer | null;
  /** The layer's callback canvas (HeatmapControl, solid basemap) when it has
   *  one, resolved from `canvasPane` through the map's pane DOM. Named
   *  `surface` so it cannot be confused with the output canvas. */
  surface: HTMLCanvasElement | undefined;
  /** Serialized tile-source facts; present only for a tile carrier. */
  tile: LayerExportFacts["tile"];
  /** Pane names this layer's admitted shadows ride in (pure strings). */
  shadowPanes: readonly string[];
  visible: boolean;
};

class ExportRenderer {
  map: L.Map;
  container: HTMLElement;
  /** Translator/logger bound inside the constructor: the IIFE free variables
   *  CONFIG/map are read only there, never at module scope, so a non-entry
   *  module cannot capture a stale config at import time. */
  private readonly T: (key: string) => string;
  private readonly log: ReturnType<typeof createLogger>;
  /** Per-layer tile load stats, reset at the start of each render() and
   *  appended to by the tile passes.  The manager reads this after render()
   *  resolves to warn about CORS-blocked tile sources. */
  tileFailures: TileLoadStats[] = [];
  /** What the last render() drew: the snapshot size, the layers it actually
   *  painted, and how many label canvases had to be left out. Internal to the
   *  JS side — the manager may report on it, but it is not part of the
   *  Python-facing result contract. */
  lastStats: RenderStats = {
    layers: 0,
    drawn: 0,
    labelCanvasesMissing: 0,
    failedAssets: 0,
  };

  constructor(map: L.Map, config: ConfigExport = CONFIG as ConfigExport) {
    this.map = map;
    this.container = map.getContainer();
    this.T = createScopedTranslator(config);
    this.log = createLogger(config.name);
  }

  /** Calculate tile coordinates covering geo bounds at a given zoom. */
  calcTiles(
    tile: NonNullable<LayerExportFacts["tile"]>,
    bounds: { nw: { lat: number; lng: number }; se: { lat: number; lng: number } },
    zoom: number,
    scaleVal: number,
  ): TileDesc[] {
    return calcTiles(this.map, tile, bounds, zoom, scaleVal);
  }

  /** Share of the progress range each pass may move, in percent.
   *
   *  Tiles get the most, since they are the only pass that waits on the
   *  network and therefore dominates real export time; the vector/marker
   *  passes are fast but still happen before the canvas is done.  The top
   *  10 points are deliberately unused here — they belong to the manager,
   *  which owns the blob encoding.  That way 100 means the download has
   *  started, not that tiles have finished loading, which is when the
   *  download was previously reported as complete.
   *
   *  These are shares of ONE weighted value, not sequential bands: the passes
   *  interleave in paint order, so a tile layer that is not at the bottom must
   *  still move the bar, and a layer drawn before it must not swallow its
   *  share. */
  private static readonly PHASES = { tiles: 70, layers: 20 } as const;

  /** Weighted progress over both passes. Each fraction only grows, and the
   *  value is continuous at the tile ceiling, so it is monotonic whichever
   *  pass finishes first. While tiles are still loading the bar stays in the
   *  tile range; once they are done it walks the layer range. */
  private static progressOf(tileFraction: number, layerFraction: number): number {
    const { tiles, layers } = ExportRenderer.PHASES;
    return tileFraction < 1
      ? Math.round(tiles * tileFraction)
      : tiles + Math.round(layers * layerFraction);
  }

  /** Orchestrate all rendering passes in painter's-algorithm order.
   *  Passes: tiles → SVG → canvas → markers → FA → text → remaining.
   *  the registry's layer list is top-to-bottom: `zFor` prices a layer's slot as
   *  base + (count - index) * step from the registry index (core/layer/runtime/
   *  z.ts, fed by controller.computeZIndex), so index 0 is the topmost pane.
   *  `paintOrder` reverses it once and every pass draws bottom-to-top: the
   *  last draw of a pixel is the layer on top.
   *
   *  onProgress reports 0..90 over those passes, monotonically.  It never
   *  reports 100: the canvas still has to be encoded before it can be
   *  saved, and that belongs to the caller.  ExportRenderer does not
   *  interpret the value — it forwards it so the caller can format it
   *  (e.g. with locale text) however it likes. */
  async render(
    rect: { left: number; top: number; width: number; height: number },
    scale: number,
    bg: string | undefined,
    geoBounds:
      | { nw: { lat: number; lng: number }; se: { lat: number; lng: number } }
      | undefined,
    onProgress?: (percent: number) => void,
  ): Promise<HTMLCanvasElement> {
    const sw = Math.round(rect.width * scale);
    const sh = Math.round(rect.height * scale);
    if (sw < 1 || sh < 1) {
      throw new Error(this.log.msg(this.T("err_crop_too_small")));
    }
    // Stats are per-render: a repeated render (e.g. the enlarged path calling
    // doRender again) must not carry the previous attempt's failures forward.
    this.tileFailures = [];

    // Progress must be reportable from the moment the canvas is created, so it
    // lives here rather than on the render context: the background fill below
    // is the first step that costs anything, and no layers can be sized yet.
    let lastPercent = 0;
    const reportProgress = (percent: number) => {
      // Only ever move forward: reporting a lower value than one already
      // shown would make the bar look stuck and regress.
      if (percent <= lastPercent) return;
      lastPercent = percent;
      onProgress?.(percent);
    };

    const canvas = dom.el("canvas", { width: sw, height: sh }) as HTMLCanvasElement;
    const ctx = canvas.getContext("2d")!;

    if (bg) {
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, sw, sh);
    }

    // Shared render context threaded through all passes.
    const rc: import("../type.js").RenderCtx = {
      ctx,
      rect,
      scale,
      contRect: this.container.getBoundingClientRect(),
      // Derived values used by every pass.
      cw: rect.width * scale,
      ch: rect.height * scale,
      sw,
      sh,
      onProgress: reportProgress,
    };

    // 2. All layers in painter's order: the id list is top-to-bottom, so the
    // snapshot is reversed once into bottom-to-top and every pass below reads
    // that one order. Each layer may contain Tile, SVG, Canvas, and/or Marker
    // elements, so we render all passes per-layer to preserve cross-technology
    // z-order.
    //
    // The layer list is SNAPSHOTTED here, synchronously, before the first
    // await. The registry's layer list is a live Proxy over a mutable array,
    // and the passes below sit on tile loads for seconds; re-reading it after
    // those awaits let a change that landed mid-export decide what an
    // already-started export contains. When the whole list came back empty,
    // the export silently degraded to the background fill — no warning, and
    // the caller had no way to tell a complete image from an empty one.
    //
    // The snapshot makes the export answer one question: the map the user saw
    // when they pressed Export. A layer registered or unregistered after this
    // point does not join (or leave) the image — that is the contract, not an
    // oversight.
    const api = this.map.foliplus!.LayerAPI;
    // The id source is the registry order (exportLayerIds), not view().rows: a
    // transient layer is on the map but stays out of the View by design. Each id
    // resolves to one frozen snapshot, so the export answers one question: the
    // map the user saw when they pressed Export.
    const ids = api?.exportLayerIds?.() ?? [];
    const entries: RenderEntry[] = ids.map(id => {
      const facts = api?.getExportFacts?.(id) ?? null;
      // canvasPane is the layer-owned callback canvas pane, so its first
      // canvas is the surface: a pane is mounted per canvas layer and never
      // carries a second one.
      const canvasPane = facts?.canvasPane
        ? this.map.getPane(facts.canvasPane)
        : undefined;
      return {
        id,
        panes: facts?.panes ?? [],
        layer: findLayer(this.map, id),
        surface: canvasPane?.querySelector("canvas") ?? undefined,
        tile: facts?.tile,
        shadowPanes: facts?.shadowPanes ?? [],
        visible: api?.intentVisible?.(id) ?? true,
      };
    });
    // One painter's order for every draw pass. Reversing once here (not per
    // pass) is what keeps the tile pass and the layer pass from disagreeing:
    // a forward walk over that list paints the bottom layer last, and an
    // opaque basemap then covers every basemap above it.
    const paintOrder = [...entries].reverse();
    // What this export will draw, decided from the snapshot for the same
    // reason: an entry with no carrier and no callback canvas contributes
    // nothing, and counting it would leave the layer range short of its top.
    const passable = paintOrder.filter(
      ({ layer, surface, tile, visible }) =>
        visible && (surface != null || (layer != null && tile == null)),
    );
    // Task-22: freeze each layer's label canvas pixels synchronously, before the
    // first await. The label pass used to read the live canvas via toDataURL at
    // pass time, but the tile wait + nextFrame between here and that pass is an
    // async window where an label refresh can clear or re-mount the canvas;
    // the export then came back label-free with no warning. The snapshot makes
    // the export answer the question the user saw when they pressed Export.
    // Keyed by layer id so the label pass reads its own layer's frozen pixels,
    // not whatever the pane holds at pass time.
    const labelSnapshots = new Map<string, PaneSnapshot>();
    for (const { id, visible } of entries) {
      if (!visible) continue;
      const labelPane = this.map.getPane(labelPaneNameOf(id));
      if (!labelPane) continue;
      labelSnapshots.set(
        id,
        snapshotPaneCanvases(this.container, rc, labelPane, CONST.SEL.LABEL_CANVAS),
      );
    }
    let drawn = 0;
    const labelCanvasesMissing: string[] = [];
    if (entries.length) {
      // Progress is reported as a share of every tile across all visible tile
      // layers, not per layer: with several visible TileLayers each of a
      // different tile count, per-layer percentages would restart at 0 and the
      // indicator would jump backwards.
      //
      // The denominator is the tiles renderTileLayer is actually going to
      // draw — its pre-filtered, viewport-clip list — not the raw calcTiles
      // extent.  Using the extent would make the numerator and denominator
      // disagree: a clipped layer draws fewer tiles than it enumerated, so the
      // running total could never reach tilesTotal and the last batch would
      // report 80-95% instead of 100.  Each layer is therefore sized (which
      // does the same filtering as the draw pass) and counted, and its own
      // total is reported against the running cross-layer sum.
      // Size every tile layer up front: the sum is the progress denominator
      // and the surviving entries are the layers that get drawn, so the
      // numerator and denominator describe the same set of tiles. The drawing
      // itself happens inside the one paint loop below, at the layer's own
      // stack position: a solid-color basemap (a canvas entry in
      // `layerInfo.canvas`) and a tile basemap can both be visible, and
      // drawing every tile before every canvas would put the solid one on top
      // whatever the row order says.
      const tileBuckets = new Map<
        string,
        {
          tiles: import("../type.js").TileDesc[];
          tile: NonNullable<LayerExportFacts["tile"]>;
        }
      >();
      let grandTotal = 0;
      if (geoBounds?.nw) {
        const zoom = this.map.getZoom();
        for (const { id, tile, visible } of paintOrder) {
          if (!visible || !tile) continue;
          const tiles = this.tilePositions(
            rc,
            this.calcTiles(tile, geoBounds, zoom, scale),
          );
          if (tiles.length === 0) continue;
          tileBuckets.set(id, { tiles, tile });
          grandTotal += tiles.length;
        }
        if (grandTotal === 0) {
          // No tiles to download: the tile share is already complete, so the
          // bar starts at the layer range instead of staying at 0.
          rc.onProgress?.(ExportRenderer.PHASES.tiles);
        }
      }

      // The shadow channel is resolved before anything is drawn, over every
      // registered layer:
      //   - each layer's shadow roots come from its own leaves
      //     (`collectLayerShadows`), so a shadow is found wherever it is
      //     mounted — the layer's own pane, Leaflet's shared `shadowPane`, or a
      //     custom pane several layers share;
      //   - the REAL parent pane of each admitted shadow is accumulated
      //     export-wide (never the declared `options.shadowPane` name, which can
      //     collide with a content pane) and subtracted from EVERY layer's
      //     content panes: a shared shadow pane must not be walked as content
      //     by any of its layers, or the same shadows would be painted twice
      //     (once below the icon, once as marker roots above it).
      // A shadow element is drawn once per export (the Set is keyed by the
      // element, not the pane): two layers pointing at one shared pane each
      // contribute only their own leaves' shadows.
      // The caller hid the chrome and forced a reflow in this same task; one
      // frame makes the browser commit that layout before any pass reads a
      // rect (see nextFrame).  Without it the first shadow pass measures a
      // transient box and paints the shadow off its icon.
      await nextFrame();

      const shadowPaneNames = new Set<string>();
      for (const { shadowPanes } of entries) {
        for (const name of shadowPanes) shadowPaneNames.add(name);
      }
      const shadowRootsByLayer = new Map<string, HTMLElement[]>();
      for (const { id, layer } of entries) {
        // Every entry gets an answer — [] when the layer cannot be resolved —
        // so the draw loop reads its own key instead of carrying a fallback.
        shadowRootsByLayer.set(
          id,
          layer ? this.collectLayerShadows(layer, shadowPaneNames) : [],
        );
      }
      const drawnShadowRoots = new Set<HTMLElement>();
      const passableIds = new Set(passable.map(entry => entry.id));
      let tilesDone = 0;

      for (const { id, layer, panes, surface } of paintOrder) {
        // A tile layer is drawn here, in stack order, not in a separate pass:
        // that is what keeps two basemaps (or a tile basemap under a solid
        // one) compositing by row order and opacity.
        const bucket = tileBuckets.get(id);
        if (bucket) {
          let layerDrawn = 0;
          const reportTiles = () =>
            rc.onProgress?.(
              ExportRenderer.progressOf(
                tilesDone / grandTotal,
                passable.length > 0 ? drawn / passable.length : 0,
              ),
            );
          await this.renderTileLayer(
            rc,
            bucket.tiles,
            bucket.tile.opacity ?? 1,
            handled => {
              // `handled` is cumulative within the layer: add the delta, or a
              // multi-batch layer counts its early batches twice.
              tilesDone += handled - layerDrawn;
              layerDrawn = handled;
              reportTiles();
            },
          );
          // A tile that permanently fails never reaches the draw pass, so its
          // share would stay open and pin the bar in the tile range even though
          // the pass is over. The failure is already recorded in tileFailures
          // and warned through failedAssets; the bar tracks work done, not
          // success, so the finished pass credits its remaining share.
          if (layerDrawn < bucket.tiles.length) {
            tilesDone += bucket.tiles.length - layerDrawn;
            reportTiles();
          }
          continue;
        }
        if (!passableIds.has(id)) continue;

        // Callback-only layers (e.g. HeatmapControl canvas) — render via stored canvas
        if (surface) {
          await this.renderCanvasElement(rc, surface);
        } else if (layer) {
          // The layer's own shadows go down first: a shadow sits one z-step
          // BELOW the icon it belongs to (its pane is under the base pane), so
          // it has to be on the canvas before the content and the icons.  Roots
          // are claimed only after the list is built, so a layer whose shadows
          // are all already drawn cannot block anything.
          const shadowRoots = shadowRootsByLayer
            .get(id)!
            .filter(root => !drawnShadowRoots.has(root));
          for (const root of shadowRoots) drawnShadowRoots.add(root);
          if (shadowRoots.length) {
            // A shadow's paint can live in either channel: Leaflet's default
            // shadow is an <img> (remaining pass), while an awesome-marker
            // shadow is a DIV whose body is a background-image sprite. Running
            // both passes keeps the shadow channel complete — the sprite pass
            // previously never ran here, so those shadows were silently absent.
            await this.renderMarkers(rc, shadowRoots);
            await this.renderRemaining(rc, shadowRoots, (src, error) =>
              this.log.warn(
                `marker shadow left out of the export: "${src}" could not be loaded (cross-origin images need CORS headers)`,
                error,
              ),
            );
          }

          // SVG paths, Canvas elements, and Markers in this layer's panes.
          // The label pane is NOT part of the generic walk — its labels
          // are drawn by the dedicated pass right below, and the generic
          // canvas sweep would draw them a second time (double-painted
          // labels, deepened alpha).
          const contentPanes = this.resolveExportPanes(
            layer,
            shadowPaneNames,
            panes,
          ).filter(paneName => !paneName.startsWith(CONST.LABEL_PANE_PREFIX));
          for (const paneName of contentPanes) {
            const pane = this.map.getPane(paneName);
            if (!pane) continue;
            await this.renderPaneSVG(rc, pane);
            await this.renderPaneCanvas(rc, pane);
          }

          // The layer's label labels sit one z-step above its content, in
          // a pane the content walk never visits (created with map.createPane).
          // They are drawn right after the layer's content — before the next
          // layer up covers them — so the export's stack order matches the map's.
          // The pixels are the snapshot frozen when the export started
          // (the frozen snapshot), not the live canvas: a refresh in the async window
          // between the snapshot and this pass would otherwise blank the labels
          // silently, and drawing the snapshot keeps the export exactly what the
          // user saw when they pressed Export.
          const snapshot = labelSnapshots.get(id);
          if (snapshot) {
            // Loss, not "no labels configured": the pane held a canvas at
            // snapshot time but nothing made it into the snapshot — a canvas
            // that was too small / out of crop / failed toDataURL, or one that
            // the pane no longer holds because a refresh recreated it. A pane
            // that declared labels but never had a canvas (labels off) is NOT
            // a loss and must not be reported.
            if (snapshot.held > snapshot.snaps.length) {
              labelCanvasesMissing.push(id);
            }
            for (const snap of snapshot.snaps) {
              await renderCanvasSnapshot(rc, snap);
            }
          }

          // Markers and divIcons in this layer.  The sweep takes the resolved
          // content panes, not the raw `getLayerPanes` answer: the resolver
          // has already removed every shadow pane, and a shadow must never be
          // admitted as a marker root — it would paint on top of its icon.
          const markerRoots = this.collectPaneRoots(contentPanes);
          if (markerRoots.length) {
            // Flat backgrounds/borders of the root and its descendants go
            // down first: a DivIcon's pin body is a child element, and the
            // glyph/text passes have to paint on top of it.
            this.renderIconBackgrounds(rc, markerRoots);
            await this.renderMarkers(rc, markerRoots);
            await this.renderFontAwesome(rc, markerRoots);
            await this.renderTextLabels(rc, markerRoots);
            await this.renderRemaining(rc, markerRoots);
          }
        }
        drawn++;
        rc.onProgress?.(
          ExportRenderer.progressOf(
            grandTotal > 0 ? tilesDone / grandTotal : 1,
            drawn / passable.length,
          ),
        );
      }

      // Fail loud, once. A layer whose label pane exists but whose label canvas
      // does not was labelled when the export started and lost the canvas
      // mid-flight; that used to be a silent omission from the image. One
      // aggregated line, because per-layer warnings on a dense map would bury
      // the signal they are meant to carry.
      if (labelCanvasesMissing.length > 0) {
        this.log.warn(
          `labels left out of the export: label canvas missing for ${labelCanvasesMissing.join(",")}`,
        );
      }
    }

    // Images the canvas could not read back (sprites, icons, inline-SVG
    // blobs) used to disappear from the picture without a word. Report each
    // one with its URL and reason, and count them in the render stats so a
    // test (or a caller) can tell a complete image from a holed one.
    const failedAssets = rc.failedAssets ?? [];
    for (const { src, reason } of failedAssets) {
      this.log.warn(
        `image left out of the export: "${src}" could not be loaded (${reason})`,
      );
    }

    this.lastStats = {
      layers: entries.length,
      drawn,
      labelCanvasesMissing: labelCanvasesMissing.length,
      failedAssets: failedAssets.length,
    };
    return canvas;
  }

  /** Render a standalone canvas element (e.g. HeatmapControl). */
  async renderCanvasElement(rc: RenderCtx, ce: HTMLCanvasElement) {
    return renderCanvasElement(this.container, rc, ce);
  }

  /** Viewport-clip a tile list to the crop rect. Pure geometry — the class
   *  entry point is a thin delegate of `renderer/tile.js:tilePositions`. */
  tilePositions(rc: RenderCtx, tiles: import("../type.js").TileDesc[]): TileDesc[] {
    return tilePositions(this.map, rc, tiles);
  }

  /** Render a single tile layer from geo bounds with concurrent tile loading.
   *  onProgress reports the cumulative tiles actually drawn for this layer
   *  (not a percentage, and not tiles merely fetched), so the caller can
   *  accumulate a share of the whole export instead of re-basing the bar at
   *  the start of every layer.  Failing tiles do not advance it: they are
   *  still missing from the picture, which is what the bar is for. */
  async renderTileLayer(
    rc: RenderCtx,
    visibleTiles: import("../type.js").TileDesc[],
    opacity: number,
    onProgress?: (tilesDrawn: number) => void,
  ) {
    return renderTileLayer(this.tileFailures, rc, visibleTiles, opacity, onProgress);
  }

  /** Render SVG content from a single pane. */
  async renderPaneSVG(rc: import("../type.js").RenderCtx, pane: HTMLElement) {
    return renderPaneSVG(this.container, rc, pane);
  }

  /** Render canvas elements from a pane — or the container, for canvases that
   *  live in a pane the per-layer walk never visits (label labels). */
  async renderPaneCanvas(
    rc: RenderCtx,
    pane: HTMLElement,
    selector: string = CONST.SEL.CANVAS,
  ) {
    return renderPaneCanvas(this.container, rc, pane, selector);
  }

  /** Panes this layer's content walk must visit, with every shadow pane in
   *  `shadowPanes` removed. */
  resolveExportPanes(
    layer: L.Layer,
    shadowPanes: ReadonlySet<string>,
    snapshotPanes?: readonly string[],
  ): string[] {
    // An empty list is a real answer ("this layer has no panes"): only an
    // absent one falls back to the layer tree.
    const fromApi = snapshotPanes ?? layerPaneNamesOf(layer);
    return contentPanesOf(fromApi, shadowPanes);
  }

  /** Collect this layer's marker-shadow roots and record the pane names they
   *  actually ride in (the export-wide exclusion set). */
  collectLayerShadows(layer: L.Layer, paneNames: Set<string>): HTMLElement[] {
    return collectLayerShadows(layer, paneNames);
  }

  /** Collect exportable roots from a set of panes — the marker-pass
   *  admission filter, shared by the content and shadow walks. */
  collectPaneRoots(paneNames: readonly string[]): HTMLElement[] {
    return collectPaneRoots(paneNames);
  }

  /** Paint the flat background/border of marker roots and their descendants. */
  renderIconBackgrounds(rc: RenderCtx, markerRoots: HTMLElement[]): void {
    renderIconBackgrounds(this.container, rc, markerRoots);
  }

  /** Render markers with background-image sprites. */
  async renderMarkers(rc: RenderCtx, markerRoots: HTMLElement[]) {
    return renderMarkers(this.container, rc, markerRoots);
  }

  /** Render FontAwesome icons from ::before pseudo-element content. */
  async renderFontAwesome(rc: RenderCtx, markerRoots: HTMLElement[]) {
    return renderFontAwesome(this.container, rc, markerRoots);
  }

  /** Render plain text labels (e.g. MeasureControl distance labels) with background. */
  async renderTextLabels(rc: RenderCtx, markerRoots: HTMLElement[]) {
    return renderTextLabels(this.container, rc, markerRoots);
  }

  /** Render remaining icon types not handled by other passes:
   *  <img> → fallback sprite → inline SVG → background-color fill.  The shadow
   *  channel passes `onLoadError` so a shadow the canvas cannot read back is
   *  reported instead of silently missing. */
  async renderRemaining(
    rc: RenderCtx,
    markerRoots: HTMLElement[],
    onLoadError?: (src: string, error: unknown) => void,
  ) {
    return renderRemaining(this.container, rc, markerRoots, onLoadError);
  }
}

export { ExportRenderer, isCorsBlocked, pooledEach };
