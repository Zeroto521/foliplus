// core/leaflet/tileSnap — snap tile boxes to the device-pixel grid.
//
// Leaflet lays tiles out at integer CSS positions (the map's pixel origin is
// rounded), but the browser rasterizes on the device grid. At a fractional
// effective scale (browser zoom × display scale, e.g. 110% × 200% = 2.2) a tile
// edge falls between device pixels, and each tile image is drawn separately
// with its own anti-aliased edge: the shared edge pixel is covered only
// partially by each neighbour, and the surface behind the tile layer shows
// through as a one-device-pixel light (or dark) line on every tile boundary.
//
// The fractional offset is not a constant: it is `tile position × scale` mod 1,
// so it changes with every tile's coordinates and with panning. No fixed clip
// can remove it (clipping one device pixel is correct only at one phase and
// opens a gap at another), which is why the fix is geometric: once the map has
// settled, every tile's box is moved and resized so both edges land on integer
// device pixels. Adjacent tiles then share an exact device-pixel boundary.
//
// A tile image is resampled across its edge, so even a box whose edge is a
// device pixel still leaves the boundary pixel only partially covered. The
// snap therefore grows each tile's box by ceil(effective scale) device pixels
// past every edge and clips it back to the snapped box (`clip-path: inset`):
// the visible pixels near an edge sample the image's interior (fully opaque),
// while the painted regions stay exactly the snapped boxes. Neighbours are
// disjoint, so semi-transparent tiles are not darkened by double coverage.
//
// This is a geometric trade-off, not a pixel-exact rendering: the grown box
// resamples the image slightly stretched (about 1% at 1.1x-2.2x effective
// scale and own scale 1), and each edge shows the tile image from about 1.4
// source pixels inside its native extent (more at smaller own scales, less at
// larger ones), so image content does not continue exactly across a shared
// edge (a jump of a couple of source pixels). The device-grid box and the
// seam-free boundary are what the snap guarantees.
//
// Own transforms: a tile's computed transform is handled when it is a pure
// translation (Leaflet's translate3d) or a diagonal positive scale (a custom
// scaled tile). A scaled tile keeps its transform; after its width/height are
// written it is measured again (pass 3) so the margins are derived from the
// visible box, whatever its `transform-origin` (percentage, px or keyword).
// Rotation, skew, mirror and perspective own transforms are left at Leaflet's
// native geometry untouched.
//
// Every pass recomputes from Leaflet's native geometry: the inline margins,
// sizes and clip are restored first (batched, before any read), so repeated
// snaps are idempotent and switching back to an integer scale restores the
// native boxes. The read (getBoundingClientRect) and the writes are kept in
// separate passes: the whole visible tile set costs one layout, plus one more
// read after the resize when own-scaled tiles are present. It runs only on
// settled map events and tile loads (rAF-coalesced) -- never per animation
// frame.
import { bindMapEvents, unbindMapEvents } from "./mapEvent.js";
import { TILE_SNAP_CLASS } from "./tileSnapClassName.js";
import type { MapEventHandlers } from "./type.js";
import { perMap } from "#core/perMap.js";
import { nextFrame } from "#platform/throttle.js";

const SNAP_EVENTS = ["moveend", "zoomend", "viewreset", "resize"] as const;

/** Base extra inset (device px) on every clip edge. A composited clip rectangle
 *  is snapped outward to the device grid (floor on the leading edge, ceil on the
 *  trailing one), so a clip edge sitting exactly on a device pixel can round one
 *  pixel past it and overlap the neighbour. Pulling every edge slightly inside
 *  keeps the outward rounding on the snapped box boundary.
 *
 *  An <img> clip mask is rasterized on the image's own pixel grid, so the inset
 *  also has to stay below the distance from the snapped edge to the next source
 *  pixel boundary; 0.1 device px is inside that margin for every scale the
 *  browser guard exercises (the tightest is 1.1x, whose bound is ~0.15). It is
 *  above the 1/64 CSS px layout quantization of the box at the tested scales;
 *  `layoutSlack` adds one layout unit of the tile's device scale on top. */
const CLIP_EPSILON = 0.1;

/** One 1/64 CSS px layout unit of a tile's device scale, in device px. The box
 *  translate/width and the clip inset are both stored as LayoutUnits, so the
 *  clip edge can sit up to this much nearer the box than the ideal value. */
const layoutSlack = (scale: number): number => scale / 64;

type NativeSize = { width: string; height: string };

/** Leaflet's own inline tile size, remembered the first time a tile is seen.
 *  A snap restores it before measuring, so every pass starts from the native
 *  layout instead of from the previous pass's output. */
const nativeSizes = new WeakMap<HTMLElement, NativeSize>();

type Box = {
  tile: HTMLElement;
  rect: DOMRect;
  transform: TransformState;
  /** True when the tile's own transform is a pure translation (Leaflet's
   *  translate3d), so the snap can rewrite its translation. */
  isPureTranslate: boolean;
  /** True when the tile's own transform is a diagonal positive scale (the
   *  identity included), the only own transforms the snap resizes. */
  isScaleOnly: boolean;
  /** The native transform's translation (layout px); used to rewrite a pure
   *  translation. */
  translateX: number;
  translateY: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** Screen-to-layout scale of the tile's box (own transform × ancestors). */
  fullScaleX: number;
  fullScaleY: number;
  /** Screen-to-layout scale of the tile's ancestors only (margins are not
   *  scaled by the tile's own transform). */
  ancestorScaleX: number;
  ancestorScaleY: number;
};

/** The 2D affine part of a computed transform: the linear matrix (a, b, c, d
 *  in CSS `matrix()` order) and the translation (layout px). */
type OwnMatrix = {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
};

const IDENTITY: OwnMatrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

/** Parse a computed transform into its 2D affine matrix. Returns null for a
 *  transform the snap cannot reason about as a 2D affine map (perspective or an
 *  unrecognized function); such tiles are left at Leaflet's geometry. */
const parseOwnTransform = (transform: string): OwnMatrix | null => {
  if (!transform || transform === "none") return IDENTITY;
  const matrix3d = /^matrix3d\((.+)\)$/.exec(transform);
  if (matrix3d) {
    const m = matrix3d[1].split(",").map(Number);
    // The 2D plane (z = 0) is affine only when the perspective row is zero.
    if (
      Math.abs(m[3]) > 1e-6 ||
      Math.abs(m[7]) > 1e-6 ||
      Math.abs(m[11]) > 1e-6 ||
      Math.abs(m[15] - 1) > 1e-6
    ) {
      return null;
    }
    return { a: m[0], b: m[1], c: m[4], d: m[5], tx: m[12], ty: m[13] };
  }
  const matrix = /^matrix\((.+)\)$/.exec(transform);
  if (matrix) {
    const m = matrix[1].split(",").map(Number);
    return { a: m[0], b: m[1], c: m[2], d: m[3], tx: m[4], ty: m[5] };
  }
  const translate3d = /^translate3d\((.+)\)$/.exec(transform);
  if (translate3d) {
    const parts = translate3d[1].split(",").map(Number.parseFloat);
    return { ...IDENTITY, tx: parts[0], ty: parts[1] };
  }
  return null;
};

/** The x/y translation (layout px) of a tile's computed transform. Leaflet
 *  positions tiles with translate3d; the translation is also the origin of the
 *  tile's composited layer, on whose grid the browser rasterizes the clip. */
const transformTranslate = (tile: HTMLElement): { x: number; y: number } | null => {
  const transform = getComputedStyle(tile).transform;
  if (!transform || transform === "none") return { x: 0, y: 0 };
  const translate3d = /^translate3d\((.+)\)$/.exec(transform);
  if (translate3d) {
    const parts = translate3d[1].split(",").map(Number.parseFloat);
    return { x: parts[0], y: parts[1] };
  }
  const matrix = /^matrix\((.+)\)$/.exec(transform);
  if (matrix) {
    const m = matrix[1].split(",").map(Number);
    return { x: m[4], y: m[5] };
  }
  const matrix3d = /^matrix3d\((.+)\)$/.exec(transform);
  if (matrix3d) {
    const m = matrix3d[1].split(",").map(Number);
    return { x: m[12], y: m[13] };
  }
  return null;
};

/** The native inline transform of a tile (Leaflet's own positioning), plus the
 *  translation the snap last wrote, so a later Leaflet repositioning is picked
 *  up as the new native value instead of being overwritten by a stale one. */
type TransformState = {
  native: string;
  applied: { x: number; y: number } | null;
};
const transformStates = new WeakMap<HTMLElement, TransformState>();

/** True when a tile's computed translation still equals the one the snap
 *  wrote (within a sub-pixel epsilon); a different one means Leaflet moved the
 *  tile since the last snap. */
const isSameTranslation = (
  current: { x: number; y: number } | null,
  applied: { x: number; y: number } | null,
): boolean => {
  if (!current || !applied) return false;
  return (
    Math.abs(current.x - applied.x) < 0.01 && Math.abs(current.y - applied.y) < 0.01
  );
};

/** Align every tile in the map container to the device-pixel grid. */
const snapTiles = (map: L.Map): void => {
  const container = map.getContainer();
  const ratio = window.devicePixelRatio;
  if (!container || !Number.isFinite(ratio) || ratio <= 0) return;
  const tiles = [...container.querySelectorAll<HTMLElement>(".leaflet-tile")];
  if (tiles.length === 0) return;

  // Pass 0: restore Leaflet's native geometry. Leaflet positions each tile with
  // an inline transform (translate3d) and sizes it with inline width/height;
  // the snap rewrites the translation, width/height and clip, so restoring the
  // remembered native transform and sizes gives Leaflet's own layout again.
  // Batched before any read so the whole set costs one layout.
  const entries = tiles.map(tile => {
    let native = nativeSizes.get(tile);
    if (!native) {
      native = { width: tile.style.width, height: tile.style.height };
      nativeSizes.set(tile, native);
    }
    let transform = transformStates.get(tile);
    const currentTransform = tile.style.transform;
    const currentTranslate = transformTranslate(tile);
    if (!transform) {
      transform = { native: currentTransform, applied: null };
      transformStates.set(tile, transform);
    } else if (
      transform.applied !== null &&
      !isSameTranslation(currentTranslate, transform.applied)
    ) {
      // Leaflet re-positioned the tile since the last snap: its transform is
      // the new native one.
      transform.native = currentTransform;
      transform.applied = null;
    }
    tile.style.transform = transform.native;
    tile.style.marginLeft = "";
    tile.style.marginTop = "";
    tile.style.clipPath = "";
    // Always assign, including an empty native value: a tile without an inline
    // width must lose the width the previous snap wrote, or the next pass would
    // measure the snap's own output as the native size and drift.
    tile.style.width = native.width;
    tile.style.height = native.height;
    return { tile, native, transform };
  });

  // Pass 1: read. One layout for the whole set, no interleaved writes.
  //
  // getBoundingClientRect is in screen CSS px, which already include the
  // browser zoom, the tile level's zoom scale and any CSS zoom; margins and
  // width are layout px. Per tile, the full screen-to-layout scale is the
  // measured width over the native width (this includes the tile's own
  // transform, which Leaflet uses for translate3d and which a custom tile may
  // also scale). Margins are not multiplied by the tile's own transform, so
  // their conversion divides by the ancestors' scale only.
  const boxes: Box[] = [];
  for (const { tile, native, transform } of entries) {
    const rect = tile.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const nativeWidth = Number.parseFloat(native.width) || tile.offsetWidth;
    const nativeHeight = Number.parseFloat(native.height) || tile.offsetHeight;
    if (!(nativeWidth > 0) || !(nativeHeight > 0)) continue;
    const own = parseOwnTransform(getComputedStyle(tile).transform);
    if (!own) continue;
    const fullScaleX = rect.width / nativeWidth;
    const fullScaleY = rect.height / nativeHeight;
    // unreachable: rect.width > 0 and nativeWidth > 0 already guarantee a
    // positive full scale.
    /* v8 ignore next */
    if (!(fullScaleX > 0) || !(fullScaleY > 0)) continue;
    const isPureTranslate =
      Math.abs(own.a - 1) < 1e-6 &&
      Math.abs(own.b) < 1e-6 &&
      Math.abs(own.c) < 1e-6 &&
      Math.abs(own.d - 1) < 1e-6;
    const isScaleOnly =
      Math.abs(own.b) < 1e-6 && Math.abs(own.c) < 1e-6 && own.a > 0 && own.d > 0;
    boxes.push({
      tile,
      rect,
      transform,
      isPureTranslate,
      isScaleOnly,
      translateX: own.tx,
      translateY: own.ty,
      // Nearest, not outward: a shared edge is ONE real coordinate, so both
      // tiles round it to the same integer and end up exactly adjacent -- no
      // gap and no overlap.
      left: Math.round(rect.left * ratio) / ratio,
      top: Math.round(rect.top * ratio) / ratio,
      right: Math.round(rect.right * ratio) / ratio,
      bottom: Math.round(rect.bottom * ratio) / ratio,
      fullScaleX,
      fullScaleY,
      ancestorScaleX: fullScaleX / own.a,
      ancestorScaleY: fullScaleY / own.d,
    });
  }

  // Pass 2: write. The translation of the tile's inline transform moves a
  // pure-translation tile to the snapped box; it is not a margin, because the
  // browser rasterizes a tile's clip on the grid of the tile's own composited
  // layer, whose origin is that translation. A translation on the device grid
  // keeps the clip rounding on the device grid as well. width/height put the
  // far edge on the grid too. Every value is computed from the restored native
  // rect, never from the previous pass's output.
  //
  // A tile with its own scaled transform keeps its transform and takes the
  // shift in margins, which the own transform does not scale. Its width/height
  // change moves the visible box around `transform-origin`, and the computed
  // origin is resolved to px in browsers (so a percentage origin cannot be told
  // apart from a px one); instead of modelling the origin, the resized tiles
  // are measured again in pass 3 and their margins are derived from the
  // visible box. That costs one extra layout, only when scaled tiles exist.
  const resized: Array<{ box: Box; coverX: number; coverY: number; clip: string }> = [];
  for (const box of boxes) {
    const { tile, rect, left, top, right, bottom } = box;
    const effectiveX = ratio * box.fullScaleX;
    const effectiveY = ratio * box.fullScaleY;
    if (
      Math.abs(effectiveX - Math.round(effectiveX)) < 0.02 &&
      Math.abs(effectiveY - Math.round(effectiveY)) < 0.02
    ) {
      // An integer effective scale: every edge is already a device pixel and
      // the native geometry (restored in pass 0) stands; no clip is needed.
      tile.style.clipPath = "";
      continue;
    }
    // The device-grid box model assumes an axis-aligned tile: a pure
    // translation or a diagonal positive scale. Rotation, skew, mirror and
    // perspective own transforms are left at Leaflet's native geometry: their
    // clip is rotated too, so snapping the bounding box would not place the
    // painted edge on the grid, and rewriting the transform would drop it.
    if (!box.isScaleOnly) continue;
    // One source pixel of the tile image resamples across the element edge, so
    // the boundary pixel of the snapped box alone would still be only partially
    // covered. Grow the box ceil(effective) device px past every edge and clip
    // it back to the snapped box: the visible pixels near an edge sample the
    // image's interior (fully opaque), and painted regions stay exactly the
    // snapped boxes -- disjoint, so semi-transparent tiles do not stack.
    const coverX = Math.ceil(effectiveX) / ratio; // screen CSS px
    const coverY = Math.ceil(effectiveY) / ratio;
    tile.style.width = `${(right - left + 2 * coverX) / box.fullScaleX}px`;
    tile.style.height = `${(bottom - top + 2 * coverY) / box.fullScaleY}px`;
    const epsX = CLIP_EPSILON + layoutSlack(box.fullScaleX * ratio);
    const epsY = CLIP_EPSILON + layoutSlack(box.fullScaleY * ratio);
    const insetX = (coverX + epsX / ratio) / box.fullScaleX;
    const insetY = (coverY + epsY / ratio) / box.fullScaleY;
    const clip = `inset(${insetY}px ${insetX}px ${insetY}px ${insetX}px)`;
    if (box.isPureTranslate) {
      const tx = box.translateX + (left - rect.left - coverX) / box.ancestorScaleX;
      const ty = box.translateY + (top - rect.top - coverY) / box.ancestorScaleY;
      tile.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
      box.transform.applied = { x: tx, y: ty };
      tile.style.marginLeft = "";
      tile.style.marginTop = "";
      tile.style.clipPath = clip;
      continue;
    }
    resized.push({ box, coverX, coverY, clip });
  }

  // Pass 3: place the resized (own-scaled) tiles from their visible box. The
  // reads come after all the width/height writes above, so the whole set costs
  // one layout; margins are in ancestor units because the tile's own transform
  // does not scale them.
  for (const { box, coverX, coverY, clip } of resized) {
    const { tile, left, top } = box;
    const grown = tile.getBoundingClientRect();
    tile.style.marginLeft = `${(left - grown.left - coverX) / box.ancestorScaleX}px`;
    tile.style.marginTop = `${(top - grown.top - coverY) / box.ancestorScaleY}px`;
    tile.style.clipPath = clip;
  }
};

/** Put every tile back to Leaflet's native geometry (used on unload). */
const restoreTiles = (container: HTMLElement | null): void => {
  if (!container) return;
  for (const tile of container.querySelectorAll<HTMLElement>(".leaflet-tile")) {
    const native = nativeSizes.get(tile);
    if (!native) continue;
    const transform = transformStates.get(tile);
    // unreachable: transformStates is filled in the same pass as nativeSizes,
    // so a tile with a remembered size always has a remembered transform.
    /* v8 ignore next */
    if (transform) {
      tile.style.transform = transform.native;
      transform.applied = null;
    }
    tile.style.marginLeft = "";
    tile.style.marginTop = "";
    tile.style.clipPath = "";
    // Always assign, including an empty native value (see pass 0).
    tile.style.width = native.width;
    tile.style.height = native.height;
  }
};

/** Per-map snap state. `perMap` owns the one-instance lifecycle: it creates
 *  this state on first use, retires it on map unload, and makes a reloaded map
 *  object start clean. */
type SnapState = {
  readonly map: L.Map;
  readonly container: HTMLElement | null;
  /** Cancels a queued snap frame, or null when none is pending. */
  cancel: (() => void) | null;
  /** The tile-layer listeners bound by this state, so they can be unbound on
   *  `layerremove` and on map unload. A layer added again is re-bound once. */
  readonly layers: Map<L.GridLayer, () => void>;
  handlers: MapEventHandlers;
};

/** True while Leaflet runs a zoom animation.
 *
 *  The flag is Leaflet's own private state (no public API exposes it, same as
 *  the pane internals read in core/layer/runtime/pane.ts). Reading it is
 *  deliberate: tracking zoomstart/zoomend ourselves would leave the gate shut
 *  forever if a zoomend were ever missed, while Leaflet always clears its flag
 *  when the animation ends or is stopped.
 *
 *  Residual risk: Leaflet's continuous pinch (startAnim = false) does not set
 *  `_animatingZoom`, so a tileload during a pinch can schedule a snap while the
 *  panes are still being transformed. The snap is idempotent and every settled
 *  event (moveend / zoomend) re-snaps from the native geometry, so a transient
 *  mid-pinch snap is corrected once the gesture ends. */
const isZoomAnimating = (map: L.Map): boolean =>
  (map as L.Map & { _animatingZoom?: boolean })._animatingZoom === true;

/** Coalesce snaps to one per animation frame, however many events fired. */
const scheduleSnap = (state: SnapState): void => {
  // A zoom animation keeps moving and scaling the panes; a snap written mid
  // animation would be measured against a transient transform.
  if (isZoomAnimating(state.map)) return;
  if (state.cancel) return;
  // A synchronous host (and the unit-test frame stub) can run the callback
  // before nextFrame returns; only remember the handle if it is still pending.
  let ran = false;
  const cancel = nextFrame(() => {
    ran = true;
    state.cancel = null;
    // The flag can start after the frame was queued: re-check at callback time
    // so a zoom that began in between is not measured mid-flight.
    if (isZoomAnimating(state.map)) return;
    snapTiles(state.map);
  });
  if (!ran) state.cancel = cancel;
};

/** Snap whenever a tile layer loads tiles: the initial view and newly loaded
 *  tiles during a pan have no moveend after them. */
const watchLayer = (state: SnapState, layer: L.Layer): void => {
  if (!(layer instanceof L.GridLayer) || state.layers.has(layer)) return;
  const onTiles = (): void => scheduleSnap(state);
  state.layers.set(layer, onTiles);
  // Layer listeners are not map listeners: the layer is owned by Leaflet's map
  // and is unbound on layerremove and on map unload below.
  // listener-exempt: paired with layer.off("load tileload", onTiles) on remove/unload.
  layer.on("load tileload", onTiles);
};

/** Unbind the tile-layer listeners of a layer removed from the map. */
const unwatchLayer = (state: SnapState, layer: L.Layer): void => {
  if (!(layer instanceof L.GridLayer)) return;
  const onTiles = state.layers.get(layer);
  if (!onTiles) return;
  state.layers.delete(layer);
  layer.off("load tileload", onTiles);
};

const states = perMap<L.Map, SnapState>(
  map => {
    const state: SnapState = {
      map,
      container: map.getContainer(),
      cancel: null,
      layers: new Map(),
      handlers: [],
    };
    const handlers: MapEventHandlers = [
      ...SNAP_EVENTS.map(
        event => [event, () => scheduleSnap(state)] as [string, () => void],
      ),
      [
        "layeradd",
        event =>
          watchLayer(state, (event as L.LeafletEvent & { layer: L.Layer }).layer),
      ],
      [
        "layerremove",
        event =>
          unwatchLayer(state, (event as L.LeafletEvent & { layer: L.Layer }).layer),
      ],
    ];
    state.handlers = handlers;
    bindMapEvents(map, handlers);
    map.eachLayer(layer => watchLayer(state, layer as L.Layer));
    state.container?.classList.add(TILE_SNAP_CLASS);
    // The tiles may already be settled when the control is added: queue one
    // coalesced snap for the initial state instead of waiting for an event.
    scheduleSnap(state);
    return state;
  },
  {
    onUnload: state => {
      state.cancel?.();
      state.cancel = null;
      unbindMapEvents(state.map, state.handlers);
      for (const [layer, onTiles] of state.layers) {
        layer.off("load tileload", onTiles);
      }
      state.layers.clear();
      restoreTiles(state.container);
      state.container?.classList.remove(TILE_SNAP_CLASS);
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
