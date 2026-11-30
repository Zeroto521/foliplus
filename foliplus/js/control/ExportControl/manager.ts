// ExportControl manager — class skeleton; crop/session/persistence bodies are
// installed on ExportManager.prototype so method names and this.x() call-through
// stay identical to the pre-split surface.
import { cropMethods } from "./crop.js";
import { registerInteractions } from "./interaction.js";
import { persistenceMethods } from "./persistence.js";
import { canvasToBlob, sessionMethods } from "./session.js";
import type {
  CropRect,
  ExportPhase,
  RenderStats,
  SavedBounds,
  TileLoadStats,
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
import { type EventBus, ensureEvents } from "#core/event/index.js";
import type { GeoBounds } from "#core/geo/index.js";
import { type ModeManager, ensureModes } from "#core/lifecycle/index.js";
import type { ConfigExport } from "#foliplus/config-schema.js";
import type { DragSession } from "#platform/dragSession.js";
import { createScopedTranslator } from "#platform/locale.js";
import { type RafLoop } from "#platform/rafLoop.js";
import { createTimers } from "#platform/timer.js";
import type { Timers } from "#platform/type.js";

/** Drag state for interactive crop box adjustment. */
interface DragState {
  dragging: boolean;
  dragType: string | null;
  lastX: number;
  lastY: number;
  /** The pointer that owns the gesture. A window blur ends the drag without a
   *  release, and giving the capture back needs the id; a stray cancel from a
   *  different pointer must not end this one. */
  pointerId: number | null;
  /** The element holding the capture, so an interrupt can release it even
   *  though the event that ends the gesture names no target. */
  captureTarget: Element | null;
}

/** Crop box state machine. */
interface CropState {
  overlay: HTMLElement;
  box: HTMLElement;
  rect: CropRect;
  locked: boolean;
  actions: HTMLElement;
  geoBounds?: GeoBounds;
  savedGeoBounds?: GeoBounds;
}

// CONFIG is a free variable from the IIFE template wrapper (see BaseControl._template).
const T = createScopedTranslator(CONFIG);

// ==================== ExportManager ====================

class ExportManager {
  map: L.Map;
  /** Component config — carried on the instance so the UI modules read it
   *  from `mgr.config` instead of a module-level free variable. */
  config: ConfigExport;
  /** Translator bound to `config`, created once in the constructor. */
  T: (key: string) => string;
  /** Per-map mode manager / event bus — bound once in the constructor
   *  (ensure-style getters return the cached instance). */
  modes: ModeManager;
  events: EventBus;
  /** Every timer this manager owns (currently the preview's auto-dismiss).
   *  One owned set, released by `destroy` in one call, so a preview cannot be
   *  dismissed into a control that is already gone. */
  timers: Timers;
  dragCleanup?: () => void;
  /** The live crop gesture, or null. Owned by platform/dragSession, so the
   *  ending is the same one every other drag in the tree gets. */
  dragSession?: DragSession | null;
  /** The release's own event, when a release is what ends the gesture; an
   *  interrupt names no target, so the recorded capture is used instead. */
  dragEndEvent?: PointerEvent | null;
  interactionCleanup?: () => void;
  escapeCleanup?: () => void;
  cropMousedownCleanup?: () => void;
  mapContainer: HTMLElement;
  cropState: CropState | null;
  exportCtrl: HTMLElement | null;
  exportToolBar: HTMLElement | null;
  exportOverlay: HTMLElement | null;
  /** Surface-change subscription for the blocker, released with the overlay. */
  exportOverlayCleanup?: (() => void) | null;
  isExporting: boolean;
  /** Explicit export session phase — the one owner of the mode claim. */
  exportPhase: ExportPhase;
  /** Generation of the render in flight; teardown bumps it so a canvas or
   *  progress callback from a retired pipeline is dropped (see doRender). */
  renderToken: number;
  pixelOverLimit: boolean;
  lastScreenRect: CropRect | null;
  savedBounds: SavedBounds | null;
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

  // Method bodies live in crop.ts / session.ts / persistence.ts and are
  // installed via Object.assign below. Declared here so the class type
  // matches the pre-split public surface.
  declare onPointerDown: (event: PointerEvent) => void;
  declare onPointerMove: (event: PointerEvent) => void;
  declare onPointerUp: (event: PointerEvent) => void;
  declare onPointerCancel: (event: PointerEvent) => void;
  declare onKeyDown: (event: KeyboardEvent) => void;
  declare onKeyUp: (event: KeyboardEvent) => void;
  declare nudgeStart: (key: string) => void;
  declare nudgeStop: () => void;
  declare isEditing: () => boolean;
  declare applyRect: (r: CropRect, withHint?: boolean) => void;
  declare resetCropBox: () => void;
  declare nudgeCropBox: (key: string) => void;
  declare nudgeCropBoxDelta: (dx: number, dy: number) => void;
  declare defaultRect: () => CropRect;
  declare checkPixelLimit: (r: CropRect) => void;
  declare loadSavedBounds: () => void;
  declare saveBounds: (bounds: GeoBounds) => void;
  declare restoreFromSavedBounds: () => void;
  declare onMapChange: (skipHint?: boolean) => void;
  declare lockMap: () => void;
  declare unlockMap: () => void;
  declare doExport: () => void;
  declare doRender: (
    r: CropRect,
    scaleValue: number,
    bg: string | undefined,
    geoBounds: GeoBounds | undefined,
    onProgress?: (percent: number) => void,
  ) => Promise<void>;
  declare enlargeAndRender: (
    r: CropRect,
    scaleValue: number,
    bg: string | undefined,
    geoBounds: GeoBounds,
    vpW: number,
    vpH: number,
    onProgress?: (percent: number) => void,
  ) => void;
  declare onRenderSuccess: (
    canvas: HTMLCanvasElement,
    hideEls: NodeListOf<Element>,
  ) => void;
  declare finishExport: (canvas: HTMLCanvasElement) => Promise<void>;
  declare claimDownload: (blob: Blob, filename: string) => void;
  declare showPreview: (blob: Blob) => void;
  declare endExport: () => void;
  declare downloadGeoTiff: (canvas: HTMLCanvasElement, name: string) => void;
  declare onRenderError: (err: Error, hideEls: NodeListOf<Element>) => void;
  declare removeExportOverlay: () => void;
  declare mountExportBlocker: () => void;
  declare abortExport: () => void;

  constructor(
    mapInstance: L.Map,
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
    this.T = T;
    this.modes = ensureModes(this.map);
    this.events = ensureEvents(this.map);
    this.timers = createTimers();

    this.cropState = null;
    this.exportCtrl = null;
    this.exportToolBar = null;
    this.exportOverlay = null;
    this.isExporting = false;
    this.exportPhase = "idle";
    this.renderToken = 0;
    this.pixelOverLimit = false;
    this.lastScreenRect = null;
    this.savedBounds = null;
    this.lastTileFailures = null;
    this.lastRenderStats = null;
    this.loadSavedBounds();

    this.dragState = {
      dragging: false,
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

  attachUI(ctrl: HTMLElement, toolBar: HTMLElement) {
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
    // Derived, never written independently: an in-flight render and the mode
    // claim are the same fact.
    this.isExporting = phase === "exporting";
    const mode =
      phase === "exporting" ? "exporting" : phase === "crop" ? "selecting" : null;
    this.modes.setMode(this.config.name, mode);
  }

  registerShortcuts(): void {
    this.interactionCleanup = registerInteractions(this);
  }

  unregisterShortcuts(): void {
    this.interactionCleanup?.();
    this.interactionCleanup = undefined;
  }
}

// Install the split method bodies on the prototype. Own-property assignment
// (not a wrapper) keeps `this.x()` call-through spyable and the runtime cost
// identical to the pre-split class methods.
Object.assign(ExportManager.prototype, cropMethods, persistenceMethods, sessionMethods);

export { ExportManager, canvasToBlob };
export type { CropState, DragState };
