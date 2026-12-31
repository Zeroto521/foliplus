// control/ExportControl/composition — binds the crop/persistence/session tables to one host.
// The manager assembles these parts once and its explicit class methods delegate
// here; bodies stay in crop.ts / persistence.ts / session.ts so there is one
// source for each behavior. Every member is an explicit arrow over the host,
// never an Object.assign onto the prototype.
import { CROP_METHODS } from "./crop.js";
import type { ExportHost } from "./host.js";
import { PERSISTENCE_METHODS } from "./persistence.js";
import { SESSION_METHODS } from "./session.js";
import type { CropRect } from "./type.js";
import type { GeoBounds } from "#core/geo/index.js";

const createExportCrop = (host: ExportHost) => ({
  applyRect: (r: CropRect, withHint?: boolean) =>
    CROP_METHODS.applyRect(host, r, withHint),
  checkPixelLimit: (r: CropRect) => CROP_METHODS.checkPixelLimit(host, r),
  defaultRect: () => CROP_METHODS.defaultRect(host),
  isEditing: () => CROP_METHODS.isEditing(host),
  nudgeCropBox: (key: string) => CROP_METHODS.nudgeCropBox(host, key),
  nudgeCropBoxDelta: (dx: number, dy: number) =>
    CROP_METHODS.nudgeCropBoxDelta(host, dx, dy),
  nudgeStart: (key: string) => CROP_METHODS.nudgeStart(host, key),
  nudgeStop: () => CROP_METHODS.nudgeStop(host),
  onKeyDown: (event: KeyboardEvent) => CROP_METHODS.onKeyDown(host, event),
  onKeyUp: (event: KeyboardEvent) => CROP_METHODS.onKeyUp(host, event),
  onPointerCancel: (event: PointerEvent) => CROP_METHODS.onPointerCancel(host, event),
  onPointerDown: (event: PointerEvent) => CROP_METHODS.onPointerDown(host, event),
  onPointerMove: (event: PointerEvent) => CROP_METHODS.onPointerMove(host, event),
  onPointerUp: (event: PointerEvent) => CROP_METHODS.onPointerUp(host, event),
  resetCropBox: () => CROP_METHODS.resetCropBox(host),
});

const createExportPersistence = (host: ExportHost) => ({
  disposeSavedBounds: () => PERSISTENCE_METHODS.disposeSavedBounds(host),
  loadSavedBounds: () => PERSISTENCE_METHODS.loadSavedBounds(host),
  lockMap: () => PERSISTENCE_METHODS.lockMap(host),
  onMapChange: (skipHint?: boolean) => PERSISTENCE_METHODS.onMapChange(host, skipHint),
  restoreFromSavedBounds: () => PERSISTENCE_METHODS.restoreFromSavedBounds(host),
  saveBounds: (bounds: GeoBounds) => PERSISTENCE_METHODS.saveBounds(host, bounds),
  unlockMap: () => PERSISTENCE_METHODS.unlockMap(host),
});

const createExportSession = (host: ExportHost) => ({
  abortExport: () => SESSION_METHODS.abortExport(host),
  claimDownload: (blob: Blob, filename: string) =>
    SESSION_METHODS.claimDownload(host, blob, filename),
  startExport: () => SESSION_METHODS.startExport(host),
  renderExport: (
    r: CropRect,
    scaleValue: number,
    bg: string | undefined,
    geoBounds: GeoBounds | undefined,
    onProgress?: (percent: number) => void,
  ) => SESSION_METHODS.renderExport(host, r, scaleValue, bg, geoBounds, onProgress),
  downloadGeoTiff: (canvas: HTMLCanvasElement, name: string) =>
    SESSION_METHODS.downloadGeoTiff(host, canvas, name),
  endExport: () => SESSION_METHODS.endExport(host),
  enlargeAndRender: (
    r: CropRect,
    scaleValue: number,
    bg: string | undefined,
    geoBounds: GeoBounds,
    vpW: number,
    vpH: number,
    onProgress?: (percent: number) => void,
  ) =>
    SESSION_METHODS.enlargeAndRender(
      host,
      r,
      scaleValue,
      bg,
      geoBounds,
      vpW,
      vpH,
      onProgress,
    ),
  finishExport: (canvas: HTMLCanvasElement) =>
    SESSION_METHODS.finishExport(host, canvas),
  mountExportBlocker: () => SESSION_METHODS.mountExportBlocker(host),
  onRenderError: (err: Error, hideEls: NodeListOf<Element>) =>
    SESSION_METHODS.onRenderError(host, err, hideEls),
  onRenderSuccess: (canvas: HTMLCanvasElement, hideEls: NodeListOf<Element>) =>
    SESSION_METHODS.onRenderSuccess(host, canvas, hideEls),
  removeExportOverlay: () => SESSION_METHODS.removeExportOverlay(host),
  showPreview: (blob: Blob) => SESSION_METHODS.showPreview(host, blob),
  dismissPreview: () => SESSION_METHODS.dismissPreview(host),
});

export { createExportCrop, createExportPersistence, createExportSession };
