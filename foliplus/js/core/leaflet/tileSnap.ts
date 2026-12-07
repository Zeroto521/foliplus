// core/leaflet/tileSnap — snap tile boxes to the device-pixel grid.
//
// Leaflet lays tiles out at integer CSS positions (the map's pixel origin is
// rounded), but the browser rasterizes on the device grid. At a fractional
// effective scale (browser zoom × display scale, e.g. 110% × 200% = 2.2) a tile
// edge falls between device pixels, and each tile image is drawn separately
// with its own anti-aliased edge: the shared edge pixel is covered only
// partially by each neighbour, their alphas do not sum to 1, and the surface
// behind the tile layer shows through as a one-device-pixel light (or dark)
// line on every tile boundary.
//
// The fractional offset is not a constant: it is `tile position × scale` mod 1,
// so it changes with every tile's coordinates and with panning. No fixed clip
// can remove it (clipping one device pixel is correct only at one phase and
// opens a gap at another), which is why the fix is geometric: once the map has
// settled, every tile's box is moved and resized so both edges land on integer
// device pixels. Adjacent tiles then share an exact device-pixel boundary and
// there is nothing left to anti-alias. The content is rescaled by at most one
// device pixel over a 256px tile (a fraction of a percent), invisible.
//
// The read (getBoundingClientRect) and the writes are kept in two passes so the
// whole visible tile set costs one layout, and it runs only on settled map
// events and tile loads (rAF-coalesced) -- never per animation frame.
import { bindMapEvents, unbindMapEvents } from "./mapEvent.js";
import type { MapEventHandlers } from "./type.js";
import { nextFrame } from "#platform/throttle.js";

const SNAP_EVENTS = ["moveend", "zoomend", "viewreset", "resize"] as const;

/** Align every tile in the map container to the device-pixel grid. */
const snapTiles = (map: L.Map): void => {
  const container = map.getContainer();
  const ratio = window.devicePixelRatio;
  if (!container || !Number.isFinite(ratio) || ratio <= 0) return;
  const tiles = container.querySelectorAll<HTMLElement>(".leaflet-tile");
  if (tiles.length === 0) return;
  // getBoundingClientRect is in screen CSS px, which already include any CSS
  // zoom, while margins and width are layout px that the browser multiplies
  // by that zoom again. Derive the zoom from the container itself (screen
  // width over layout width) and convert every measured delta back to layout
  // units -- writing screen units would apply the zoom twice.
  //
  // Precision: offsetWidth is the layout width rounded to an integer, so the
  // estimated zoom is off by at most 0.5 / offsetWidth (relative). A tile edge
  // at position p (layout px) then has a residual of at most p x that error,
  // i.e. under half a CSS px anywhere in the container, and it is 0 whenever
  // the layout width is already an integer. Measured residual in the CSS-zoom
  // browser guard: 0.14 device px.
  const containerRect = container.getBoundingClientRect();
  const zoom =
    container.offsetWidth > 0 ? containerRect.width / container.offsetWidth : 1;
  const scale = zoom > 0 ? zoom : 1;
  // Pass 1: read. One layout for the whole set, no interleaved writes.
  const boxes = [...tiles].map(tile => ({
    tile,
    rect: tile.getBoundingClientRect(),
  }));
  // Pass 2: write. Margins shift the tile (Leaflet owns transform, so it never
  // fights these), width/height put the far edge on the grid as well.
  //
  // Nearest, not outward: a shared edge is ONE real coordinate, so both tiles
  // round it to the same integer and end up exactly adjacent -- no gap and no
  // overlap. Outward rounding (floor left, ceil right) would overlap each pair
  // by up to two device pixels; the edge pixels are the semi-transparent ones
  // that cause the seam, so compositing two of them on top of each other makes
  // the line stronger instead of removing it (the reported "worse than main").
  for (const { tile, rect } of boxes) {
    if (rect.width === 0 || rect.height === 0) continue;
    const left = Math.round(rect.left * ratio) / ratio;
    const top = Math.round(rect.top * ratio) / ratio;
    const right = Math.round(rect.right * ratio) / ratio;
    const bottom = Math.round(rect.bottom * ratio) / ratio;
    const marginLeft =
      (Number.parseFloat(tile.style.marginLeft) || 0) + (left - rect.left) / scale;
    const marginTop =
      (Number.parseFloat(tile.style.marginTop) || 0) + (top - rect.top) / scale;
    tile.style.marginLeft = `${marginLeft}px`;
    tile.style.marginTop = `${marginTop}px`;
    tile.style.width = `${(right - left) / scale}px`;
    tile.style.height = `${(bottom - top) / scale}px`;
  }
};

const installed = new WeakSet<L.Map>();
const pending = new WeakMap<L.Map, () => void>();
const watched = new WeakSet<L.GridLayer>();

/** True while Leaflet runs a zoom animation.
 *
 *  The flag is Leaflet's own private state (no public API exposes it, same as
 *  the pane internals read in core/layer/runtime/pane.ts). Reading it is
 *  deliberate: tracking zoomstart/zoomend ourselves would leave the gate shut
 *  forever if a zoomend were ever missed, while Leaflet always clears its flag
 *  when the animation ends or is stopped. */
const isZoomAnimating = (map: L.Map): boolean =>
  (map as L.Map & { _animatingZoom?: boolean })._animatingZoom === true;

/** Coalesce snaps to one per animation frame, however many events fired. */
const scheduleSnap = (map: L.Map): void => {
  // A zoom animation keeps moving and scaling the panes; a snap written mid
  // animation would be measured against a transient transform.
  if (isZoomAnimating(map)) return;
  if (pending.has(map)) return;
  pending.set(
    map,
    nextFrame(() => {
      pending.delete(map);
      snapTiles(map);
    }),
  );
};

/** Snap whenever a tile layer loads tiles: the initial view and newly loaded
 *  tiles during a pan have no moveend after them. A layer can be added again
 *  after a remove, so the watch is idempotent per layer. */
const watchLayer = (map: L.Map, layer: L.Layer): void => {
  if (!(layer instanceof L.GridLayer) || watched.has(layer)) return;
  watched.add(layer);
  // The layer's listeners die with the layer, which dies with the map.
  layer.on("load tileload", () => scheduleSnap(map));
};

/** Install the device-grid snap for one map. Idempotent. */
const ensureTileSnap = (map: L.Map): void => {
  if (installed.has(map)) return;
  // A map stub (unit tests, a lightweight host) has no container or layer set:
  // there are no tiles to snap, so nothing is installed.
  if (typeof map.getContainer !== "function" || typeof map.eachLayer !== "function") {
    return;
  }
  installed.add(map);
  const handlers: MapEventHandlers = [
    ...SNAP_EVENTS.map(
      event => [event, () => scheduleSnap(map)] as [string, () => void],
    ),
    [
      "layeradd",
      event => watchLayer(map, (event as L.LeafletEvent & { layer: L.Layer }).layer),
    ],
  ];
  bindMapEvents(map, handlers);
  map.eachLayer(layer => watchLayer(map, layer as L.Layer));
  // On map unload, unbind and drop the WeakSet entry so a reloaded map object
  // starts clean. The unload handler itself dies with the map.
  bindMapEvents(map, [
    [
      "unload",
      () => {
        unbindMapEvents(map, handlers);
        pending.get(map)?.();
        pending.delete(map);
        installed.delete(map);
      },
    ],
  ]);
};

export { ensureTileSnap };
