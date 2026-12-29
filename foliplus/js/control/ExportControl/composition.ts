// control/ExportControl/composition — binds the crop/persistence/session tables to one host.
// The manager assembles these parts once and its explicit class methods delegate
// here; bodies stay in crop.ts / persistence.ts / session.ts so there is one
// source for each behavior. Every member is an explicit arrow over the host,
// never an Object.assign onto the prototype.
import { cropMethods } from "./crop.js";
import type { ExportHost } from "./host.js";
import { persistenceMethods } from "./persistence.js";
import { sessionMethods } from "./session.js";
import type { CropRect } from "./type.js";
import type { GeoBounds } from "#core/geo/index.js";

const createExportCrop = (host: ExportHost) => ({
  applyRect: (r: CropRect, withHint?: boolean) =>
    cropMethods.applyRect(host, r, withHint),
  checkPixelLimit: (r: CropRect) => cropMethods.checkPixelLimit(host, r),
  defaultRect: () => cropMethods.defaultRect(host),
  isEditing: () => cropMethods.isEditing(host),
  nudgeCropBox: (key: string) => cropMethods.nudgeCropBox(host, key),
  nudgeCropBoxDelta: (dx: number, dy: number) =>
    cropMethods.nudgeCropBoxDelta(host, dx, dy),
  nudgeStart: (key: string) => cropMethods.nudgeStart(host, key),
  nudgeStop: () => cropMethods.nudgeStop(host),
  onKeyDown: (event: KeyboardEvent) => cropMethods.onKeyDown(host, event),
  onKeyUp: (event: KeyboardEvent) => cropMethods.onKeyUp(host, event),
  onPointerCancel: (event: PointerEvent) => cropMethods.onPointerCancel(host, event),
  onPointerDown: (event: PointerEvent) => cropMethods.onPointerDown(host, event),
  onPointerMove: (event: PointerEvent) => cropMethods.onPointerMove(host, event),
  onPointerUp: (event: PointerEvent) => cropMethods.onPointerUp(host, event),
  resetCropBox: () => cropMethods.resetCropBox(host),
});

const createExportPersistence = (host: ExportHost) => ({
  disposeSavedBounds: () => persistenceMethods.disposeSavedBounds(host),
  loadSavedBounds: () => persistenceMethods.loadSavedBounds(host),
  lockMap: () => persistenceMethods.lockMap(host),
  onMapChange: (skipHint?: boolean) => persistenceMethods.onMapChange(host, skipHint),
  restoreFromSavedBounds: () => persistenceMethods.restoreFromSavedBounds(host),
  saveBounds: (bounds: GeoBounds) => persistenceMethods.saveBounds(host, bounds),
  unlockMap: () => persistenceMethods.unlockMap(host),
});

const createExportSession = (host: ExportHost) => ({
  abortExport: () => sessionMethods.abortExport(host),
  claimDownload: (blob: Blob, filename: string) =>
    sessionMethods.claimDownload(host, blob, filename),
  startExport: () => sessionMethods.startExport(host),
  renderExport: (
    r: CropRect,
    scaleValue: number,
    bg: string | undefined,
    geoBounds: GeoBounds | undefined,
    onProgress?: (percent: number) => void,
  ) => sessionMethods.renderExport(host, r, scaleValue, bg, geoBounds, onProgress),
  downloadGeoTiff: (canvas: HTMLCanvasElement, name: string) =>
    sessionMethods.downloadGeoTiff(host, canvas, name),
  endExport: () => sessionMethods.endExport(host),
  enlargeAndRender: (
    r: CropRect,
    scaleValue: number,
    bg: string | undefined,
    geoBounds: GeoBounds,
    vpW: number,
    vpH: number,
    onProgress?: (percent: number) => void,
  ) =>
    sessionMethods.enlargeAndRender(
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
    sessionMethods.finishExport(host, canvas),
  mountExportBlocker: () => sessionMethods.mountExportBlocker(host),
  onRenderError: (err: Error, hideEls: NodeListOf<Element>) =>
    sessionMethods.onRenderError(host, err, hideEls),
  onRenderSuccess: (canvas: HTMLCanvasElement, hideEls: NodeListOf<Element>) =>
    sessionMethods.onRenderSuccess(host, canvas, hideEls),
  removeExportOverlay: () => sessionMethods.removeExportOverlay(host),
  showPreview: (blob: Blob) => sessionMethods.showPreview(host, blob),
  dismissPreview: () => sessionMethods.dismissPreview(host),
});

export { createExportCrop, createExportPersistence, createExportSession };
