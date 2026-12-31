// control/ExportControl/ui — export panel DOM construction and event binding
// ExportControl UI — DOM construction and event binding.
// Standalone functions called with `mgr` (ExportManager instance) as first param.
import * as CONST from "./const.js";
import * as SVGs from "./icon.js";
import { registerCropPointerDown } from "./interaction.js";
import type { ExportManager } from "./manager.js";
import { type CropRect, EXPORT_PHASE } from "./type.js";
import { bindMapSync } from "#core/leaflet/index.js";
import { guardBlocked } from "#core/lifecycle/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import { createIconButton, dom } from "#platform/dom.js";
import { formatNumber } from "#platform/format.js";
import * as Icons from "#platform/icon.js";
import { BUTTON_CLASS, type ButtonClass, PANEL_CLASS } from "#ui/index.js";

/** Join the shared dot look with a local positioning hook into a full
 *  className. `hollow` / `solid` select the fill variant from button.css. */
const dotClass = (kind: "hollow" | "solid", hook: string): string =>
  `${BUTTON_CLASS.DOT satisfies ButtonClass} ${kind === "hollow" ? BUTTON_CLASS.DOT_HOLLOW : BUTTON_CLASS.DOT_SOLID} ${hook}`;

/** Toolbar action button config. */
interface ToolbarButton {
  title: string;
  svg: string;
  onclick: (mgr: ExportManager) => void;
}

/**
 * Render confirm/cancel action buttons into the crop toolbar.
 * Shared by showCropBox / lockCropBox / unlockCropBox.
 */
const renderToolbarActions = (
  mgr: ExportManager,
  { confirm, cancel }: { confirm: ToolbarButton; cancel: ToolbarButton },
) => {
  const actions = mgr.cropState?.actions ?? mgr.exportToolBar;
  if (!actions) return;
  // Clear the owned toolbar before the createIconButton rebuild.
  actions.replaceChildren();
  createIconButton({
    class: `${PANEL_CLASS.TOOL_BTN} ${CONST.CLASSES.CONFIRM}`,
    title: confirm.title,
    svg: confirm.svg,
    parent: actions,
    onclick: event => {
      event.stopPropagation();
      confirm.onclick(mgr);
    },
  });
  createIconButton({
    class: `${PANEL_CLASS.TOOL_BTN} ${CONST.CLASSES.CANCEL} ${PANEL_CLASS.CLOSE_BTN}`,
    title: cancel.title,
    svg: cancel.svg,
    parent: actions,
    onclick: event => {
      event.stopPropagation();
      cancel.onclick(mgr);
    },
  });
};

/** Update crop box element position/size. */
const updateBoxStyle = (mgr: ExportManager, el: HTMLElement, r: CropRect) => {
  el.style.left = `${r.left}px`; // placement-adapter: crop-box overlay, not an anchored popup
  el.style.top = `${r.top}px`; // placement-adapter: crop-box overlay, not an anchored popup
  el.style.width = `${r.width}px`;
  el.style.height = `${r.height}px`;
};

/**
 * Sync Leaflet's built-in keyboard handler with the crop box state.
 * It pans on arrow keys and zooms on +/- when the map container is focused,
 * which would fight arrow-key nudging — so it stays disabled while the box
 * is being edited (unlocked). When locked (where the documented "+/- zoom"
 * hint applies) or when the box is removed, the handler returns to the
 * state it had before crop editing disabled it — the handler is shared
 * Leaflet state, so a user who had it off before must find it off again,
 * not blindly re-enabled. Entering editing records that prior state once
 * (repeat syncs while editing keep the first record); leaving editing
 * without a record changes nothing, so the sync is idempotent and a
 * missing keyboard handler is tolerated.
 */
/** Pre-crop `keyboard.enabled()` state per manager, recorded on entering
 *  crop editing and consumed on leaving it. Absent = this control did not
 *  disable the handler, so there is nothing to restore. */
const cropKeyboardPrior = new WeakMap<object, boolean>();

const syncCropKeyboard = (mgr: ExportManager) => {
  const keyboard = mgr.map?.keyboard;
  if (!keyboard) return;
  const editing = !!mgr.cropState && !mgr.cropState.isLocked;
  if (editing) {
    if (!cropKeyboardPrior.has(mgr)) {
      cropKeyboardPrior.set(
        mgr,
        typeof keyboard.enabled === "function" ? keyboard.enabled() : true,
      );
    }
    keyboard.disable();
    return;
  }
  if (!cropKeyboardPrior.has(mgr)) return;
  const wasEnabled = cropKeyboardPrior.get(mgr)!;
  cropKeyboardPrior.delete(mgr);
  if (wasEnabled) keyboard.enable();
  else if (typeof keyboard.enabled === "function" && keyboard.enabled()) {
    keyboard.disable();
  }
};

/** Show a global hint (e.g. exporting status). Loading states pass
 *  `withLoadingIcon` so the hint renders the built-in spinner. */
const showGlobalHint = (
  mgr: ExportManager,
  text: string,
  duration = HINT_DURATION.PERSIST,
  withLoadingIcon = false,
) => {
  mgr.map.foliplus!.hint.set(mgr.config.name, "", text, {
    duration: duration || HINT_DURATION.PERSIST,
    icon: withLoadingIcon ? "loading" : undefined,
  });
};

/** Show a hint with crop box size info. */
const showHintWithInfo = (mgr: ExportManager, r: CropRect, instruction?: string) => {
  mgr.checkPixelLimit(r);
  mgr.map.foliplus!.hint.set(
    mgr.config.name,
    "size",
    `${mgr.translate("label_size_prefix")}${Math.round(r.width)} × ${Math.round(r.height)} ${mgr.translate("label_size_suffix")}${instruction ? ` — ${instruction}` : ""}`,
    { duration: HINT_DURATION.PERSIST },
  );
  if (mgr.isPixelOverLimit) {
    mgr.map.foliplus!.hint.set(
      mgr.config.name,
      "limit",
      mgr
        .translate("err_too_large")
        .replace(
          "{limit}",
          formatNumber(mgr.config.maxPixels!, "auto", mgr.config.localeCode),
        ),
      { duration: HINT_DURATION.PERSIST },
    );
  } else mgr.map.foliplus!.hint.clear(mgr.config.name, "limit");
};

/** Build the crop box DOM and attach events. */
const showCropBox = (mgr: ExportManager) => {
  if (mgr.cropState) return;
  // Symmetric lock with the other interactive components (measure / focus).
  if (
    guardBlocked(
      mgr.map,
      mgr.config.name,
      mgr.translate("blocked"),
      CONST.exportBlockers(mgr.translate),
    )
  ) {
    return;
  }
  // Enter crop interaction: block measurement immediately (not just at
  // download), so map interaction is not interrupted by measure clicks. The
  // phase owns the mode claim, so the crop box cannot disagree with it.
  mgr.setExportPhase(EXPORT_PHASE.CROP);
  const mapRect = mgr.mapContainer.getBoundingClientRect();
  let box;

  if (mgr.savedBounds) {
    const nw = mgr.map.latLngToContainerPoint(
      L.latLng(mgr.savedBounds.nw.lat, mgr.savedBounds.nw.lng),
    );
    const se = mgr.map.latLngToContainerPoint(
      L.latLng(mgr.savedBounds.se.lat, mgr.savedBounds.se.lng),
    );
    box = {
      left: Math.min(nw.x, se.x),
      top: Math.min(nw.y, se.y),
      width: Math.max(1, Math.abs(se.x - nw.x)),
      height: Math.max(1, Math.abs(se.y - nw.y)),
    };
  } else if (mgr.lastScreenRect) {
    box = {
      left: Math.max(
        0,
        Math.min(mgr.lastScreenRect.left, mapRect.width - CONST.CROP.MIN_SIZE),
      ),
      top: Math.max(
        0,
        Math.min(mgr.lastScreenRect.top, mapRect.height - CONST.CROP.MIN_SIZE),
      ),
      width: mgr.lastScreenRect.width,
      height: mgr.lastScreenRect.height,
    };
    box.width = Math.max(
      CONST.CROP.MIN_SIZE,
      Math.min(box.width, mapRect.width - box.left),
    );
    box.height = Math.max(
      CONST.CROP.MIN_SIZE,
      Math.min(box.height, mapRect.height - box.top),
    );
  } else {
    // Default centered box — shared with manager.resetCropBox (R shortcut).
    box = mgr.defaultRect();
  }

  const overlay = dom.el("div", {
    class: `${CONST.CLASSES.EXPORT_OVERLAY} ${PANEL_CLASS.ACTIVE}`,
    parent: mgr.mapContainer,
  });
  mgr.mapContainer.classList.add(CONST.CLASSES.EXPORT_MODE);
  document.body.classList.add(CONST.CLASSES.EXPORT_MODE);
  const cropBox = dom.el("div", {
    class: CONST.CLASSES.EXPORT_BOX,
    parent: mgr.mapContainer,
  });

  ["tl", "tr", "bl", "br", "t", "b", "l", "r"].forEach(pos => {
    dom.el("div", {
      class: `${dotClass("hollow", CONST.CLASSES.HANDLE)} ${pos}`,
      parent: cropBox,
      "data-pos": pos,
    });
  });
  dom.el("div", {
    class: dotClass("solid", CONST.CLASSES.EXPORT_CROP_CENTER),
    parent: cropBox,
  });

  renderToolbarActions(mgr, {
    confirm: {
      title: mgr.translate("btn_confirm"),
      svg: SVGs.ICON_CHECK,
      onclick: () => mgr.lockCropBox(),
    },
    cancel: {
      title: mgr.translate("btn_cancel"),
      svg: Icons.ICON_CLOSE,
      onclick: () => mgr.removeCropBox(),
    },
  });
  mgr.exportCtrl?.classList.remove(PANEL_CLASS.COLLAPSED);
  mgr.exportCtrl?.classList.add(PANEL_CLASS.EXPANDED);

  mgr.cropState = {
    overlay,
    box: cropBox,
    rect: box,
    isLocked: false,
    actions: mgr.exportToolBar!,
  };
  updateBoxStyle(mgr, cropBox, box);
  showHintWithInfo(mgr, box, mgr.translate("hint_unlocked"));
  mgr.cropPointerdownCleanup = registerCropPointerDown(mgr, cropBox);
  mgr.registerShortcuts();
  // Unlocked editing → disable Leaflet's keyboard so arrows nudge, not pan.
  syncCropKeyboard(mgr);
};

/** Update toolbar for locked state (export button). */
const lockCropBox = (mgr: ExportManager, skipHint = false) => {
  if (!mgr.cropState || mgr.cropState.isLocked) return;
  mgr.cropState.isLocked = true;
  mgr.cropState.box.classList.add(CONST.CLASSES.LOCKED);
  // Drop the editing class if an arrow-key nudge is still in flight — nudging
  // suppresses the box transition, which a locked box should not keep.
  mgr.cropState.box.classList.remove(CONST.CLASSES.DRAGGING);
  const r = mgr.cropState.rect;
  mgr.cropState.savedGeoBounds = {
    nw: mgr.map.containerPointToLatLng(L.point(r.left, r.top)),
    se: mgr.map.containerPointToLatLng(L.point(r.left + r.width, r.top + r.height)),
  };
  mgr.cropState.geoBounds = mgr.cropState.savedGeoBounds;
  renderToolbarActions(mgr, {
    confirm: {
      title: mgr.translate("btn_export"),
      svg: Icons.ICON_DOWNLOAD,
      onclick: () => mgr.startExport(),
    },
    cancel: {
      title: mgr.translate("btn_cancel"),
      svg: Icons.ICON_CLOSE,
      onclick: () => mgr.unlockCropBox(),
    },
  });
  mgr.mapMoveCleanup = bindMapSync({
    map: mgr.map,
    updateEvents: ["zoomend"],
    onMove: () => {
      if (mgr.cropState?.isLocked) mgr.onMapChange(true);
    },
    onUpdate: () => {
      if (mgr.cropState?.isLocked) mgr.onMapChange();
    },
  });
  mgr.onMapChange(skipHint);
  // Locked (geo-anchored) → re-enable Leaflet's keyboard for the +/- zoom hint.
  syncCropKeyboard(mgr);
  if (!skipHint) showHintWithInfo(mgr, r, mgr.translate("hint_locked"));
};

/** Update toolbar for unlocked state (confirm button). */
const unlockCropBox = (mgr: ExportManager) => {
  if (!mgr.cropState?.isLocked) return;
  mgr.cropState.isLocked = false;
  mgr.cropState.box.classList.remove(CONST.CLASSES.LOCKED);
  if (mgr.mapMoveCleanup) mgr.mapMoveCleanup();
  renderToolbarActions(mgr, {
    confirm: {
      title: mgr.translate("btn_confirm"),
      svg: SVGs.ICON_CHECK,
      onclick: () => mgr.lockCropBox(),
    },
    cancel: {
      title: mgr.translate("btn_cancel"),
      svg: Icons.ICON_CLOSE,
      onclick: () => mgr.removeCropBox(),
    },
  });
  updateBoxStyle(mgr, mgr.cropState.box, mgr.cropState.rect);
  // Back to editing → disable Leaflet's keyboard so arrows nudge, not pan.
  syncCropKeyboard(mgr);
  showHintWithInfo(mgr, mgr.cropState.rect, mgr.translate("hint_unlocked"));
};

/** Remove crop box DOM and restore UI state. */
const removeCropBox = (mgr: ExportManager) => {
  if (!mgr.cropState) {
    // A crop phase without a box is a half-torn state; release the claim so the
    // map does not stay blocked by a session that no longer exists.
    if (mgr.exportPhase === EXPORT_PHASE.CROP) mgr.setExportPhase(EXPORT_PHASE.IDLE);
    return;
  }
  mgr.lastScreenRect = Object.assign({}, mgr.cropState.rect);
  mgr.mapContainer.classList.remove(CONST.CLASSES.EXPORT_MODE);
  document.body.classList.remove(CONST.CLASSES.EXPORT_MODE);
  mgr.unregisterShortcuts();
  mgr.dragCleanup?.();
  // The crop session is going away, so no interrupt should reach this manager.
  // End a gesture that is still live: the session restores the box's own
  // state, and leaving it running would keep the drag listeners installed.
  mgr.dragSession?.end();
  mgr.dragSession = null;
  mgr.dragEndEvent = null;
  mgr.dragState.isDragging = false;
  mgr.dragState.dragType = null;
  mgr.dragState.pointerId = null;
  mgr.dragState.captureTarget = null;
  if (mgr.mapMoveCleanup) {
    mgr.mapMoveCleanup();
    mgr.mapMoveCleanup = null;
  }
  if (mgr.cropState.box) mgr.cropPointerdownCleanup?.();
  if (mgr.cropState.overlay?.parentNode) mgr.cropState.overlay.remove();
  if (mgr.cropState.box?.parentNode) mgr.cropState.box.remove();
  // dom-exempt: crop teardown clear of owned action buttons
  if (mgr.cropState.actions) mgr.cropState.actions.replaceChildren();
  if (mgr.exportCtrl) {
    mgr.exportCtrl.classList.remove(PANEL_CLASS.EXPANDED);
    mgr.exportCtrl.classList.add(PANEL_CLASS.COLLAPSED);
  }
  mgr.cropState = null;
  // Box removed → restore Leaflet's keyboard handler (normal map interaction).
  syncCropKeyboard(mgr);
  // Only the crop phase releases the "selecting" claim: startExport() writes
  // "exporting" before it removes the box, so an unconditional release here
  // would collapse the export's own mode (P1-1).
  if (mgr.exportPhase === EXPORT_PHASE.CROP) mgr.setExportPhase(EXPORT_PHASE.IDLE);
  mgr.map.foliplus!.hint.clear(mgr.config.name);
};

export {
  lockCropBox,
  removeCropBox,
  showCropBox,
  showGlobalHint,
  showHintWithInfo,
  unlockCropBox,
  updateBoxStyle,
};
