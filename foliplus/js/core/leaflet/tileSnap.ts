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
// device pixels. Adjacent tiles then share an exact device-pixel boundary, and
// the tile that paints later is grown one source pixel over that boundary, so
// its opaque interior -- not its anti-aliased edge -- owns the shared pixel.
// The content is rescaled by at most one device pixel over a 256px tile (a
// fraction of a percent), invisible.
//
// The read (getBoundingClientRect) and the writes are kept in two passes so the
// whole visible tile set costs one layout, and it runs only on settled map
// events and tile loads (rAF-coalesced) -- never per animation frame.
import { bindMapEvents, unbindMapEvents } from "./mapEvent.js";
import type { MapEventHandlers } from "./type.js";
import { perMap } from "#core/perMap.js";
import { nextFrame } from "#platform/throttle.js";

const SNAP_EVENTS = ["moveend", "zoomend", "viewreset", "resize"] as const;

type Box = {
  tile: HTMLElement;
  rect: DOMRect;
  left: number;
  top: number;
  right: number;
  bottom: number;
};

/** Grow the later-painted tile one source pixel over every shared edge.
 *
 *  Nearest rounding makes neighbours exactly adjacent, but each tile image is
 *  still rasterized with an anti-aliased edge: the boundary device pixel is
 *  covered only partially by each neighbour, and the surface behind the layer
 *  leaks through (a light or dark line, depending on what is behind).
 *  Overlapping the shared pixel with the tile that paints LAST makes that tile
 *  own the pixel outright: its edge is then a whole device pixel inside its
 *  own box, so it is drawn fully opaque there.
 *
 *  Paint order is DOM order (a later sibling paints on top), and tiles of
 *  different tile layers live in different containers, so only same-parent
 *  pairs are considered. The extension is computed from the snapped boxes and
 *  applied afterwards, so the result does not depend on pair iteration order.
 */
const coverSharedEdges = (boxes: Box[], ratio: number, scale: number): void => {
  const effective = ratio * scale;
  // At an integer effective scale every edge is a whole device pixel and each
  // boundary pixel is already owned by exactly one tile: overlapping there
  // would only double the edge (and darken semi-transparent tiles). The zoom is
  // estimated from integer-rounded layout widths (see snapTiles), so the test
  // allows that estimation error rather than demanding an exact integer.
  if (Math.abs(effective - Math.round(effective)) < 0.02) return;
  const one = 1 / ratio; // one device pixel in screen CSS px
  // The tile image is 256 source px stretched over the box, so one SOURCE pixel
  // is `effective` device px -- and that is how far the resampling filter
  // reaches into the image at its edge. Overlap at least that much so the
  // shared pixel is covered by the later tile's opaque interior, not its edge.
  const cover = Math.ceil(effective) / ratio;
  const eps = one / 2; // half a device pixel: only a truly shared edge matches
  const grow = boxes.map(() => ({ left: 0, top: 0, right: 0, bottom: 0 }));
  for (let later = 1; later < boxes.length; later += 1) {
    const b = boxes[later];
    for (let earlier = 0; earlier < later; earlier += 1) {
      const a = boxes[earlier];
      if (a.tile.parentElement !== b.tile.parentElement) continue;
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      // Horizontal neighbours: their vertical spans overlap.
      if (overlapY > eps) {
        if (Math.abs(a.right - b.left) <= eps) grow[later].left = cover;
        else if (Math.abs(b.right - a.left) <= eps) grow[later].right = cover;
      }
      // Vertical neighbours: their horizontal spans overlap.
      if (overlapX > eps) {
        if (Math.abs(a.bottom - b.top) <= eps) grow[later].top = cover;
        else if (Math.abs(b.bottom - a.top) <= eps) grow[later].bottom = cover;
      }
    }
  }
  boxes.forEach((box, index) => {
    box.left -= grow[index].left;
    box.top -= grow[index].top;
    box.right += grow[index].right;
    box.bottom += grow[index].bottom;
  });
};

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
  //
  // Nearest, not outward: a shared edge is ONE real coordinate, so both tiles
  // round it to the same integer and end up exactly adjacent -- no gap. The
  // remaining half-covered edge pixel is then owned by the later tile in
  // coverSharedEdges, which grows it by one source pixel.
  const boxes: Box[] = [...tiles].map(tile => {
    const rect = tile.getBoundingClientRect();
    return {
      tile,
      rect,
      left: Math.round(rect.left * ratio) / ratio,
      top: Math.round(rect.top * ratio) / ratio,
      right: Math.round(rect.right * ratio) / ratio,
      bottom: Math.round(rect.bottom * ratio) / ratio,
    };
  });
  // Pass 2: cover the shared edges in paint order.
  coverSharedEdges(boxes, ratio, scale);
  // Pass 3: write. Margins shift the tile (Leaflet owns transform, so it never
  // fights these), width/height put the far edge on the grid as well.
  for (const { tile, rect, left, top, right, bottom } of boxes) {
    if (rect.width === 0 || rect.height === 0) continue;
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

const watched = new WeakSet<L.GridLayer>();

/** Per-map snap state. `perMap` owns the one-instance lifecycle: it creates
 *  this state on first use, retires it on map unload, and makes a reloaded map
 *  object start clean. */
type SnapState = {
  readonly map: L.Map;
  /** Cancels a queued snap frame, or null when none is pending. */
  cancel: (() => void) | null;
  handlers: MapEventHandlers;
};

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
const scheduleSnap = (state: SnapState): void => {
  // A zoom animation keeps moving and scaling the panes; a snap written mid
  // animation would be measured against a transient transform.
  if (isZoomAnimating(state.map)) return;
  if (state.cancel) return;
  state.cancel = nextFrame(() => {
    state.cancel = null;
    snapTiles(state.map);
  });
};

/** Snap whenever a tile layer loads tiles: the initial view and newly loaded
 *  tiles during a pan have no moveend after them. A layer can be added again
 *  after a remove, so the watch is idempotent per layer. */
const watchLayer = (state: SnapState, layer: L.Layer): void => {
  if (!(layer instanceof L.GridLayer) || watched.has(layer)) return;
  watched.add(layer);
  // The layer's listeners die with the layer, which dies with the map.
  layer.on("load tileload", () => scheduleSnap(state));
};

const states = perMap<L.Map, SnapState>(
  map => {
    const state = { map, cancel: null } as SnapState;
    const handlers: MapEventHandlers = [
      ...SNAP_EVENTS.map(
        event => [event, () => scheduleSnap(state)] as [string, () => void],
      ),
      [
        "layeradd",
        event =>
          watchLayer(state, (event as L.LeafletEvent & { layer: L.Layer }).layer),
      ],
    ];
    state.handlers = handlers;
    bindMapEvents(map, handlers);
    map.eachLayer(layer => watchLayer(state, layer as L.Layer));
    return state;
  },
  {
    onUnload: state => {
      state.cancel?.();
      state.cancel = null;
      unbindMapEvents(state.map, state.handlers);
    },
  },
);

/** Install the device-grid snap for one map. Idempotent. */
const ensureTileSnap = (map: L.Map): void => {
  // A map stub (unit tests, a lightweight host) has no container or layer set:
  // there are no tiles to snap, so nothing is installed.
  if (typeof map.getContainer !== "function" || typeof map.eachLayer !== "function") {
    return;
  }
  states.get(map);
};

export { ensureTileSnap };
