// control/ExportControl/const — static configuration: the one FORMAT record every format-dependent behavior reads.
//
// All declarations are private here and re-exported together from the single
// `export` block at the end of the file. Everything about an export format
// (mime type, file extension, codec class, pipeline routing) reads from one
// `FORMAT` record — add a format by adding one row there.
import type { ExportImageFormat } from "./type.js";
import {
  EXPORT_EXCLUDE_SELECTOR,
  EXPORT_LABEL_SELECTOR,
} from "#core/exportContract.js";
import { LABEL_PANE_PREFIX } from "#core/layer/index.js";
import { COMPONENTS, identityOf } from "#core/lifecycle/index.js";
import { scopedStorageKey } from "#platform/storage.js";
import { isString } from "#platform/string.js";
import { STATE } from "#ui/index.js";

/** Per-format descriptor. */
interface FormatSpec {
  /** `toBlob()` / `toDataURL()` mime type. */
  mime: string;
  /** File extension (no dot). */
  ext: string;
  /** Lossy codec — the single compress pass happens at write time. */
  isLossy: boolean;
  /** Routed through `downloadGeoTiff` instead of a plain blob download. */
  geotiff: boolean;
}

/** Crop-box constraints. */
const CROP = {
  MIN_SIZE: 40,
  PADDING_RATIO: 0.25,
  CONTAINER_PADDING: 200,
  /** Pixels the crop box moves per arrow-key nudge on a single tap. */
  NUDGE_STEP: 3,
  /** Pixels/second while a key is held. Applied as a fractional per-frame
   * increment at 60fps so motion is frame-aligned and smooth; a tap yields
   * exactly NUDGE_STEP (the sync frame) before the stream begins. */
  NUDGE_SPEED: 200,
  /** Milliseconds a key must be held before the continuous stream kicks in.
   * A tap shorter than this yields exactly NUDGE_STEP and stops; only a hold
   * that passes this gate (or a real OS repeat event) starts the per-frame flow.
   * This keeps "tap once" predictable (= one step) even on slow links or when
   * the user releases quickly, while long holds still feel smooth. */
  NUDGE_HOLD_DELAY: 300,
};

/** Arrow keys that nudge the crop box position (unlocked state). */
const NUDGE_KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];

/** This component's identity tokens. They are independent facts that happen to
 *  share a stem: the namespace is the capability authority and the storage
 *  suffix scopes the persisted record. Declared together and read, never
 *  derived from one another. */
const IDENTITY = identityOf("export");

/** Persistent storage key for the last crop rectangle. */
const STORAGE = { KEY: scopedStorageKey(map, IDENTITY.storageSuffix), VERSION: 1 };

/** Timing / delay constants. */
const TIMING = {
  TIMEOUT: CONFIG.timeout,
  RESTORE_DELAY: 200,
};

/** CSS class names used during render. */
const CLASSES = {
  // foliplus-hidden and foliplus-close-btn are the shared panel vocabulary
  // (ui/className/panel); they are not component classes.
  // foliplus-is-collapsed/-expanded/-active are the shared panel state
  // vocabulary (ui/className/panel PANEL_CLASS). foliplus-tool-btn is the
  // shared control button skin (ui/className/panel PANEL_CLASS).
  EXPORT_CTRL: "foliplus-export-ctrl",
  EXPORT_MODE: "foliplus-export-mode",
  EXPORT_BLOCKER: "foliplus-export-blocker",
  EXPORT_OVERLAY: "foliplus-export-overlay",
  EXPORT_BOX: "foliplus-export-box",
  // Single-token identity — crop.ts hit-testing uses `classList.contains`,
  // which does not split a multi-token lookup. Keep these one token each.
  HANDLE: "foliplus-export-handle",
  EXPORT_CROP_CENTER: "foliplus-export-center",
  PREVIEW: "foliplus-export-preview",
  LOCKED: STATE.LOCKED,
  CONFIRM: "foliplus-export-confirm",
  CANCEL: "foliplus-export-cancel",
  DRAGGING: STATE.DRAGGING,
};

const SVG_NS = "http://www.w3.org/2000/svg";

/** DOM selectors used during render. */
const SEL = {
  /**
   * Canvas overlays inside a layer's own content panes. Registered canvas
   * layers (HeatmapControl via `createCanvas`) are rendered by
   * `renderCanvasElement` from `layerInfo.canvas`, not this selector; this one
   * exists for canvas elements a third-party layer mounts directly in its
   * pane. Keep it generic — the pane walk already scopes the search.
   * **A new canvas overlay must be added here or to
   * {@link SEL.LABEL_CANVAS}** — `collectPaneRoots` deliberately skips
   * CANVAS elements (a dedicated pass owns them), so a canvas that is in
   * neither list vanishes from the export without any error.
   */
  CANVAS: "canvas",
  /**
   * LayerControl's label labels: each layer's labels draw on a canvas in
   * that layer's *own* label pane, which the manager creates with
   * `map.createPane` — a sibling of the layer's content panes, so the
   * per-layer walk never reaches it and it needs its own pass.
   */
  LABEL_CANVAS: ".leaflet-map-pane canvas.foliplus-label-canvas",
  /**
   * Hide-pass only (not traversal skip): Leaflet control host + this
   * control's own bar. Same list as main — layout hide during export.
   * Content canvases are NOT listed: they paint via `layerInfo.canvas` and must
   * stay measurable. Traversal exclusion is SKIP_EXPORT, not this list.
   */
  CONTROL: ".leaflet-control-container, .foliplus-export-ctrl",
  LABEL: EXPORT_LABEL_SELECTOR,
  /**
   * Opt-out for export.  Elements matching this selector are dropped from the
   * exported image.  This is the single judgement point: a component that adds
   * internal UI to a layer pane (delete buttons, resize handles, an
   * in-progress preview) opts out here and needs no change to ExportControl.
   *
   * Two carriers, because a Leaflet Path only exposes a construction-time
   * `className` hook and has no attribute hook to stamp later:
   *
   *   Usage:  `<div data-foliplus-export="exclude">...</div>`
   *   Usage:  `<path class="foliplus-skip-export" />`
   *
   * The data attribute is the primary / extensible carrier (future exclusion
   * semantics extend the attribute value, not the class list).
   *
   * Match rules by pass (not one universal nesting rule):
   *   - `collectPaneRoots` / `renderPaneCanvas`: `isExportExcluded` —
   *     self or ancestor; markers also drop roots that contain a marked
   *     descendant (pass draws whole roots).
   *   - `renderPaneSvg`: an excluded root (or a marked ancestor) drops the
   *     whole svg via `isExportExcluded` — the self-or-ancestor rule, shared
   *     with the canvas/marker passes.
   * Pane-level hiding (focus) is a transient view state and the export
   * ignores it — see renderPaneSvg.  Content canvases (Heatmap via
   * `layerInfo.canvas`) are painted by the special path and must NOT carry this
   * marker — exclude is chrome opt-out, not "drop layer".
   */
  SKIP_EXPORT: `${EXPORT_EXCLUDE_SELECTOR}, .foliplus-skip-export`,
};

// ============================================================================
// Auto-detected tile download concurrency.
//
// During export we fetch many raster tiles in parallel.  Browsers cap the
// number of in-flight connections to a single origin (typically ~6 for HTTP/1.x).
// Tiles are ~256 KB, so saturating slow links wastes RTTs.  We read
// navigator.connection (downlink first, then effectiveType, then a default of 6)
// to pick a sensible parallelism for the observed network.  No CONFIG override —
// the detector handles all cases.
// ============================================================================

const DEFAULT_CONCURRENCY = 6; // HTTP/1.x-era per-origin default

/**
 * The subset of the Network Information API that detectConcurrency reads.
 * Kept here rather than augmented onto `Navigator` because the interface is a
 * draft: it lives at `navigator.connection` in Chrome and behind the
 * moz/webkit prefixes elsewhere, so it cannot be declared as a plain member.
 * `downlink`/`effectiveType` are read defensively at the call site because the
 * properties can also be absent per-agent.
 */
type NetworkInformation = {
  downlink?: number;
  effectiveType?: string;
};

const CONN_CONCURRENCY: Partial<Record<string, number>> = {
  "slow-2g": 2,
  "2g": 2,
  "3g": 4,
  "4g": DEFAULT_CONCURRENCY,
  bluetooth: DEFAULT_CONCURRENCY,
  wifi: DEFAULT_CONCURRENCY,
};

const CONN_CONCURRENCY_FALLBACK: Partial<Record<string, number>> = {
  offline: 0,
  "slow-2g": 2,
  "2g": 2,
  "3g": 4,
  "4g": DEFAULT_CONCURRENCY,
};

/**
 * Best-effort concurrency guess from the Network Information API.
 *
 * Priority of signals (highest to lowest):
 *   1. `downlink` (Mbps) — most accurate, present in modern browsers.
 *   2. `effectiveType` ("slow-2g"/"2g"/"3g"/"4g") — coarse but stable.
 *   3. Fallback default (~6).
 *
 * We prefer `downlink` even when `effectiveType` is missing because a fast
 * link with a stale "3g" label should still download tiles in parallel.
 *
 * Vendor-prefixed accessors (moz/webkit) are consulted so Firefox and older
 * Safari work.  Standard `navigator.connection` wins when present.
 */
const detectConcurrency = (): number => {
  const conn: NetworkInformation | undefined =
    (navigator as Navigator & { connection?: NetworkInformation }).connection ??
    (navigator as Navigator & { mozConnection?: NetworkInformation }).mozConnection ??
    (navigator as Navigator & { webkitConnection?: NetworkInformation })
      .webkitConnection;
  if (!conn) return DEFAULT_CONCURRENCY;

  const down = typeof conn.downlink === "number" ? conn.downlink : 0;
  if (down > 0) {
    if (down < 0.1) return 1;
    if (down < 1) return 2;
    if (down < 5) return 4;
    return DEFAULT_CONCURRENCY;
  }

  if (!isString(conn.effectiveType)) return DEFAULT_CONCURRENCY;
  const et = conn.effectiveType.toLowerCase();
  return CONN_CONCURRENCY[et] ?? CONN_CONCURRENCY_FALLBACK[et] ?? DEFAULT_CONCURRENCY;
};

/** Maximum concurrent tile fetches during render. Auto-detected at module load. */
const TILE_CONCURRENCY: number = detectConcurrency();

// ============================================================================
// Export formats — single source for everything format-specific.
// ============================================================================

const EXPORT_FORMAT_SPEC: Record<ExportImageFormat, FormatSpec> = {
  png: { mime: "image/png", ext: "png", isLossy: false, geotiff: false },
  // `ext` is the historical user-visible name — `jpeg`, not `jpg`.
  jpeg: { mime: "image/jpeg", ext: "jpeg", isLossy: true, geotiff: false },
  webp: { mime: "image/webp", ext: "webp", isLossy: true, geotiff: false },
  geotiff: { mime: "image/tiff", ext: "tif", isLossy: false, geotiff: true },
};

/** Lossless mime for intermediate `toDataURL()` snapshots inside the renderer.
 * Composing passes must stay lossless — encoding to the requested format is
 * applied once, at download time. */
const MIME_LOSSLESS = EXPORT_FORMAT_SPEC.png.mime;

/** Resolve a runtime `CONFIG.exportFormat` to a table key. Python's `ExportControl`
 * rejects anything outside `EXPORT_FORMAT_SPEC`, so this only guards misconfiguration. */
const resolveFormat = (raw: unknown): ExportImageFormat =>
  isString(raw) && Object.prototype.hasOwnProperty.call(EXPORT_FORMAT_SPEC, raw)
    ? (raw as ExportImageFormat)
    : "png";

/** The record for `CONFIG.exportFormat` — no cast, no DEFAULT fallback. */
const currentFormat = (): FormatSpec =>
  EXPORT_FORMAT_SPEC[resolveFormat(CONFIG.exportFormat)];

/**
 * Components that can hold a mode an export session conflicts with. The one
 * source for the four-entry blocker tuple: `showCropBox` and `startExport` both
 * read it, so the two entries into the same mode cannot claim different
 * owners (P2-10).
 */
const exportBlockers = (translate: (key: string) => string) => [
  { blockedBy: COMPONENTS.MeasureControl, text: translate("blocked_measure") },
  { blockedBy: COMPONENTS.LayerControl, text: translate("blocked_layer") },
  { blockedBy: COMPONENTS.SearchControl, text: translate("blocked_search") },
  { blockedBy: COMPONENTS.LocateControl, text: translate("blocked_locate") },
];

// ============================================================================
// Public API — every consumer reads CONST.<name>; add nothing to this block
// without declaring it above.
// ============================================================================

export {
  CROP,
  IDENTITY,
  NUDGE_KEYS,
  STORAGE,
  TIMING,
  CLASSES,
  SVG_NS,
  LABEL_PANE_PREFIX,
  SEL,
  detectConcurrency,
  TILE_CONCURRENCY,
  EXPORT_FORMAT_SPEC,
  MIME_LOSSLESS,
  resolveFormat,
  currentFormat,
  exportBlockers,
};
