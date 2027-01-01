// control/ExportControl/session — export session pipeline from startExport through cleanup
// ExportControl export session pipeline — startExport through cleanup.
// Bodies take the ExportHost; composition.ts binds one host and the manager's
// explicit class methods delegate here, so cross-part calls stay spyable.
import * as CONST from "./const.js";
import type { ExportHost } from "./host.js";
import { ExportRenderer, isCorsBlocked } from "./renderer/index.js";
import { type CropRect, EXPORT_PHASE } from "./type.js";
import {
  resolveExportBackground,
  resolveExportScale,
  resolveGeoTiffModelTags,
} from "./util.js";
import { EVENTS } from "#core/event/index.js";
import { type GeoBounds, boundsToRect } from "#core/geo/index.js";
import { componentNameOf, guardBlocked } from "#core/lifecycle/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import { dom } from "#platform/dom.js";
import { download } from "#platform/download.js";
import { fullscreenSurface, onFullscreenSurfaceChange } from "#platform/fullscreen.js";
import { createScopedTranslator } from "#platform/locale.js";
import { createLogger } from "#platform/log.js";
import { nextFrame } from "#platform/throttle.js";
import { PANEL_CLASS } from "#ui/index.js";

// CONFIG is a free variable from the IIFE template wrapper (see BaseControl._template).
const translate = createScopedTranslator(CONFIG);
const log = createLogger(CONFIG.name);

/** Format a progress percentage with the locale text, for the persistent hint. */
const formatProgress = (percent: number) => {
  const pct = String(percent);
  return translate("status_progress").replace(/\{pct\}/g, pct);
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

const startExport = (m: ExportHost) => {
  if (m.isExporting || !m.cropState) return;
  // Symmetric lock with the other interactive components (measure / focus).
  if (
    guardBlocked(
      m.map,
      CONFIG.name,
      translate("blocked"),
      CONST.exportBlockers(translate),
    )
  ) {
    return;
  }
  m.lastTileFailures = null;
  m.lastRenderStats = null;
  // Start as one operation. MODE_CHANGED and EXPORT_STARTED are *notifications*
  // (see EVENT_POLICY): listeners all run, consumer failures are recorded to
  // the diagnostic log, and an observer cannot derail the start — the export
  // is committed from here on. setExportPhase() owns the mode claim, so the
  // phase and the ModeManager cannot disagree.
  m.setExportPhase(EXPORT_PHASE.EXPORTING);
  // Every render this pipeline starts belongs to this generation; abortExport()
  // bumps it, so callbacks from a retired render are dropped.
  const token = ++m.renderToken;
  m.eventProducer.produce(EVENTS.EXPORT_STARTED, {
    component: componentNameOf(CONFIG.name),
  });
  const cropRect = Object.assign({}, m.cropState.rect);
  const geoBounds = m.cropState.geoBounds;
  if (geoBounds) {
    m.saveBounds(geoBounds);
    m.savedBounds = geoBounds;
  }
  m.removeCropBox();

  m.mountExportBlocker();
  // Lock map interactions (pan/zoom) so layer positions stay stable.
  m.lockMap();

  const scaleValue = resolveExportScale();
  const bg = resolveExportBackground(m.mapContainer);

  // Re-judge the limit at export scale before rendering: the editing-time
  // flag can be stale (scale/DPR changed, or the flag was never computed
  // for this rect), so the refusal must not trust it blindly.
  m.checkPixelLimit(cropRect);
  // Abort if pixel limit is exceeded (warning already shown by showHintWithInfo).
  if (m.isPixelOverLimit) {
    // Clear all of this component's hints first. The crop-box size/limit
    // hints are PERSIST (duration 0 sets no timer), so they would otherwise
    // outlive the export and sit on top of whatever status appears next.
    m.map.foliplus!.hint.clear(CONFIG.name);
    m.unlockMap();
    m.endExport();
    return;
  }

  // Clear the crop-box hints before showing the exporting status, so the
  // status isn't announced on top of a stale "100 × 100 px" label. They are
  // PERSIST (duration 0 sets no timer), so nothing else removes them once
  // the box is gone — they'd outlive the export entirely, the same registry
  // leak as the object-URL one.
  m.map.foliplus!.hint.clear(CONFIG.name, "size");
  m.map.foliplus!.hint.clear(CONFIG.name, "limit");

  m.showGlobalHint(translate("status_exporting"), HINT_DURATION.PERSIST, true);

  // Progress callback: format the percentage with locale text and refresh
  // the persistent hint.  render() reports 0..90 over the drawing passes;
  // this callback owns the final stretch, so 100 is reserved for the
  // download having started rather than the tiles having finished.
  const onProgress = (percent: number) => {
    if (token !== m.renderToken) return;
    m.showGlobalHint(formatProgress(percent), HINT_DURATION.PERSIST, true);
  };

  const vpW = m.mapContainer.clientWidth;
  const vpH = m.mapContainer.clientHeight;
  const needsBigger =
    cropRect.width > vpW * 1.02 ||
    cropRect.height > vpH * 1.02 ||
    cropRect.left < -vpW * 0.02 ||
    cropRect.top < -vpH * 0.02 ||
    cropRect.left + cropRect.width > vpW * 1.02 ||
    cropRect.top + cropRect.height > vpH * 1.02;

  if (needsBigger && geoBounds?.nw) {
    m.enlargeAndRender(cropRect, scaleValue, bg, geoBounds, vpW, vpH, onProgress);
  } else void m.renderExport(cropRect, scaleValue, bg, geoBounds, onProgress);
};

/** Render the crop area to a canvas and trigger download.  Returns the
 *  render promise so callers (e.g. enlargeAndRender) can chain work
 *  after the render completes. */
const renderExport = (
  m: ExportHost,
  cropRect: CropRect,
  scaleValue: number,
  bg: string | undefined,
  geoBounds: GeoBounds | undefined,
  onProgress?: (percent: number) => void,
) => {
  // The generation this render belongs to. abortExport() bumps the counter, so
  // a canvas or failure delivered after teardown is dropped instead of reaching
  // a control that is going away.
  const token = m.renderToken;
  // Hide-pass only (CONTROL list, same as main): control host + this bar.
  // Not traversal skip — content canvases stay measurable for layerInfo.canvas.
  const hideEls = m.mapContainer.querySelectorAll(CONST.SEL.CONTROL);
  hideEls.forEach(el => el.classList.add(PANEL_CLASS.HIDDEN));
  // Force a synchronous layout so getBoundingClientRect() in the
  // render passes sees the final positions after hiding controls.
  void m.mapContainer.offsetHeight;

  if (geoBounds?.nw) {
    const rect = boundsToRect(m.map, geoBounds);
    cropRect.left = rect.left;
    cropRect.top = rect.top;
    cropRect.width = rect.width;
    cropRect.height = rect.height;
  }

  const renderer = new ExportRenderer(m.map);
  const live = (): boolean => token === m.renderToken;
  // A retired render's canvas must not reach onRenderSuccess (that downloads),
  // but its hide-pass still has to be undone.
  const drop = () => hideEls.forEach(el => el.classList.remove(PANEL_CLASS.HIDDEN));
  return renderer
    .render(cropRect, scaleValue, bg ?? undefined, geoBounds, onProgress)
    .then(canvas => {
      if (!live()) {
        drop();
        return;
      }
      m.lastTileFailures = renderer.tileFailures;
      m.lastRenderStats = renderer.lastStats;
      m.onRenderSuccess(canvas, hideEls);
    })
    .catch(err => {
      if (!live()) {
        drop();
        return;
      }
      m.onRenderError(err, hideEls);
    });
};

/** Enlarge the container for over-size exports and render. */
const enlargeAndRender = (
  m: ExportHost,
  cropRect: CropRect,
  scaleValue: number,
  bg: string | undefined,
  geoBounds: GeoBounds,
  vpW: number,
  vpH: number,
  onProgress?: (percent: number) => void,
) => {
  // The generation this enlarged render belongs to: the frame it schedules
  // lands after the caller, so it re-checks the token before starting.
  const token = m.renderToken;
  const savedStyles: Record<string, string> = {};
  const style = m.mapContainer.style;
  const styleProps = ["width", "height", "min-height", "max-height", "overflow"];
  styleProps.forEach(p => {
    savedStyles[p] = style.getPropertyValue(p);
  });
  const savedCenter = m.map.getCenter();
  const savedZoom = m.map.getZoom();
  const savedAnim = m.map.options.zoomAnimation;
  m.map.options.zoomAnimation = false;

  const bigW =
    Math.max(vpW, cropRect.left + cropRect.width) + CONST.CROP.CONTAINER_PADDING;
  const bigH =
    Math.max(vpH, cropRect.top + cropRect.height) + CONST.CROP.CONTAINER_PADDING;
  m.mapContainer.style.width = `${Math.ceil(bigW)}px`;
  m.mapContainer.style.height = `${Math.ceil(bigH)}px`;
  m.mapContainer.style.minHeight = `${Math.ceil(bigH)}px`;
  m.mapContainer.style.overflow = "hidden";

  const cropCenter = L.latLngBounds(
    L.latLng(geoBounds.nw.lat, geoBounds.nw.lng),
    L.latLng(geoBounds.se.lat, geoBounds.se.lng),
  ).getCenter();

  const restore = () => {
    m.map.options.zoomAnimation = savedAnim;
    Object.keys(savedStyles).forEach(p => {
      m.mapContainer.style.setProperty(p, savedStyles[p]);
    });
    m.map.invalidateSize(false);
    m.map.setView(savedCenter, savedZoom, { animate: false });
  };

  // Resize container and center the map on the crop area.
  // Both invalidateSize and setView are synchronous (animate: false),
  // so the map state is updated immediately.  A single rAF ensures the
  // browser has applied the layout changes before we render.
  m.map.invalidateSize(false);
  m.map.setView(cropCenter, savedZoom, { animate: false });
  nextFrame(() => {
    void m.mapContainer.offsetHeight; // Force synchronous reflow
    if (token !== m.renderToken) {
      // Aborted between scheduling and this frame: restore the enlarged
      // container and never start the render.
      restore();
      return;
    }
    void m
      .renderExport(cropRect, scaleValue, bg, geoBounds, onProgress)
      .finally(restore)
      .catch(() => undefined);
  });
};

/** Handle successful render: show preview and trigger downloads. */
const onRenderSuccess = (
  m: ExportHost,
  canvas: HTMLCanvasElement,
  hideEls: NodeListOf<Element>,
) => {
  hideEls.forEach(el => el.classList.remove(PANEL_CLASS.HIDDEN));
  m.removeExportOverlay();
  m.unlockMap();
  // The persistent hint already reads "Exporting map... (N%)" from the
  // last render() report, and it never expires — so the encode phase
  // between here and the download is not label-less, and it does not read
  // as finished.  100 stays reserved for claimDownload, where the file
  // actually goes out.
  // Awaited inline so a rejection cannot escape as an unhandled promise
  // rejection — endExport() has to run on every path or the map stays
  // locked behind the blocker overlay.
  void m.finishExport(canvas);
};

const finishExport = async (m: ExportHost, canvas: HTMLCanvasElement) => {
  const name = m.config.filename;
  try {
    // Encode once into a Blob shared by the preview and the download. The
    // old canvas.toDataURL() encoded the full raster into a base64 string
    // for the preview, and toBlob() then encoded the same pixels a second
    // time — on an HD export that base64 round-trip is a multi-tens-of-MB
    // string copy and was the dominant chunk of the click-to-download delay.
    const format = CONST.currentFormat();
    const blob = await canvasToBlob(canvas, format.mime, m.config.quality);
    if (!blob) {
      m.showGlobalHint(
        translate("err_export_failed") + translate("err_gen"),
        HINT_DURATION.LONG,
      );
      return;
    }
    m.showPreview(blob);
    // GeoTIFF needs embedded georeferencing, so it ships as its own
    // container file; every other format is the encoded blob itself.
    if (format.geotiff) await m.downloadGeoTiff(canvas, name);
    else m.claimDownload(blob, `${name}.${format.ext}`);
    // A layer whose tiles predominantly failed (e.g. a tile source that
    // rejects CORS requests) leaves a hole in the image — say so instead of
    // a bare success, then clear the stats so the next export starts clean.
    const blocked = (m.lastTileFailures ?? []).some(isCorsBlocked);
    m.lastTileFailures = null;
    m.showGlobalHint(
      blocked ? translate("status_partial") : translate("status_success"),
      HINT_DURATION.LONG,
    );
  } catch (err) {
    // Any step can throw (createObjectURL, encoding, download anchor). A
    // leaked rejection would otherwise skip endExport below and leave the
    // map locked with the blocker overlay on screen.
    m.showGlobalHint(
      translate("err_export_failed") + translate("err_gen"),
      HINT_DURATION.LONG,
    );
    log.warn("export failed:", err);
  } finally {
    try {
      m.endExport();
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
const claimDownload = (m: ExportHost, blob: Blob, filename: string) => {
  m.showGlobalHint(formatProgress(100), HINT_DURATION.PERSIST, true);
  download(blob, filename);
};

/** Show the transient preview overlay for an encoded export artifact.
 *  Click to dismiss early, otherwise auto-dismiss after SHORT.
 *
 *  The auto-dismiss is a named timer on the manager's own owner, not a bare
 *  `setTimeout`: the preview outlives the export, so a control torn down in
 *  between used to leave the callback to run against a dead manager. */
/** Release the live preview, if any, through the owner's one release point:
 *  remove its <img>, revoke its object URL exactly once, and cancel the
 *  auto-dismiss timer. Reached by click, timer, a replacement preview, and
 *  control teardown — so no path can strand the URL. */
const dismissPreview = (m: ExportHost): void => {
  const held = m.previewRelease;
  if (!held) return;
  m.previewRelease = null;
  m.timers.clear("preview");
  held.dispose();
  URL.revokeObjectURL(held.url);
};

const showPreview = (m: ExportHost, blob: Blob) => {
  // A new export replaces the on-screen preview: release the previous one
  // first, or the same-name timer reschedule below would orphan its <img>
  // and object URL (the timer's in-place reschedule drops the old callback).
  dismissPreview(m);
  const url = URL.createObjectURL(blob);
  const prevImg = dom.el("img", {
    class: CONST.CLASSES.PREVIEW,
    src: url,
    parent: fullscreenSurface(m.mapContainer),
  }) as HTMLImageElement;
  // Mount on the covering surface for this map (native fullscreen element
  // when active, this map's pseudo-fullscreen container when set), not
  // <body>: only the surface's subtree is rendered during a fullscreen
  // session (either kind), so a body-mounted overlay would be invisible.
  // Passing the map container scopes the pseudo lookup to THIS map, so a
  // preview on one map does not land on a sibling map's pseudo container.
  // One dispose closure over this preview's elements: the click handler,
  // the auto-dismiss timer and the owner-level dismiss all funnel through
  // `dismissPreview(m)`, which clears the held handle first — so the URL is
  // revoked exactly once whichever path wins the race.
  const dispose = (): void => {
    // listener-exempt: the transient preview removes its own click handler.
    prevImg.removeEventListener("click", onClick);
    prevImg.remove();
  };
  const onClick = (): void => dismissPreview(m);
  m.previewRelease = { url, dispose };
  // listener-exempt: click dismissal is owned by the export session.
  prevImg.addEventListener("click", onClick);
  m.timers.timeout("preview", () => dismissPreview(m), HINT_DURATION.SHORT);
};

/** Release the export state: clear mode/isExporting, remove the blocker
 *  overlay, then emit EXPORT_FINISHED settled. Runs on both the success and
 *  failure paths — forgetting it strands `isExporting === true` with map
 *  interaction disabled and the overlay still on screen.
 *
 *  Local cleanup runs before the broadcast on purpose: a subscriber throwing
 *  must not skip the blocker removal. The first failure is raised afterwards
 *  for sync callers; the async pipeline catches and logs it (an unhandled
 *  rejection would be worse than a logged consumer bug). */
const endExport = (m: ExportHost) => {
  // Local cleanup first: isExporting/mode/blocker must not depend on whether
  // a subscriber throws. EXPORT_FINISHED is terminal — every listener runs, then
  // the first failure is raised (MODE_CHANGED here is a notification and
  // cannot derail the cleanup).
  const operation = m.eventProducer.begin();
  m.setExportPhase(EXPORT_PHASE.IDLE);
  m.removeExportOverlay();
  operation.produce(EVENTS.EXPORT_FINISHED, {
    component: componentNameOf(CONFIG.name),
  });
  const outcome = operation.settle();
  if (!outcome.ok) throw outcome.error;
};

/**
 * Export a GeoTIFF file with embedded georeferencing.
 * Canvas pixel data is written as an RGB GeoTIFF with ModelTiepoint
 * and ModelPixelScale tags for WGS84 (EPSG:4326).
 * Falls back to a plain image download if geo bounds are unavailable.
 */
const downloadGeoTiff = (m: ExportHost, canvas: HTMLCanvasElement, name: string) => {
  // startExport() clears cropState via removeCropBox() before the render
  // callback fires, so cropState.geoBounds is gone by the time we
  // reach downloadGeoTiff.  Use the geoBounds saved in startExport
  // (m.savedBounds) as the primary source, falling back to
  // cropState.geoBounds for programmatic/called-outside-export use.
  const geoBounds = m.savedBounds ?? m.cropState?.geoBounds;
  if (!geoBounds?.nw || !geoBounds?.se) {
    // GeoTIFF requires geo bounds — without them we can't embed
    // georeferencing.  Show a hint instead of silently falling back.
    m.showGlobalHint(translate("err_geotiff_geo"), HINT_DURATION.LONG);
    return;
  }
  if (canvas.width <= 0 || canvas.height <= 0) {
    m.showGlobalHint(translate("err_gen"), HINT_DURATION.LONG);
    return;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    m.showGlobalHint(translate("err_gen"), HINT_DURATION.LONG);
    return;
  }
  let imageData;
  try {
    imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  } catch {
    // Canvas may be tainted by cross-origin images (e.g. tiles from a
    // server without CORS headers).  getImageData throws SecurityError
    // and we cannot extract pixel data for the GeoTIFF.
    m.showGlobalHint(translate("err_geotiff_canvas"), HINT_DURATION.LONG);
    return;
  }
  const rgba = imageData.data;

  const rgb = new Uint8Array(canvas.width * canvas.height * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    rgb[j] = rgba[i];
    rgb[j + 1] = rgba[i + 1];
    rgb[j + 2] = rgba[i + 2];
  }

  const { ModelTiepoint, ModelPixelScale } = resolveGeoTiffModelTags(
    geoBounds,
    canvas.width,
    canvas.height,
  );

  // geotiff.js 3.x's writeArrayBuffer writes pixel data verbatim — the
  // Compression tag is stored but the data is not actually encoded, so
  // raw RGB GeoTIFFs are 3 bytes/pixel and very large for HD exports
  // (e.g. 1920×1080 ≈ 6 MB).  Compress the RGB buffer ourselves and hand
  // the pre-compressed bytes to writeArrayBuffer, which treats them as the
  // image's strip data.
  //
  // Compression=8 is Adobe Deflate, i.e. zlib-wrapped DEFLATE per the TIFF
  // spec: pako.deflate, not deflateRaw (raw streams fail with "incorrect
  // header check").  writeArrayBuffer also infers the band count from data
  // length / pixel count, which is meaningless for compressed bytes, so
  // every tag it would derive from that count is passed explicitly below.
  const compressed = pako.deflate(rgb);
  const tiffBuffer = GeoTIFF.writeArrayBuffer(compressed, {
    width: canvas.width,
    height: canvas.height,
    ModelTiepoint,
    ModelPixelScale,
    GeographicTypeGeoKey: 4326,
    Compression: 8,
    SamplesPerPixel: [3],
    BitsPerSample: [8, 8, 8],
    SampleFormat: [1, 1, 1],
    PhotometricInterpretation: 2,
    // Equal to the compressed payload; the inferred count can round down.
    StripByteCounts: [compressed.length],
  });

  const blob = new Blob([tiffBuffer], { type: "image/tiff" });
  m.claimDownload(blob, `${name}.${CONST.EXPORT_FORMAT_SPEC.geotiff.ext}`);
};

/** Handle render failure. */
const onRenderError = (m: ExportHost, err: Error, hideEls: NodeListOf<Element>) => {
  hideEls.forEach(el => el.classList.remove(PANEL_CLASS.HIDDEN));
  // Local cleanup cannot depend on a subscriber: unlock, drop the blocker,
  // clear mode/isExporting even when EXPORT_FINISHED throws. endExport owns the
  // settled broadcast and the state reset; this path only adds the map unlock
  // and the failure hint.
  m.unlockMap();
  try {
    m.endExport();
  } catch (consumerError) {
    log.warn("export cleanup consumer failed:", consumerError);
  }
  log.error(`${translate("err_render")}:`, err);
  m.showGlobalHint(
    translate("err_export_failed") + (err.message || ""),
    HINT_DURATION.LONG,
  );
};

/** Mount the physical export shield on the covering surface and follow that
 *  surface across native/pseudo fullscreen transitions. Kept as its own method
 *  so the re-seat contract can be tested without running the whole render. */
const mountExportBlocker = (m: ExportHost): void => {
  // Not inside the map container: pointer-events:none on a parent blocks child
  // elements from receiving events regardless of their own setting. The
  // overlay catches ALL mouse events (hover, click, drag) during export so
  // Leaflet's JS listeners on SVG paths cannot trigger hover highlights.
  m.exportOverlay = dom.el("div", {
    class: CONST.CLASSES.EXPORT_BLOCKER,
    parent: fullscreenSurface(m.mapContainer),
  });
  m.exportOverlayCleanup = onFullscreenSurfaceChange(() => {
    const overlay = m.exportOverlay;
    if (!overlay) return;
    const next = fullscreenSurface(m.mapContainer);
    if (overlay.parentElement !== next) next.appendChild(overlay);
  });
};

/** Remove the physical export overlay to restore mouse interaction. */
const removeExportOverlay = (m: ExportHost) => {
  m.exportOverlayCleanup?.();
  m.exportOverlayCleanup = null;
  if (m.exportOverlay) {
    m.exportOverlay.remove();
    m.exportOverlay = null;
  }
};

/**
 * Stop the export session from outside the pipeline: teardown, and any future
 * programmatic cancel. Bumps the render generation first so a canvas or
 * progress callback already queued cannot touch the control, then releases
 * exactly what the exporting phase owns — the map lock, the blocker and the
 * mode claim. Idle and crop sessions own none of that: crop teardown is
 * removeCropBox's job, and aborting idle must not publish EXPORT_FINISHED for an
 * export that never started.
 */
const abortExport = (m: ExportHost) => {
  const exporting = m.exportPhase === EXPORT_PHASE.EXPORTING;
  m.renderToken += 1;
  m.removeExportOverlay();
  if (!exporting) return;
  m.unlockMap();
  m.endExport();
};

/** Function table bound to one host by composition.ts. */
const SESSION_METHODS = {
  abortExport,
  claimDownload,
  startExport,
  renderExport,
  downloadGeoTiff,
  endExport,
  enlargeAndRender,
  finishExport,
  mountExportBlocker,
  onRenderError,
  onRenderSuccess,
  removeExportOverlay,
  showPreview,
  dismissPreview,
};

export { canvasToBlob, SESSION_METHODS };
