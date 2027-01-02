// control/ExportControl/crop — crop box editing: pointer drag, keyboard nudge, pixel limits
// ExportControl crop box editing — pointer drag, keyboard nudge, pixel limit.
// Bodies take the ExportHost; composition.ts binds one host and the manager's
// explicit class methods delegate here, so cross-part calls stay spyable.
import * as CONST from "./const.js";
import type { ExportHost } from "./host.js";
import { registerDrag } from "./interaction.js";
import type { CropRect } from "./type.js";
import { exportedPixelSize, resolveExportScale } from "./util.js";
import { beginDragSession } from "#platform/dragSession.js";
import { clamp } from "#platform/math.js";
import { rafLoop } from "#platform/rafLoop.js";
import { KEY } from "#ui/index.js";

/** The drag type that moves the whole crop box (handle positions come from the
 *  dataset and are not this sentinel). */
const CROP_DRAG_MOVE = "move";

/** Map an arrow-key name to a unit direction vector. Unknown keys → no-op. */
const nudgeDirection = (key: string): { x: number; y: number } =>
  key === "ArrowLeft"
    ? { x: -1, y: 0 }
    : key === "ArrowRight"
      ? { x: 1, y: 0 }
      : key === "ArrowUp"
        ? { x: 0, y: -1 }
        : key === "ArrowDown"
          ? { x: 0, y: 1 }
          : { x: 0, y: 0 };

/** True while the crop box is open and being edited (not locked). */
const isEditing = (m: ExportHost): boolean => {
  return !!m.cropState && !m.cropState.isLocked;
};

/** Apply a new rect: update state, box style, and (optionally) the size hint. */
const applyRect = (m: ExportHost, r: CropRect, withHint = true) => {
  if (!m.cropState) return;
  m.cropState.rect = r;
  m.updateBoxStyle(m.cropState.box, r);
  if (withHint) m.showHintWithInfo(r, m.translate("hint_unlocked"));
};

/** Default centered crop box (same as the no-history branch of showCropBox). */
const defaultRect = (m: ExportHost): CropRect => {
  const mapRect = m.mapContainer.getBoundingClientRect();
  const padW = mapRect.width * CONST.CROP.PADDING_RATIO;
  const padH = mapRect.height * CONST.CROP.PADDING_RATIO;
  return {
    left: padW,
    top: padH,
    width: mapRect.width - padW * 2,
    height: mapRect.height - padH * 2,
  };
};

/** Reset the unlocked crop box to the default centered size. */
const resetCropBox = (m: ExportHost) => {
  if (!m.isEditing()) return;
  m.applyRect(m.defaultRect());
};

/** Apply an already-computed (possibly fractional) delta to the crop box.
 *  Used by the frame-aligned nudge loop: it floors the delta so the DOM
 *  position stays integral while the caller carries the decimal remainder in
 *  an accumulator — giving smooth continuous motion at a controlled speed.
 *  Clamps within the same map bounds as nudgeCropBox(). */
const nudgeCropBoxDelta = (m: ExportHost, dx: number, dy: number) => {
  const st = m.cropState;
  if (!st) return;
  const mapRect = m.nudgeMapRect ?? m.mapContainer.getBoundingClientRect();
  const r = Object.assign({}, st.rect);
  r.left = clamp(r.left + Math.floor(dx), 0, mapRect.width - r.width);
  r.top = clamp(r.top + Math.floor(dy), 0, mapRect.height - r.height);
  st.box.classList.add(CONST.CLASSES.DRAGGING);
  m.applyRect(r, false);
};

/** Nudge the unlocked crop box by NUDGE_STEP px in an arrow direction. */
const nudgeCropBox = (m: ExportHost, key: string) => {
  if (!m.isEditing()) return;
  const direction = nudgeDirection(key);
  // Call through the instance so a test that replaces
  // manager.nudgeCropBoxDelta still intercepts.
  m.nudgeCropBoxDelta(
    direction.x * CONST.CROP.NUDGE_STEP,
    direction.y * CONST.CROP.NUDGE_STEP,
  );
};

/** Stop the smooth-nudge loop. Also clears the suppressed-transition
 *  class; when nudgeStart() re-creates a loop (direction switch) the very
 *  next sync tick re-adds it, so there is no visible flicker. */
const nudgeStop = (m: ExportHost) => {
  const loop = m.nudgeLoop;
  m.nudgeLoop = undefined;
  m.nudgeMapRect = undefined;
  m.nudgeActiveKey = undefined;
  m.cropState?.box.classList.remove(CONST.CLASSES.DRAGGING);
  loop?.stop();
};

/** Start the smooth-nudge loop for a held arrow key. */
const nudgeStart = (m: ExportHost, key: string) => {
  if (!m.isEditing()) return;
  // Stop any loop running for a previous direction first, so holding Right
  // then pressing Up doesn't leave a stale loop nudging right for ~500ms.
  m.nudgeStop();
  // Cache the map container rect once at loop start. The map can't move
  // while the loop runs (map keyboard drag/zoom are disabled via
  // ModeManager), so getBoundingClientRect() is stable — avoids calling it
  // 60 times per second inside the rafLoop.
  m.nudgeMapRect = m.mapContainer.getBoundingClientRect();
  // Remember which arrow key this loop is for so a fresh press of a
  // different direction re-starts, while OS auto-repeat of the same key is
  // ignored (one tap = exactly one sync frame regardless of repeat rate).
  m.nudgeActiveKey = key;
  // Fractional accumulator so held-key motion is smooth at 60fps: each
  // scheduled frame adds perFrame px, the floored integer is applied, and
  // the remainder carries forward. Running at the loop's native 16ms cadence
  // keeps updates on a steady beat. The sync first frame (the tap) is
  // handled separately so a quick tap still yields exactly NUDGE_STEP.
  const perFrame = CONST.CROP.NUDGE_SPEED / 60;
  let accX = 0;
  let accY = 0;
  let syncFrame = true;
  // Gate the continuous stream behind a hold delay: a quick tap must stop
  // after the single sync step, even though the rafLoop keeps ticking until
  // keyup. Only once the hold passes NUDGE_HOLD_DELAY does per-frame motion
  // begin. This keeps "tap once" = exactly one NUDGE_STEP, independent of
  // OS auto-repeat rate or how quickly the user releases.
  // Capture press time once at entry; the elapsed check lives inside the
  // rafLoop tick so we don't need a separate setTimeout call (which would
  // require calling m.scheduler as a method and throw Illegal invocation
  // in production).
  const pressTime = performance.now();
  m.nudgeLoop = rafLoop(
    (k?: string) => {
      // unreachable: rafLoop.start() sets the key before every tick, so k is
      // always the arrow key here — the nullish fallback cannot run.
      /* v8 ignore next */
      const direction = nudgeDirection(k ?? key);
      if (syncFrame) {
        syncFrame = false;
        m.nudgeCropBoxDelta(
          direction.x * CONST.CROP.NUDGE_STEP,
          direction.y * CONST.CROP.NUDGE_STEP,
        );
      } else if (performance.now() - pressTime > CONST.CROP.NUDGE_HOLD_DELAY) {
        // Carry the fractional remainder with the sign of the motion. A plain
        // `(acc + perFrame) % 1` keeps the remainder positive, so `Math.floor`
        // on the negative directions takes one extra pixel every frame:
        // left/up moved ~20% faster than right/down.
        const stepX = accX + direction.x * perFrame;
        const stepY = accY + direction.y * perFrame;
        const dx = Math.trunc(stepX);
        const dy = Math.trunc(stepY);
        accX = stepX - dx;
        accY = stepY - dy;
        m.nudgeCropBoxDelta(dx, dy);
      }
      // Holding but the gate has not yet passed -> stay put (no per-frame
      // motion). A quick tap therefore yields exactly the single sync step.
      // If the box was locked or removed (e.g. Enter, Escape) the nudge
      // returns early, but it doesn't return true — detect it explicitly
      // and stop the loop so we never write to a gone/locked box.
      if (!m.isEditing()) {
        // Clean up the suppressed-transition class on auto-stop. Explicit
        // nudgeStop() (from keyup) also clears it, so this covers the Enter/
        // Escape path where keyup never fires for the arrow key.
        m.cropState?.box.classList.remove(CONST.CLASSES.DRAGGING);
        return true;
      }
      return false;
    },
    { scheduler: m.scheduler },
  );
  m.nudgeLoop.start(key);
};

/** Check pixel limit and set isPixelOverLimit flag. The limit judges the
 *  exported image (crop CSS size × export scale, rounded exactly as the
 *  renderer rounds it), so the editing hint and the export refusal agree.
 *  Strictly greater than max_pixels is over; equal is allowed. */
const checkPixelLimit = (m: ExportHost, r: CropRect) => {
  const size = exportedPixelSize(r, resolveExportScale());
  m.isPixelOverLimit =
    CONFIG.maxPixels != null && size.width * size.height > CONFIG.maxPixels;
};

const onPointerDown = (m: ExportHost, event: PointerEvent) => {
  const st = m.cropState;
  if (!st || st.isLocked) return;
  // One gesture at a time. A second pointer arriving mid-drag would overwrite
  // both cleanups below, leaking the first pair: the document drag listeners
  // and the page-level interrupt subscription would never be released, and the
  // first pointer's session would be unreachable. The slider primitive states
  // the same rule for the same reason.
  if (m.dragState.isDragging) return;
  const target = event.target as HTMLElement;
  let type: string | null = null;
  if (target.classList.contains(CONST.CLASSES.HANDLE)) {
    type = target.dataset.pos ?? null;
  } else if (
    target.classList.contains(CONST.CLASSES.EXPORT_CROP_CENTER) ||
    target.classList.contains(CONST.CLASSES.EXPORT_BOX)
  ) {
    type = CROP_DRAG_MOVE;
  } else return;

  // Claim the press. This must come after the target check: the handler also
  // runs for presses on the map outside the box, and preventing those would
  // swallow native behavior (map drag, tile click, focus move) for every
  // pointerdown on the page while a crop box is open.
  //
  // stopImmediatePropagation, not stopPropagation: the pointerdown wrapper in
  // core/interaction.ts has already preventDefault+stopPropagation'd the event
  // *before* calling this handler, so stopPropagation here is a no-op and a
  // second listener on the same box element would still run. The mouse
  // compatibility event the browser queues for this pointerdown is a separate
  // event entirely — what actually keeps LayerControl's document-level
  // mousedown (drop-the-cursor-on-outside-press) from firing mid-drag is
  // preventDefault above: mouse* compatibility events are only dispatched
  // when the pointerdown was not prevented.
  event.preventDefault();
  event.stopImmediatePropagation();

  // Claim the pointer: every later pointermove/pointerup for this pointer
  // arrives at `target` and bubbles to the document drag listener even when
  // the cursor is over another element. Mouse events have no capture
  // contract, so a single move event routed to a different target
  // (crossing the Leaflet controls above the crop overlay, or a tile
  // boundary) is silently dropped and the box lands short of the cursor.
  if (event.pointerId !== null && target.setPointerCapture) {
    try {
      target.setPointerCapture(event.pointerId);
      // Remembered so an interrupt (which names no target) can give the
      // capture back: a capture never released keeps routing moves to an
      // element the user has left.
      m.dragState.captureTarget = target;
    } catch {
      // best-effort — some browsers reject capture during the same
      // gesture that started it; the incremental-delta fallback below
      // still works, just without the anti-drop guarantee.
    }
  }

  m.dragState.isDragging = true;
  m.dragState.dragType = type;
  m.dragState.pointerId = event.pointerId ?? null;
  // Disable the box transition during drag so it tracks the cursor
  // instantly (the 0.15s lag made the box feel "behind" the cursor and
  // caused accidental drags). Re-enabled in onPointerUp.
  st.box.classList.add(CONST.CLASSES.DRAGGING);
  // Anchor the first delta to the pointer position at press time so the
  // box doesn't lurch by the distance already travelled before
  // registerDrag's document listeners fire.
  m.dragState.lastX = event.clientX;
  m.dragState.lastY = event.clientY;
  m.dragCleanup = registerDrag(m);
  // A pointerup only reaches a focused page, so the gesture needs an ending
  // that does not depend on it: the drag session ends this one on the
  // pointer's own button state or on the page-level interrupt, exactly once.
  m.dragSession = beginDragSession(() => finishCropDrag(m), {
    pointerId: event.pointerId ?? null,
  });
};

const onPointerMove = (m: ExportHost, event: PointerEvent) => {
  const st = m.cropState;
  if (!st || !m.dragState.isDragging) return;
  // The move carries the truth about the button: `buttons === 0` means the
  // release already happened, somewhere this page could not hear it. The
  // session ends the gesture and this move is not applied.
  if (m.dragSession && !m.dragSession.track(event)) return;
  // Resolve the box before consuming the anchor: an event arriving after
  // the crop box was removed must not advance lastX/lastY, or the next
  // drag's first move would measure from a stale point.
  const type = m.dragState.dragType;
  // Incremental delta from the last pointer position, applied to the
  // *current* rect. The deltas telescope into the total displacement, so
  // clamping one frame never accumulates into a jump on the next.
  const dx = event.clientX - m.dragState.lastX;
  const dy = event.clientY - m.dragState.lastY;
  m.dragState.lastX = event.clientX;
  m.dragState.lastY = event.clientY;
  const mapRect = m.mapContainer.getBoundingClientRect();
  const cur = st.rect;
  const nextRect = Object.assign({}, cur);
  if (type === CROP_DRAG_MOVE) {
    nextRect.left = clamp(cur.left + dx, 0, mapRect.width - nextRect.width);
    nextRect.top = clamp(cur.top + dy, 0, mapRect.height - nextRect.height);
  } else if (type) {
    if (["tl", "l", "bl"].includes(type)) {
      const maxDx = cur.width - CONST.CROP.MIN_SIZE;
      const delta = clamp(dx, -cur.left, maxDx);
      nextRect.left = cur.left + delta;
      nextRect.width = cur.width - delta;
    }
    if (["tr", "r", "br"].includes(type)) {
      const maxDx = mapRect.width - (cur.left + cur.width);
      const minDx = CONST.CROP.MIN_SIZE - cur.width;
      const delta = clamp(dx, minDx, maxDx);
      nextRect.width = cur.width + delta;
    }
    if (["tl", "t", "tr"].includes(type)) {
      const maxDy = cur.height - CONST.CROP.MIN_SIZE;
      const delta = clamp(dy, -cur.top, maxDy);
      nextRect.top = cur.top + delta;
      nextRect.height = cur.height - delta;
    }
    if (["bl", "b", "br"].includes(type)) {
      const maxDy = mapRect.height - (cur.top + cur.height);
      const minDy = CONST.CROP.MIN_SIZE - cur.height;
      const delta = clamp(dy, minDy, maxDy);
      nextRect.height = cur.height + delta;
    }
  }
  st.rect = nextRect;
  m.updateBoxStyle(st.box, nextRect);
  // Only update the hint when the size changes (resize), not on pure move
  if (type !== CROP_DRAG_MOVE) {
    m.showHintWithInfo(nextRect, m.translate("hint_unlocked"));
  }
};

/** The one restore path. Every ending arrives here through the drag session —
 *  a release on this page, a release over another window, a window blur, a
 *  hidden tab, a cancelled pointer — so the box cannot be left mid-drag and
 *  the document listeners cannot outlive the gesture. The session guarantees
 *  exactly one call. */
const finishCropDrag = (m: ExportHost) => {
  const event = m.dragEndEvent;
  m.dragEndEvent = null;
  m.dragSession = null;
  const wasDragging = m.dragState.isDragging;
  const pointerId = m.dragState.pointerId;
  const captureTarget = m.dragState.captureTarget;
  m.dragState.isDragging = false;
  m.dragState.dragType = null;
  m.dragState.pointerId = null;
  m.dragState.captureTarget = null;
  // Drop the document-level drag listeners — the gesture is over. Every
  // pointerdown registered a fresh set via registerDrag, so without this
  // each drag accumulates three more entries (shortcuts array growth, and
  // every pointer event re-sorting them) until the crop box closes.
  if (wasDragging) {
    m.dragCleanup?.();
    m.dragCleanup = undefined;
  }
  // Give the pointer back. A release carries the element that holds it; an
  // interrupt names no target, so the one recorded at press time is used.
  const releaseId = event?.pointerId ?? pointerId ?? null;
  const releaseTarget =
    event?.target instanceof Element ? event.target : (captureTarget ?? null);
  if (wasDragging && releaseId !== null && releaseTarget) {
    // event.target can be document or any non-element (jsdom, synthetic
    // events) — only Elements have hasPointerCapture. Browsers also
    // release capture automatically on pointerup, so this is belt and
    // braces for pointercancel, which has no such guarantee.
    if (releaseTarget.hasPointerCapture?.(releaseId)) {
      try {
        releaseTarget.releasePointerCapture(releaseId);
      } catch {
        // capture already gone
      }
    }
  }
  // Re-enable transition so the box animates smoothly to its final
  // position on the next non-drag style update (e.g. after unlock).
  if (wasDragging && m.cropState?.box) {
    m.cropState.box.classList.remove(CONST.CLASSES.DRAGGING);
  }
};

/** The release path: hand the event to the session, which owns the restore.
 *  Keeping this thin is deliberate — all the resetting lives in one place
 *  (finishCropDrag), so the release and the interrupt cannot drift apart. */
const onPointerUp = (m: ExportHost, event: PointerEvent) => {
  m.dragEndEvent = event ?? null;
  if (m.dragSession) {
    m.dragSession.end();
    return;
  }
  // A release with no session: nothing owns it, but the recorded state (a
  // synthetic pointerup, a caller that assembled the state itself) still has
  // to be reset so the box cannot be left mid-drag.
  finishCropDrag(m);
};

const onPointerCancel = (m: ExportHost, event: PointerEvent) => {
  // Fires when the browser takes the pointer away (touch pinch, an OS
  // drag, a browser gesture) and never delivers a matching pointerup.
  // Without this the gesture would leave `dragging` set and the listeners
  // registered, so the next drag inherited the stale lastX/lastY anchor
  // and its first move jumped.
  m.onPointerUp(event);
};

const onKeyDown = (m: ExportHost, event: KeyboardEvent) => {
  if (event.key === KEY.ESCAPE) {
    if (m.cropState?.isLocked) m.unlockCropBox();
    else m.removeCropBox();
  } else if (event.key === "Enter") {
    if (m.isEditing()) m.lockCropBox();
    else if (m.cropState?.isLocked) m.startExport();
  } else if (event.key === "r" || event.key === "R") {
    // R: reset the crop box to the default centered size. Stop any
    // running nudge loop first so the box stays put after reset instead
    // of being shoved off by an ongoing rafLoop.
    m.nudgeStop();
    if (m.isEditing()) m.resetCropBox();
  } else if (CONST.NUDGE_KEYS.includes(event.key)) {
    // Arrow keys: start continuous smooth nudging while the key is held.
    // On initial press the loop nudges one step synchronously (so the box
    // moves the moment the key is pressed), then keeps nudging at ~60Hz
    // so holding the key feels continuous. Stop on keyup.
    if (m.isEditing() && event.key !== m.nudgeActiveKey) {
      m.nudgeStart(event.key);
    }
  }
};

/** Key release: restore the box transition suppressed during arrow-key nudging. */
const onKeyUp = (m: ExportHost, event: KeyboardEvent) => {
  if (CONST.NUDGE_KEYS.includes(event.key)) {
    // Stop the smooth-nudge loop — keyup is the release signal. The rafLoop
    // keeps ticking at ~60Hz until stopped, so without this the box would
    // drift forever after a single press. nudgeStop() clears the
    // suppressed-transition class, so there's nothing left to do here.
    m.nudgeStop();
  }
};

/** Function table bound to one host by composition.ts. */
const CROP_METHODS = {
  applyRect,
  checkPixelLimit,
  defaultRect,
  isEditing,
  nudgeCropBox,
  nudgeCropBoxDelta,
  nudgeStart,
  nudgeStop,
  onKeyDown,
  onKeyUp,
  onPointerCancel,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  resetCropBox,
};

export { CROP_METHODS };
