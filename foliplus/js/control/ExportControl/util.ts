// control/ExportControl/util — canvas image/text helpers behind the export preview, each failure path closing what it opened.
import * as CONST from "./const.js";
import type { GeoBounds } from "#core/geo/index.js";
import { createScopedTranslator } from "#platform/locale.js";

// CONFIG is a free variable from the IIFE template wrapper (see BaseControl._template).
const translate = createScopedTranslator(CONFIG);

/** Test whether a rectangle intersects the visible crop area. */
const isVisible = (
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  cw: number,
  ch: number,
) => !(dx + dw < 0 || dy + dh < 0 || dx > cw || dy > ch);

/** Fetch a remote image as an ImageBitmap (CORS mode), used once then closed.
 *  Tiles are drawn once and discarded; sprites are deduped per-render in
 *  renderer.ts via a local map.  A bitmap created on the failure path is
 *  closed before returning so nothing is ever leaked.
 *
 *  `onError` is how a caller turns a silent miss into a reported one: every
 *  failure path (non-OK response, network/CORS rejection, decode error) calls
 *  it with the error before returning null. Callers that only need the bitmap
 *  (tile loading) can omit it. */
const loadImageBitmap = async (url: string, onError?: (error: unknown) => void) => {
  let bitmap: ImageBitmap | null = null;
  try {
    const resp = await fetch(url, {
      mode: "cors",
      cache: "force-cache",
      signal: AbortSignal.timeout(CONST.TIMING.TIMEOUT as number),
    });
    if (!resp.ok) {
      onError?.(new Error(`HTTP ${resp.status}`));
      return null;
    }
    const blob = await resp.blob();
    bitmap = await createImageBitmap(blob);
    return bitmap;
  } catch (error) {
    onError?.(error);
    if (bitmap) {
      try {
        bitmap.close();
      } catch {
        /* already closed */
      }
    }
    return null;
  }
};

/** Load an HTMLImageElement from a URL (or data URI).  Detaches
 *  event handlers on both success and error so the Image can be GC'd.
 *  If `src` is an object URL, revokes it on error to free the blob. */
const loadImage = (src: string, crossOrigin?: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const i = new Image();
    if (crossOrigin) i.crossOrigin = crossOrigin;
    // listener-exempt: one-shot image load handler, self-detached on fire (i.onload = null)
    i.onload = () => {
      i.onload = null;
      i.onerror = null;
      resolve(i);
    };
    // listener-exempt: one-shot image error handler, self-detached on fire (i.onerror = null)
    i.onerror = () => {
      i.onload = null;
      i.onerror = null;
      if (src.startsWith("blob:")) {
        try {
          URL.revokeObjectURL(src);
        } catch {
          /* ignore */
        }
      }
      reject(new Error(translate("err_image_load")));
    };
    i.src = src;
  });

/** Wait for a font spec to be ready for canvas text rendering. */
const ensureFont = async (fontSpec: string) => {
  try {
    await document.fonts.load(fontSpec);
  } catch {
    /* try anyway */
  }
  if (!document.fonts.check(fontSpec)) {
    try {
      await document.fonts.ready;
    } catch {
      /* skip */
    }
  }
};

/** The one transparent-colour judgement for the export pipeline: a computed
 *  colour is transparent exactly when the browser serialises it as the
 *  `transparent` keyword or as zero-alpha rgba. Both spellings are checked
 *  here and nowhere else — a second copy of the pair can drift from how the
 *  host browser serialises alpha. */
const isTransparentColor = (color: string | null | undefined): boolean =>
  !color || color === "transparent" || color === "rgba(0, 0, 0, 0)";

/** Read the map container's computed background color, returning `undefined`
 *  for transparent values so the export canvas is not over-filled.  This is the
 *  single source of truth for "what the user sees" — Leaflet's default #ddd
 *  or whatever a color basemap sets.  Kept as a pure function so the
 *  transparent / opaque branching can be unit-tested in isolation. */
const resolveExportBackground = (container: HTMLElement): string | undefined => {
  const color = window.getComputedStyle(container).backgroundColor;
  if (isTransparentColor(color)) {
    return undefined;
  }
  return color;
};

/**
 * GeoTIFF georeferencing tags for a north-up WGS84 raster.
 *
 * `geoBounds` is the crop box (NW/SE corners) and `width`/`height` are the
 * rendered canvas in pixels, whose row 0 is the northern edge.  ModelPixelScale
 * is the pixel size in model units as a positive magnitude: GeoTIFF readers
 * derive the southward row step as the negated Y scale (GDAL `gt[5]`,
 * geotiff.js `getResolution()`), so a negative Y scale declares a south-up
 * raster and flips the image vertically.  ModelTiepoint maps raster (0, 0) —
 * the outer corner of the first pixel under the default PixelIsArea — to the
 * NW corner in (longitude, latitude) order.
 */
const resolveGeoTiffModelTags = (
  geoBounds: GeoBounds,
  width: number,
  height: number,
) => {
  const pixelWidth = (geoBounds.se.lng - geoBounds.nw.lng) / width;
  const pixelHeight = (geoBounds.nw.lat - geoBounds.se.lat) / height;
  return {
    ModelTiepoint: [0, 0, 0, geoBounds.nw.lng, geoBounds.nw.lat, 0],
    ModelPixelScale: [pixelWidth, pixelHeight, 0],
  };
};

/**
 * True when the node itself is export-excluded, or sits under a marked
 * ancestor (chrome host trees). Shared by the pane-canvas, marker, and SVG
 * passes for the "self or ancestor" rule. A marked SVG root drops the whole
 * svg (the SVG pass draws whole roots), while within an unmarked svg the
 * clone prune removes marked nodes.
 */
const isExportExcluded = (el: Element): boolean =>
  el.matches(CONST.SEL.SKIP_EXPORT) || el.closest(CONST.SEL.SKIP_EXPORT) != null;

/** The export scale, resolved once for every consumer: the configured scale
 *  when it is a number and not NaN — a non-finite value such as Infinity is
 *  passed through unchanged; the pixel limit then rejects it only when
 *  `max_pixels` is configured (`max_pixels != null` — a null limit disables
 *  the check) — else the device pixel ratio (or 1). The pixel limit and the
 *  renderer must judge the same exported size, so both read the scale from
 *  here. */
const resolveExportScale = (): number => {
  const scale = CONFIG.scale;
  return typeof scale === "number" && !Number.isNaN(scale)
    ? scale
    : window.devicePixelRatio || 1;
};

/** The exported image size for a crop rect, computed exactly as the renderer
 *  computes it (`sw = round(width*scale)`, `sh = round(height*scale)`), so
 *  the pixel limit judges the image that will actually be produced. */
const exportedPixelSize = (
  r: { width: number; height: number },
  scale: number,
): { width: number; height: number } => ({
  width: Math.round(r.width * scale),
  height: Math.round(r.height * scale),
});

export {
  isTransparentColor,
  isVisible,
  loadImageBitmap,
  loadImage,
  ensureFont,
  resolveExportBackground,
  resolveGeoTiffModelTags,
  isExportExcluded,
  resolveExportScale,
  exportedPixelSize,
};
