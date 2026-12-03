// ExportControl export session pipeline — doExport through cleanup.
// Function expressions are installed on ExportManager.prototype so `this` is
// the manager and instance spies stay interceptable.
import * as CONST from "./const.js";
import type { ExportManager } from "./manager.js";
import { ExportRenderer, isCorsBlocked } from "./renderer/index.js";
import type { CropRect } from "./type.js";
import { resolveExportBackground } from "./util.js";
import {
  EVENTS,
  INTENT_VIA,
  ORIGIN_KIND,
  SettledOperation,
  publish,
} from "#core/event/index.js";
import { type GeoBounds, boundsToRect } from "#core/geo/index.js";
import { guardBlocked } from "#core/lifecycle/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import { dom } from "#platform/dom.js";
import { download } from "#platform/download.js";
import { fullscreenSurface, onFullscreenSurfaceChange } from "#platform/fullscreen.js";
import { createScopedTranslator } from "#platform/locale.js";
import { createLogger } from "#platform/log.js";
import { nextFrame } from "#platform/throttle.js";
import { PANEL_CLASS } from "#ui/index.js";

// CONFIG is a free variable from the IIFE template wrapper (see BaseControl._template).
const T = createScopedTranslator(CONFIG);
const log = createLogger(CONFIG.name);

/** Format a progress percentage with the locale text, for the persistent hint. */
const formatProgress = (percent: number) => {
  const pct = String(percent);
  return T("status_progress").replace(/\{pct\}/g, pct);
};

/**
 * Encode a rendered canvas to a Blob, resolving to `null` when encoding fails.
 * `toBlob` already encodes the raster exactly once, so this is deliberately
 * thin — the cost being removed was the `toDataURL` base64 round-trip that
 * used to encode the same pixels again for the transient preview.
 */
const canvasToBlob = (
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality?: number,
): Promise<Blob | null> =>
  new Promise(resolve => {
    canvas.toBlob(b => resolve(b), mimeType, quality);
  });

const doExport = function (this: ExportManager) {
  if (this.isExporting || !this.cropState) return;
  // Symmetric lock with the other interactive components (measure / focus).
  if (guardBlocked(this.map, CONFIG.name, T("blocked"), CONST.EXPORT_BLOCKERS(T))) {
    return;
  }
  this.lastTileFailures = null;
  this.lastRenderStats = null;
  // Start as one operation. MODE_CHANGE and BEFORE_EXPORT are *notifications*
  // (see EVENT_POLICY): listeners all run, consumer failures are recorded to
  // the diagnostic log, and an observer cannot derail the start — the export
  // is committed from here on. setExportPhase() owns the mode claim, so the
  // phase and the ModeManager cannot disagree.
  this.setExportPhase("exporting");
  // Every render this pipeline starts belongs to this generation; abortExport()
  // bumps it, so callbacks from a retired render are dropped.
  const token = ++this.renderToken;
  publish(
    this.events,
    EVENTS.BEFORE_EXPORT,
    { component: CONFIG.name },
    { kind: ORIGIN_KIND.INTENT, via: INTENT_VIA.PANEL },
  );
  const r = Object.assign({}, this.cropState.rect);
  const geoBounds = this.cropState.geoBounds;
  if (geoBounds) {
    this.saveBounds(geoBounds);
    this.savedBounds = geoBounds;
  }
  this.removeCropBox();

  this.mountExportBlocker();
  // Lock map interactions (pan/zoom) so layer positions stay stable.
  this.lockMap();

  let scaleValue = CONFIG.scale;
  if (typeof scaleValue !== "number" || isNaN(scaleValue)) {
    scaleValue = window.devicePixelRatio || 1;
  }
  const bg = resolveExportBackground(this.mapContainer);

  // Abort if pixel limit is exceeded (warning already shown by showHintWithInfo).
  if (this.pixelOverLimit) {
    // Clear all of this component's hints first. The crop-box size/limit
    // hints are PERSIST (duration 0 sets no timer), so they would otherwise
    // outlive the export and sit on top of whatever status appears next.
    this.map.foliplus!.hint.clear(CONFIG.name);
    this.unlockMap();
    this.endExport();
    return;
  }

  // Clear the crop-box hints before showing the exporting status, so the
  // status isn't announced on top of a stale "100 × 100 px" label. They are
  // PERSIST (duration 0 sets no timer), so nothing else removes them once
  // the box is gone — they'd outlive the export entirely, the same registry
  // leak as the object-URL one.
  this.map.foliplus!.hint.clear(CONFIG.name, "size");
  this.map.foliplus!.hint.clear(CONFIG.name, "limit");

  this.showGlobalHint(T("status_exporting"), HINT_DURATION.PERSIST, true);

  // Progress callback: format the percentage with locale text and refresh
  // the persistent hint.  render() reports 0..90 over the drawing passes;
  // this callback owns the final stretch, so 100 is reserved for the
  // download having started rather than the tiles having finished.
  const onProgress = (percent: number) => {
    if (token !== this.renderToken) return;
    this.showGlobalHint(formatProgress(percent), HINT_DURATION.PERSIST, true);
  };

  const vpW = this.mapContainer.clientWidth;
  const vpH = this.mapContainer.clientHeight;
  const needsBigger =
    r.width > vpW * 1.02 ||
    r.height > vpH * 1.02 ||
    r.left < -vpW * 0.02 ||
    r.top < -vpH * 0.02 ||
    r.left + r.width > vpW * 1.02 ||
    r.top + r.height > vpH * 1.02;

  if (needsBigger && geoBounds?.nw) {
    this.enlargeAndRender(r, scaleValue, bg, geoBounds, vpW, vpH, onProgress);
  } else void this.doRender(r, scaleValue, bg, geoBounds, onProgress);
};

/** Render the crop area to a canvas and trigger download.  Returns the
 *  render promise so callers (e.g. enlargeAndRender) can chain work
 *  after the render completes. */
const doRender = function (
  this: ExportManager,
  r: CropRect,
  scaleValue: number,
  bg: string | undefined,
  geoBounds: GeoBounds | undefined,
  onProgress?: (percent: number) => void,
) {
  // The generation this render belongs to. abortExport() bumps the counter, so
  // a canvas or failure delivered after teardown is dropped instead of reaching
  // a control that is going away.
  const token = this.renderToken;
  // Hide-pass only (CONTROL list, same as main): control host + this bar.
  // Not traversal skip — content canvases stay measurable for layerInfo.canvas.
  const hideEls = this.mapContainer.querySelectorAll(CONST.SEL.CONTROL);
  hideEls.forEach(el => el.classList.add(PANEL_CLASS.HIDDEN));
  // Force a synchronous layout so getBoundingClientRect() in the
  // render passes sees the final positions after hiding controls.
  void this.mapContainer.offsetHeight;

  if (geoBounds?.nw) {
    const rect = boundsToRect(this.map, geoBounds);
    r.left = rect.left;
    r.top = rect.top;
    r.width = rect.width;
    r.height = rect.height;
  }

  const renderer = new ExportRenderer(this.map);
  const live = (): boolean => token === this.renderToken;
  // A retired render's canvas must not reach onRenderSuccess (that downloads),
  // but its hide-pass still has to be undone.
  const drop = () => hideEls.forEach(el => el.classList.remove(PANEL_CLASS.HIDDEN));
  return renderer
    .render(r, scaleValue, bg ?? undefined, geoBounds, onProgress)
    .then(canvas => {
      if (!live()) {
        drop();
        return;
      }
      this.lastTileFailures = renderer.tileFailures;
      this.lastRenderStats = renderer.lastStats;
      this.onRenderSuccess(canvas, hideEls);
    })
    .catch(err => {
      if (!live()) {
        drop();
        return;
      }
      this.onRenderError(err, hideEls);
    });
};

/** Enlarge the container for over-size exports and render. */
const enlargeAndRender = function (
  this: ExportManager,
  r: CropRect,
  scaleValue: number,
  bg: string | undefined,
  geoBounds: GeoBounds,
  vpW: number,
  vpH: number,
  onProgress?: (percent: number) => void,
) {
  // The generation this enlarged render belongs to: the frame it schedules
  // lands after the caller, so it re-checks the token before starting.
  const token = this.renderToken;
  const savedStyles: Record<string, string> = {};
  const style = this.mapContainer.style;
  const styleProps = ["width", "height", "min-height", "max-height", "overflow"];
  styleProps.forEach(p => {
    savedStyles[p] = style.getPropertyValue(p);
  });
  const savedCenter = this.map.getCenter();
  const savedZoom = this.map.getZoom();
  const savedAnim = this.map.options.zoomAnimation;
  this.map.options.zoomAnimation = false;

  const bigW = Math.max(vpW, r.left + r.width) + CONST.CROP.CONTAINER_PADDING;
  const bigH = Math.max(vpH, r.top + r.height) + CONST.CROP.CONTAINER_PADDING;
  this.mapContainer.style.width = `${Math.ceil(bigW)}px`;
  this.mapContainer.style.height = `${Math.ceil(bigH)}px`;
  this.mapContainer.style.minHeight = `${Math.ceil(bigH)}px`;
  this.mapContainer.style.overflow = "hidden";

  const cropCenter = L.latLngBounds(
    L.latLng(geoBounds.nw.lat, geoBounds.nw.lng),
    L.latLng(geoBounds.se.lat, geoBounds.se.lng),
  ).getCenter();

  const restore = () => {
    this.map.options.zoomAnimation = savedAnim;
    Object.keys(savedStyles).forEach(p => {
      this.mapContainer.style.setProperty(p, savedStyles[p]);
    });
    this.map.invalidateSize(false);
    this.map.setView(savedCenter, savedZoom, { animate: false });
  };

  // Resize container and center the map on the crop area.
  // Both invalidateSize and setView are synchronous (animate: false),
  // so the map state is updated immediately.  A single rAF ensures the
  // browser has applied the layout changes before we render.
  this.map.invalidateSize(false);
  this.map.setView(cropCenter, savedZoom, { animate: false });
  nextFrame(() => {
    void this.mapContainer.offsetHeight; // Force synchronous reflow
    if (token !== this.renderToken) {
      // Aborted between scheduling and this frame: restore the enlarged
      // container and never start the render.
      restore();
      return;
    }
    void this.doRender(r, scaleValue, bg, geoBounds, onProgress)
      .finally(restore)
      .catch(() => undefined);
  });
};

/** Handle successful render: show preview and trigger downloads. */
const onRenderSuccess = function (
  this: ExportManager,
  canvas: HTMLCanvasElement,
  hideEls: NodeListOf<Element>,
) {
  hideEls.forEach(el => el.classList.remove(PANEL_CLASS.HIDDEN));
  this.removeExportOverlay();
  this.unlockMap();
  // The persistent hint already reads "Exporting map... (N%)" from the
  // last render() report, and it never expires — so the encode phase
  // between here and the download is not label-less, and it does not read
  // as finished.  100 stays reserved for claimDownload, where the file
  // actually goes out.
  // Awaited inline so a rejection cannot escape as an unhandled promise
  // rejection — endExport() has to run on every path or the map stays
  // locked behind the blocker overlay.
  void this.finishExport(canvas);
};

const finishExport = async function (this: ExportManager, canvas: HTMLCanvasElement) {
  const name = this.config.filename;
  try {
    // Encode once into a Blob shared by the preview and the download. The
    // old canvas.toDataURL() encoded the full raster into a base64 string
    // for the preview, and toBlob() then encoded the same pixels a second
    // time — on an HD export that base64 round-trip is a multi-tens-of-MB
    // string copy and was the dominant chunk of the click-to-download delay.
    const format = CONST.currentFormat();
    const blob = await canvasToBlob(canvas, format.mime, this.config.quality);
    if (!blob) {
      this.showGlobalHint(T("status_fail") + T("err_gen_fail"), HINT_DURATION.LONG);
      return;
    }
    this.showPreview(blob);
    // GeoTIFF needs embedded georeferencing, so it ships as its own
    // container file; every other format is the encoded blob itself.
    if (format.geotiff) await this.downloadGeoTiff(canvas, name);
    else this.claimDownload(blob, `${name}.${format.ext}`);
    // A layer whose tiles predominantly failed (e.g. a tile source that
    // rejects CORS requests) leaves a hole in the image — say so instead of
    // a bare success, then clear the stats so the next export starts clean.
    const blocked = (this.lastTileFailures ?? []).some(isCorsBlocked);
    this.lastTileFailures = null;
    this.showGlobalHint(
      blocked ? T("status_partial") : T("status_success"),
      HINT_DURATION.LONG,
    );
  } catch (err) {
    // Any step can throw (createObjectURL, encoding, download anchor). A
    // leaked rejection would otherwise skip endExport below and leave the
    // map locked with the blocker overlay on screen.
    this.showGlobalHint(T("status_fail") + T("err_gen_fail"), HINT_DURATION.LONG);
    log.warn("export failed:", err);
  } finally {
    try {
      this.endExport();
    } catch (err) {
      // Async pipe: cleanup already happened; surface the consumer bug without
      // turning it into an unhandled rejection.
      log.warn("export cleanup consumer failed:", err);
    }
  }
};

/**
 * Start the download, claiming the 100 the user expects on the way in.
 * render() stops at 90 because the canvas still has to be encoded before
 * it can be saved — that encode is the delay the user sees with nothing
 * happening.  Claiming the 100 here means a full bar means the file is
 * actually going out, and the label shown in the meantime says what the
 * browser is doing.
 */
const claimDownload = function (this: ExportManager, blob: Blob, filename: string) {
  this.showGlobalHint(formatProgress(100), HINT_DURATION.PERSIST, true);
  download(blob, filename);
};

/** Show the transient preview overlay for an encoded export artifact.
 *  Click to dismiss early, otherwise auto-dismiss after SHORT.
 *
 *  The auto-dismiss is a named timer on the manager's own owner, not a bare
 *  `setTimeout`: the preview outlives the export, so a control torn down in
 *  between used to leave the callback to run against a dead manager. */
const showPreview = function (this: ExportManager, blob: Blob) {
  const prevImg = dom.el("img", {
    class: CONST.CLASSES.PREVIEW,
    src: URL.createObjectURL(blob),
    parent: fullscreenSurface(this.mapContainer),
  }) as HTMLImageElement;
  // Mount on the covering surface for this map (native fullscreen element
  // when active, this map's pseudo-fullscreen container when set), not
  // <body>: only the surface's subtree is rendered during a fullscreen
  // session (either kind), so a body-mounted overlay would be invisible.
  // Passing the map container scopes the pseudo lookup to THIS map, so a
  // preview on one map does not land on a sibling map's pseudo container.
  const dismissPreview = () => {
    // listener-exempt: the transient preview removes its own click handler.
    prevImg.removeEventListener("click", dismissPreview);
    prevImg.remove();
    URL.revokeObjectURL(prevImg.src);
  };
  // listener-exempt: click dismissal is owned by the export session.
  prevImg.addEventListener("click", dismissPreview);
  this.timers.timeout("preview", dismissPreview, HINT_DURATION.SHORT);
};

/** Release the export state: clear mode/isExporting, remove the blocker
 *  overlay, then emit AFTER_EXPORT settled. Runs on both the success and
 *  failure paths — forgetting it strands `isExporting === true` with map
 *  interaction disabled and the overlay still on screen.
 *
 *  Local cleanup runs before the broadcast on purpose: a subscriber throwing
 *  must not skip the blocker removal. The first failure is raised afterwards
 *  for sync callers; the async pipeline catches and logs it (an unhandled
 *  rejection would be worse than a logged consumer bug). */
const endExport = function (this: ExportManager) {
  // Local cleanup first: isExporting/mode/blocker must not depend on whether
  // a subscriber throws. AFTER_EXPORT is terminal — every listener runs, then
  // the first failure is raised (MODE_CHANGE here is a notification and
  // cannot derail the cleanup).
  const operation = new SettledOperation(this.events);
  this.setExportPhase("idle");
  this.removeExportOverlay();
  operation.emit(
    EVENTS.AFTER_EXPORT,
    { component: CONFIG.name },
    { kind: ORIGIN_KIND.INTENT, via: INTENT_VIA.PANEL },
  );
  operation.throwIfFailed();
};

/**
 * Export a GeoTIFF file with embedded georeferencing.
 * Canvas pixel data is written as an RGB GeoTIFF with ModelTiepoint
 * and ModelPixelScale tags for WGS84 (EPSG:4326).
 * Falls back to a plain image download if geo bounds are unavailable.
 */
const downloadGeoTiff = function (
  this: ExportManager,
  canvas: HTMLCanvasElement,
  name: string,
) {
  // doExport() clears cropState via removeCropBox() before the render
  // callback fires, so cropState.geoBounds is gone by the time we
  // reach downloadGeoTiff.  Use the geoBounds saved in doExport
  // (this.savedBounds) as the primary source, falling back to
  // cropState.geoBounds for programmatic/called-outside-export use.
  const geoBounds = this.savedBounds ?? this.cropState?.geoBounds;
  if (!geoBounds?.nw || !geoBounds?.se) {
    // GeoTIFF requires geo bounds — without them we can't embed
    // georeferencing.  Show a hint instead of silently falling back.
    this.showGlobalHint(T("err_geotiff_geo"), HINT_DURATION.LONG);
    return;
  }
  if (canvas.width <= 0 || canvas.height <= 0) {
    this.showGlobalHint(T("err_gen_fail"), HINT_DURATION.LONG);
    return;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    this.showGlobalHint(T("err_gen_fail"), HINT_DURATION.LONG);
    return;
  }
  let imageData;
  try {
    imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  } catch {
    // Canvas may be tainted by cross-origin images (e.g. tiles from a
    // server without CORS headers).  getImageData throws SecurityError
    // and we cannot extract pixel data for the GeoTIFF.
    this.showGlobalHint(T("err_geotiff_canvas"), HINT_DURATION.LONG);
    return;
  }
  const rgba = imageData.data;

  const rgb = new Uint8Array(canvas.width * canvas.height * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    rgb[j] = rgba[i];
    rgb[j + 1] = rgba[i + 1];
    rgb[j + 2] = rgba[i + 2];
  }

  const pixelWidth = (geoBounds.se.lng - geoBounds.nw.lng) / canvas.width;
  const pixelHeight = (geoBounds.se.lat - geoBounds.nw.lat) / canvas.height;

  // geotiff.js 3.x's writeArrayBuffer writes pixel data verbatim — the
  // Compression tag is stored but the data is not actually encoded, so
  // raw RGB GeoTIFFs are 3 bytes/pixel and very large for HD exports
  // (e.g. 1920×1080 ≈ 6 MB).  Compress the RGB buffer ourselves with
  // DEFLATE (TIFF code 8, native in QGIS/GDAL/ArcGIS) and hand the
  // pre-compressed bytes to writeArrayBuffer, which treats them as the
  // image's strip data.
  const compressed = pako.deflateRaw(rgb);
  const tiffBuffer = GeoTIFF.writeArrayBuffer(compressed, {
    width: canvas.width,
    height: canvas.height,
    ModelTiepoint: [0, 0, 0, geoBounds.nw.lng, geoBounds.nw.lat, 0],
    ModelPixelScale: [pixelWidth, pixelHeight, 0],
    GeographicTypeGeoKey: 4326,
    Compression: 8,
    SamplesPerPixel: [3],
    BitsPerSample: [8, 8, 8],
    PhotometricInterpretation: 2,
  });

  const blob = new Blob([tiffBuffer], { type: "image/tiff" });
  this.claimDownload(blob, `${name}.${CONST.EXPORT_FORMAT_SPEC.geotiff.ext}`);
};

/** Handle render failure. */
const onRenderError = function (
  this: ExportManager,
  err: Error,
  hideEls: NodeListOf<Element>,
) {
  hideEls.forEach(el => el.classList.remove(PANEL_CLASS.HIDDEN));
  // Local cleanup cannot depend on a subscriber: unlock, drop the blocker,
  // clear mode/isExporting even when AFTER_EXPORT throws. endExport owns the
  // settled broadcast and the state reset; this path only adds the map unlock
  // and the failure hint.
  this.unlockMap();
  try {
    this.endExport();
  } catch (consumerError) {
    log.warn("export cleanup consumer failed:", consumerError);
  }
  log.error(`${T("err_render")}:`, err);
  this.showGlobalHint(T("status_fail") + (err.message || ""), HINT_DURATION.LONG);
};

/** Mount the physical export shield on the covering surface and follow that
 *  surface across native/pseudo fullscreen transitions. Kept as its own method
 *  so the re-seat contract can be tested without running the whole render. */
const mountExportBlocker = function (this: ExportManager): void {
  // Not inside the map container: pointer-events:none on a parent blocks child
  // elements from receiving events regardless of their own setting. The
  // overlay catches ALL mouse events (hover, click, drag) during export so
  // Leaflet's JS listeners on SVG paths cannot trigger hover highlights.
  this.exportOverlay = dom.el("div", {
    class: CONST.CLASSES.EXPORT_BLOCKER,
    parent: fullscreenSurface(this.mapContainer),
  });
  this.exportOverlayCleanup = onFullscreenSurfaceChange(() => {
    const overlay = this.exportOverlay;
    if (!overlay) return;
    const next = fullscreenSurface(this.mapContainer);
    if (overlay.parentElement !== next) next.appendChild(overlay);
  });
};

/** Remove the physical export overlay to restore mouse interaction. */
const removeExportOverlay = function (this: ExportManager) {
  this.exportOverlayCleanup?.();
  this.exportOverlayCleanup = null;
  if (this.exportOverlay) {
    this.exportOverlay.remove();
    this.exportOverlay = null;
  }
};

/**
 * Stop the export session from outside the pipeline: teardown, and any future
 * programmatic cancel. Bumps the render generation first so a canvas or
 * progress callback already queued cannot touch the control, then releases
 * exactly what the exporting phase owns — the map lock, the blocker and the
 * mode claim. Idle and crop sessions own none of that: crop teardown is
 * removeCropBox's job, and aborting idle must not publish AFTER_EXPORT for an
 * export that never started.
 */
const abortExport = function (this: ExportManager) {
  const exporting = this.exportPhase === "exporting" || this.isExporting;
  this.renderToken += 1;
  this.removeExportOverlay();
  if (!exporting) return;
  this.unlockMap();
  this.endExport();
};

/** Method table installed on ExportManager.prototype. */
const sessionMethods = {
  abortExport,
  claimDownload,
  doExport,
  doRender,
  downloadGeoTiff,
  endExport,
  enlargeAndRender,
  finishExport,
  mountExportBlocker,
  onRenderError,
  onRenderSuccess,
  removeExportOverlay,
  showPreview,
};

export { canvasToBlob, sessionMethods };
