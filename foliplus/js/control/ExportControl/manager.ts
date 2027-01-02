// control/ExportControl/manager — ExportControl class skeleton; crop, persistence and session bodies live in their own modules
// ExportControl manager — class skeleton; crop/persistence/session bodies are
// composed as explicit parts and delegated from same-named class methods, so
// method names and this.x() call-through stay identical to the pre-split surface.
import {
  createExportCrop,
  createExportPersistence,
  createExportSession,
} from "./composition.js";
import type { CropState, DragState } from "./host.js";
import { registerInteractions } from "./interaction.js";
import { type ExportBoundsRecord, openExportBoundsRecord } from "./persistence.js";
import { canvasToBlob } from "./session.js";
import {
  type CropRect,
  EXPORT_PHASE,
  type ExportPhase,
  type RenderStats,
  type SavedBounds,
  type TileLoadStats,
} from "./type.js";
import {
  lockCropBox,
  removeCropBox,
  showCropBox,
  showGlobalHint,
  showHintWithInfo,
  unlockCropBox,
  updateBoxStyle,
} from "./ui.js";
import type { ControlEventProducer } from "#core/event/index.js";
import type { GeoBounds } from "#core/geo/index.js";
import { type ModeManager, ensureModes } from "#core/lifecycle/index.js";
import type { ConfigExport } from "#foliplus/config-schema.js";
import type { DragSession } from "#platform/dragSession.js";
import { createScopedTranslator } from "#platform/locale.js";
import type { RafLoop } from "#platform/rafLoop.js";
import { createTimers } from "#platform/timer.js";
import type { Timers } from "#platform/type.js";

// CONFIG is a free variable from the IIFE template wrapper (see BaseControl._template).
const translate = createScopedTranslator(CONFIG);

/** The ModeManager claim each non-idle phase registers. The mode strings are
 *  the interaction-claim vocabulary, not a second phase table: exporting
 *  reuses its phase word, crop claims "selecting". `setMode` takes
 *  `string | null`, so the table is stated as `satisfies Record<phase, string>`
 *  and a typo'd claim fails here instead of at the registry. It is manager
 *  private (one consumer) and carries no derived type, so it lives with its
 *  single owner instead of the type surface. */
const EXPORT_MODE_CLAIM = {
  [EXPORT_PHASE.EXPORTING]: "exporting",
  [EXPORT_PHASE.CROP]: "selecting",
} as const satisfies Record<
  typeof EXPORT_PHASE.EXPORTING | typeof EXPORT_PHASE.CROP,
  string
>;

// ==================== ExportManager ====================

class ExportManager {
  map: L.Map;
  /** Component config — carried on the instance so the UI modules read it
   *  from `mgr.config` instead of a module-level free variable. */
  config: ConfigExport;
  /** Translator bound to `config`, created once in the constructor. */
  translate: (key: string) => string;
  /** Per-map mode manager — bound once in the constructor. */
  modes: ModeManager;
  /** This control's typed event capability; the bus itself is never touched. */
  eventProducer: ControlEventProducer;
  /** Every timer this manager owns (currently the preview's auto-dismiss).
   *  One owned set, released by `destroy` in one call, so a preview cannot be
   *  dismissed into a control that is already gone. */
  timers: Timers;
  /** The live preview's dispose handle, owned here so replacement and
   *  teardown dispose of it even after the timers are gone. */
  previewRelease: { url: string; dispose: () => void } | null;
  dragCleanup?: () => void;
  /** The live crop gesture, or null. Owned by platform/dragSession, so the
   *  ending is the same one every other drag in the tree gets. */
  dragSession?: DragSession | null;
  /** The release's own event, when a release is what ends the gesture; an
   *  interrupt names no target, so the recorded capture is used instead. */
  dragEndEvent?: PointerEvent | null;
  interactionCleanup?: () => void;
  escapeCleanup?: () => void;
  cropPointerdownCleanup?: () => void;
  mapContainer: HTMLElement;
  cropState: CropState | null;
  exportCtrl: HTMLElement | null;
  exportToolBar: HTMLElement | null;
  exportOverlay: HTMLElement | null;
  /** Surface-change subscription for the blocker, released with the overlay. */
  exportOverlayCleanup?: (() => void) | null;
  exportPhase: ExportPhase;
  /** Derived read of the phase — never stored, so it cannot disagree. */
  get isExporting(): boolean {
    return this.exportPhase === EXPORT_PHASE.EXPORTING;
  }
  /** Generation of the render in flight; teardown bumps it so a canvas or
   *  progress callback from a retired pipeline is dropped (see renderExport). */
  renderToken: number;
  isPixelOverLimit: boolean;
  lastScreenRect: CropRect | null;
  savedBounds: SavedBounds | null;
  /** The export-rectangle durable-record capability, opened in the
   *  constructor and released on control teardown. */
  boundsRecord: ExportBoundsRecord;
  /** Per-layer tile load stats from the most recent render, read by
   *  finishExport to warn about CORS-blocked tile sources over the success
   *  label.  Reset at the start of each export. */
  lastTileFailures: TileLoadStats[] | null;
  /** What the most recent render actually drew, including how many images it
   *  could not read back. Diagnostic/test surface; reset at the start of each
   *  export. */
  lastRenderStats: RenderStats | null;
  dragState: DragState;
  nudgeLoop?: RafLoop;
  nudgeMapRect?: DOMRect;
  nudgeActiveKey?: string;
  /**
   * Overridable timer function for the smooth-nudge rafLoop. Defaults to
   * setTimeout (production). Browser tests inject a no-op so each rafLoop
   * runs exactly one synchronous tick, making the one-step-per-keydown
   * behavior deterministic without touching global state.
   */
  scheduler: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  declare mapMoveCleanup: (() => void) | null;
  /** Explicit collaborators, assembled once in the constructor. */
  readonly parts: {
    crop: ReturnType<typeof createExportCrop>;
    persistence: ReturnType<typeof createExportPersistence>;
    session: ReturnType<typeof createExportSession>;
  };

  // Mounted UI helpers (assigned in constructor).
  declare showCropBox: () => void;
  declare lockCropBox: (skipHint?: boolean) => void;
  declare unlockCropBox: () => void;
  declare removeCropBox: () => void;
  declare updateBoxStyle: (el: HTMLElement, r: CropRect) => void;
  declare showHintWithInfo: (r: CropRect, instruction?: string) => void;
  declare showGlobalHint: (
    text: string,
    duration: number,
    withLoadingIcon?: boolean,
  ) => void;

  // Explicit delegates: the class owns every prototype name and the body lives
  // in the composed part. Cross-part calls go through these same methods, so a
  // prototype spy still intercepts them.
  onPointerDown(event: PointerEvent): void {
    return this.parts.crop.onPointerDown(event);
  }
  onPointerMove(event: PointerEvent): void {
    return this.parts.crop.onPointerMove(event);
  }
  onPointerUp(event: PointerEvent): void {
    return this.parts.crop.onPointerUp(event);
  }
  onPointerCancel(event: PointerEvent): void {
    return this.parts.crop.onPointerCancel(event);
  }
  onKeyDown(event: KeyboardEvent): void {
    return this.parts.crop.onKeyDown(event);
  }
  onKeyUp(event: KeyboardEvent): void {
    return this.parts.crop.onKeyUp(event);
  }
  nudgeStart(key: string): void {
    return this.parts.crop.nudgeStart(key);
  }
  nudgeStop(): void {
    return this.parts.crop.nudgeStop();
  }
  isEditing(): boolean {
    return this.parts.crop.isEditing();
  }
  applyRect(r: CropRect, withHint?: boolean): void {
    return this.parts.crop.applyRect(r, withHint);
  }
  resetCropBox(): void {
    return this.parts.crop.resetCropBox();
  }
  nudgeCropBox(key: string): void {
    return this.parts.crop.nudgeCropBox(key);
  }
  nudgeCropBoxDelta(dx: number, dy: number): void {
    return this.parts.crop.nudgeCropBoxDelta(dx, dy);
  }
  defaultRect(): CropRect {
    return this.parts.crop.defaultRect();
  }
  checkPixelLimit(r: CropRect): void {
    return this.parts.crop.checkPixelLimit(r);
  }
  loadSavedBounds(): void {
    return this.parts.persistence.loadSavedBounds();
  }
  disposeSavedBounds(): void {
    return this.parts.persistence.disposeSavedBounds();
  }
  saveBounds(bounds: GeoBounds): void {
    return this.parts.persistence.saveBounds(bounds);
  }
  restoreFromSavedBounds(): void {
    return this.parts.persistence.restoreFromSavedBounds();
  }
  onMapChange(skipHint?: boolean): void {
    return this.parts.persistence.onMapChange(skipHint);
  }
  lockMap(): void {
    return this.parts.persistence.lockMap();
  }
  unlockMap(): void {
    return this.parts.persistence.unlockMap();
  }
  startExport(): void {
    return this.parts.session.startExport();
  }
  renderExport(
    r: CropRect,
    scaleValue: number,
    bg: string | undefined,
    geoBounds: GeoBounds | undefined,
    onProgress?: (percent: number) => void,
  ): Promise<void> {
    return this.parts.session.renderExport(r, scaleValue, bg, geoBounds, onProgress);
  }
  enlargeAndRender(
    r: CropRect,
    scaleValue: number,
    bg: string | undefined,
    geoBounds: GeoBounds,
    vpW: number,
    vpH: number,
    onProgress?: (percent: number) => void,
  ): void {
    return this.parts.session.enlargeAndRender(
      r,
      scaleValue,
      bg,
      geoBounds,
      vpW,
      vpH,
      onProgress,
    );
  }
  onRenderSuccess(canvas: HTMLCanvasElement, hideEls: NodeListOf<Element>): void {
    return this.parts.session.onRenderSuccess(canvas, hideEls);
  }
  finishExport(canvas: HTMLCanvasElement): Promise<void> {
    return this.parts.session.finishExport(canvas);
  }
  claimDownload(blob: Blob, filename: string): void {
    return this.parts.session.claimDownload(blob, filename);
  }
  showPreview(blob: Blob): void {
    return this.parts.session.showPreview(blob);
  }
  dismissPreview(): void {
    return this.parts.session.dismissPreview();
  }
  endExport(): void {
    return this.parts.session.endExport();
  }
  downloadGeoTiff(canvas: HTMLCanvasElement, name: string): void {
    return this.parts.session.downloadGeoTiff(canvas, name);
  }
  onRenderError(err: Error, hideEls: NodeListOf<Element>): void {
    return this.parts.session.onRenderError(err, hideEls);
  }
  removeExportOverlay(): void {
    return this.parts.session.removeExportOverlay();
  }
  mountExportBlocker(): void {
    return this.parts.session.mountExportBlocker();
  }
  abortExport(): void {
    return this.parts.session.abortExport();
  }

  constructor(
    mapInstance: L.Map,
    eventProducer: ControlEventProducer,
    scheduler: (
      fn: () => void,
      ms: number,
    ) => ReturnType<typeof setTimeout> = setTimeout,
    // Production always receives the entry-narrowed config; the default keeps
    // direct test construction working against the same IIFE CONFIG payload.
    config: ConfigExport = CONFIG as ConfigExport,
  ) {
    this.map = mapInstance;
    this.mapContainer = this.map.getContainer();
    this.scheduler = scheduler;
    this.config = config;
    this.translate = translate;
    this.modes = ensureModes(this.map);
    this.eventProducer = eventProducer;
    this.timers = createTimers();
    this.previewRelease = null;

    this.cropState = null;
    this.exportCtrl = null;
    this.exportToolBar = null;
    this.exportOverlay = null;
    this.exportPhase = EXPORT_PHASE.IDLE;
    this.renderToken = 0;
    this.isPixelOverLimit = false;
    this.lastScreenRect = null;
    this.savedBounds = null;
    this.boundsRecord = openExportBoundsRecord(this.map, this.config.name);
    this.lastTileFailures = null;
    this.lastRenderStats = null;
    // Assemble the composed parts before the first delegated call below.
    this.parts = {
      crop: createExportCrop(this),
      persistence: createExportPersistence(this),
      session: createExportSession(this),
    };
    this.loadSavedBounds();

    this.dragState = {
      isDragging: false,
      dragType: null,
      lastX: 0,
      lastY: 0,
      pointerId: null,
      captureTarget: null,
    };

    this.onMapChange = this.onMapChange.bind(this);

    // Mount UI functions directly on this instance
    this.showCropBox = () => showCropBox(this);
    this.lockCropBox = (skipHint?: boolean) => lockCropBox(this, skipHint);
    this.unlockCropBox = () => unlockCropBox(this);
    this.removeCropBox = () => removeCropBox(this);
    this.updateBoxStyle = (el: HTMLElement, r: CropRect) => updateBoxStyle(this, el, r);
    this.showHintWithInfo = (r: CropRect, instruction?: string) =>
      showHintWithInfo(this, r, instruction);
    this.showGlobalHint = (text: string, duration: number, withLoadingIcon?: boolean) =>
      showGlobalHint(this, text, duration, withLoadingIcon);
  }

  attachUi(ctrl: HTMLElement, toolBar: HTMLElement) {
    this.exportCtrl = ctrl;
    this.exportToolBar = toolBar;
  }

  /**
   * Move the export session to `phase` and write the mode claim in the same
   * call. Single entry point: the crop box, the export pipeline and teardown
   * all route their mode registration through here, so the phase and the
   * ModeManager can never disagree (the P1-1 "exporting then immediately
   * null" state collapse).
   */
  setExportPhase(phase: ExportPhase) {
    this.exportPhase = phase;
    // In-flight render and mode claim are the same fact, written here once.
    const mode =
      phase === EXPORT_PHASE.EXPORTING
        ? EXPORT_MODE_CLAIM[EXPORT_PHASE.EXPORTING]
        : phase === EXPORT_PHASE.CROP
          ? EXPORT_MODE_CLAIM[EXPORT_PHASE.CROP]
          : null;
    this.modes.setMode(this.config.name, mode);
  }

  registerShortcuts(): void {
    // One owner, one live registration: registering twice must not leave the
    // first shortcut set behind after the second cleanup runs.
    this.interactionCleanup?.();
    this.interactionCleanup = registerInteractions(this);
  }

  unregisterShortcuts(): void {
    this.interactionCleanup?.();
    this.interactionCleanup = undefined;
  }
}

export { ExportManager, canvasToBlob };
export type { CropState, DragState };
