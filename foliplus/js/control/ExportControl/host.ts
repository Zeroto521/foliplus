// control/ExportControl/host — the narrow manager slice shared by the composed parts.
// Each part factory in composition.ts binds one host; the manager implements this
// interface structurally (its explicit class methods are the cross-part calls), so a
// part never imports the manager class and there is no cycle.
import type { ExportBoundsRecord } from "./persistence.js";
import type {
  CropRect,
  ExportPhase,
  RenderStats,
  SavedBounds,
  TileLoadStats,
} from "./type.js";
import type { ControlEventProducer } from "#core/event/index.js";
import type { GeoBounds } from "#core/geo/index.js";
import type { ConfigExport } from "#foliplus/config-schema.js";
import type { DragSession } from "#platform/dragSession.js";
import type { RafLoop } from "#platform/rafLoop.js";
import type { Timers } from "#platform/type.js";

/** Drag state for interactive crop box adjustment. */
interface DragState {
  isDragging: boolean;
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
  isLocked: boolean;
  actions: HTMLElement;
  geoBounds?: GeoBounds;
  savedGeoBounds?: GeoBounds;
}

/** Structural slice of ExportManager shared by the explicit collaborators.
 *  Fields are the state a part reads or writes; the methods listed at the end
 *  are the cross-part calls, routed through the manager's own class delegates
 *  so a prototype spy still intercepts them. */
interface ExportHost {
  map: L.Map;
  mapContainer: HTMLElement;
  translate: (key: string) => string;
  config: ConfigExport;
  eventProducer: ControlEventProducer;
  timers: Timers;
  scheduler: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  cropState: CropState | null;
  dragState: DragState;
  dragSession?: DragSession | null;
  dragEndEvent?: PointerEvent | null;
  dragCleanup?: () => void;
  nudgeLoop?: RafLoop;
  nudgeMapRect?: DOMRect;
  nudgeActiveKey?: string;
  isPixelOverLimit: boolean;
  savedBounds: SavedBounds | null;
  /** The export-rectangle durable-record capability (see persistence.ts). */
  boundsRecord: ExportBoundsRecord;
  exportOverlay: HTMLElement | null;
  exportOverlayCleanup?: (() => void) | null;
  /** The live preview's dispose handle (its object URL + the DOM unbind), or
   *  null when no preview is on screen. Dismiss/replace/teardown all funnel
   *  through the session's one dispose point. */
  previewRelease: { url: string; dispose: () => void } | null;
  exportPhase: ExportPhase;
  /** Derived from the phase on the manager; readable here, never stored. */
  readonly isExporting: boolean;
  renderToken: number;
  lastTileFailures: TileLoadStats[] | null;
  lastRenderStats: RenderStats | null;
  // Mounted UI helpers (assigned per instance in the constructor).
  showCropBox: () => void;
  lockCropBox: (skipHint?: boolean) => void;
  unlockCropBox: () => void;
  removeCropBox: () => void;
  updateBoxStyle: (el: HTMLElement, r: CropRect) => void;
  showHintWithInfo: (r: CropRect, instruction?: string) => void;
  showGlobalHint: (text: string, duration: number, withLoadingIcon?: boolean) => void;
  // Cross-part methods, implemented by the manager's explicit class delegates.
  applyRect(r: CropRect, withHint?: boolean): void;
  checkPixelLimit(r: CropRect): void;
  claimDownload(blob: Blob, filename: string): void;
  defaultRect(): CropRect;
  startExport(): void;
  renderExport(
    r: CropRect,
    scaleValue: number,
    bg: string | undefined,
    geoBounds: GeoBounds | undefined,
    onProgress?: (percent: number) => void,
  ): Promise<void>;
  downloadGeoTiff(canvas: HTMLCanvasElement, name: string): void;
  endExport(): void;
  enlargeAndRender(
    r: CropRect,
    scaleValue: number,
    bg: string | undefined,
    geoBounds: GeoBounds,
    vpW: number,
    vpH: number,
    onProgress?: (percent: number) => void,
  ): void;
  finishExport(canvas: HTMLCanvasElement): Promise<void>;
  isEditing(): boolean;
  lockMap(): void;
  mountExportBlocker(): void;
  nudgeCropBoxDelta(dx: number, dy: number): void;
  nudgeStart(key: string): void;
  nudgeStop(): void;
  onPointerCancel(event: PointerEvent): void;
  onPointerMove(event: PointerEvent): void;
  onPointerUp(event: PointerEvent): void;
  onRenderError(err: Error, hideEls: NodeListOf<Element>): void;
  onRenderSuccess(canvas: HTMLCanvasElement, hideEls: NodeListOf<Element>): void;
  removeExportOverlay(): void;
  resetCropBox(): void;
  saveBounds(bounds: GeoBounds): void;
  setExportPhase(phase: ExportPhase): void;
  showPreview(blob: Blob): void;
  dismissPreview(): void;
  unlockMap(): void;
}

export type { CropState, DragState, ExportHost };
