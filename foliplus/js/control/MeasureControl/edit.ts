// control/MeasureControl/edit — measurement editing interactions
// MeasureControl edit utilities — shared ✕ overlay + node drag for finalized
// measurements (distance / polygon / circle / marker). Extracted from util.ts
// for readability; kept as pure helpers, not a manager class, because edit-mode
// lifecycle (isEditMode toggle, ModeManager lock, Escape priority) lives in
// MeasureManager and can't be cleanly delegated to a separate controller.
import { type DragSession, beginDragSession } from "#platform/dragSession.js";

/** Input the overlay expects from its host — a subset of MeasureManager. */
interface EditOverlayHost {
  isEditMode: boolean;
  map: L.Map;
  registerEditOverlayCloser?: (close: () => void, id?: string) => () => void;
  closeOtherEditOverlays?: (exceptId: string) => void;
}

/** Per-node drag options wired by bindNodeDrag. */
interface NodeDragHandlers {
  onDrag?: (latlng: L.LatLng) => void;
  onEnd?: (latlng: L.LatLng) => void;
}

/** Per-node drag handle returned by bindNodeDrag. */
interface NodeDragHandle {
  setEnabled: (isEnabled: boolean) => void;
  dispose: () => void;
}

/** Public surface of the shared ✕ overlay returned by buildEditOverlay. */
interface EditOverlay {
  open: (ev: L.LeafletMouseEvent) => void;
  close: () => void;
  dispose: () => void;
}

/** Minimum container-point movement (px) to count as a drag rather than a tap. */
const DRAG_THRESHOLD = 4;

/**
 * Build the shared edit overlay for a finalized measurement (distance,
 * polygon, circle, or pin). The caller wires `result.open(ev)` onto each of
 * the measure's clickable layers; clicking empty map space closes the overlay
 * (the manager's global click handler stops propagation for item clicks, so
 * only empty-space clicks reach here).
 */
const buildEditOverlay = (
  host: EditOverlayHost,
  opts: { onOpen: () => void; onEmpty?: () => void; id?: string },
): EditOverlay => {
  let isOpen = false;
  const { onOpen, onEmpty, id } = opts;

  const close = () => {
    if (!isOpen) return;
    isOpen = false;
    onEmpty?.();
  };

  const onMapClick = () => {
    if (isDragSyntheticClick()) return;
    close();
  };

  host.map.on("click", onMapClick);
  const unregister = host.registerEditOverlayCloser?.(close, id);

  const open = (ev: L.LeafletMouseEvent) => {
    if (!host.isEditMode) return;
    if (isOpen) return;
    if (isDragSyntheticClick()) {
      // Neutralize a drag-synthetic click entirely: the map-level onMapClick
      // already guards against it, but stopping propagation here too keeps the
      // event from reaching any other map listener that might act on it, so the
      // synthetic click is fully inert regardless of future changes to
      // onMapClick's guard.
      L.DomEvent.stopPropagation(ev);
      return;
    }
    // Only one measurement shows ✕ at a time: close any other open overlay.
    host.closeOtherEditOverlays?.(id ?? "");
    // Stop Leaflet's layer → map propagation (sets originalEvent._stopped) so
    // the map-level click handlers — including this overlay's own onMapClick
    // which closes it — don't immediately undo the open.
    L.DomEvent.stopPropagation(ev);
    isOpen = true;
    onOpen();
  };

  return {
    open,
    close,
    dispose: () => {
      host.map.off("click", onMapClick);
      unregister?.();
    },
  };
};

/**
 * Bind manual drag to a finalized node marker (L.CircleMarker or L.Marker).
 * Nodes have no built-in dragging, so we drive it from mousedown/move/up,
 * disabling the map's own dragging while we hold, and moving a paired ✕
 * icon along. Works for both SVG circleMarkers and div-based pin markers.
 *
 * Returns { setEnabled, dispose }: the caller enables the binding on edit-mode
 * enter (via the manager's edit drag toggles) and cleans it up on delete.
 */
const bindNodeDrag = (
  node: L.Layer,
  delMarker: L.Layer | null,
  map: L.Map,
  handlers: NodeDragHandlers,
): NodeDragHandle => {
  let isEnabled = false;
  let isMoved = false;
  let startPt: { x: number; y: number } | null = null;
  /** The live gesture, or null. One at a time: a second press mid-drag would
   *  overwrite the session and strand the first one's restore. */
  let session: DragSession | null = null;
  /** The release's own position, when the release is what ends the gesture.
   *  An interrupt names no position, so the node's current one is used. */
  let endAt: L.LatLng | null = null;
  /** Whether the map could be panned before this drag took panning away, so
   *  an ending restores what was there instead of forcing panning on. */
  let restoreMapDrag = false;

  // Query the element fresh each time: resortLayers() removes/re-adds nodes,
  // which re-creates their SVG path, so a captured element reference would go
  // stale and the `move` cursor would silently stop applying.
  const setCursor = (cursor: string) => {
    const el = ((node as L.Marker).getElement?.() as HTMLElement | null) ?? null;
    if (el) el.style.cursor = cursor;
  };

  /** Set once the binding is torn down: a drag that is still live then may
   *  restore the map but must not report an end for a node that is gone. */
  let isDisposed = false;

  /** The node's current position, for an ending that names none. */
  const nodeLatLng = (): L.LatLng | null =>
    typeof (node as L.Marker).getLatLng === "function"
      ? (node as L.Marker).getLatLng()
      : null;

  /** The one restore path. Every ending — a release here, a release over
   *  another window, a blur, a hidden tab — lands here exactly once, so the
   *  map's own dragging can never be left disabled. */
  const finishDrag = () => {
    session = null;
    startPt = null;
    setCursor(isEnabled && !isDisposed ? "move" : "");
    // Only give back what the press took: a map whose panning was already off
    // (another mode, the host's own choice) must stay off.
    if (restoreMapDrag) map.dragging.enable();
    const at = endAt ?? nodeLatLng();
    endAt = null;
    const didMove = isMoved;
    isMoved = false;
    if (didMove && !isDisposed && at) handlers.onEnd?.(at);
  };

  const onDown = (ev: L.LeafletMouseEvent) => {
    if (!isEnabled) return;
    // One gesture at a time: a second press would overwrite the session and
    // strand the first one's restore (the map's dragging would stay off).
    if (session) return;
    const raw = (ev.originalEvent as MouseEvent | undefined) ?? undefined;
    if (!raw) return;
    startPt = map.mouseEventToContainerPoint(raw);
    isMoved = false;
    endAt = null;
    setCursor("move");
    // `enabled` is absent on partial mocks; assume panning was available.
    restoreMapDrag = map.dragging.enabled?.() ?? true;
    map.dragging.disable();
    session = beginDragSession(finishDrag);
  };

  const onMove = (ev: L.LeafletMouseEvent) => {
    if (!session || !startPt) return;
    const raw = (ev.originalEvent as MouseEvent | undefined) ?? undefined;
    if (!raw) return;
    // The move carries the truth about the button: `buttons === 0` means the
    // release already happened, somewhere this page could not hear it. The
    // session ends the gesture and this move is not applied.
    if (!session.track(raw)) return;
    const pt = map.mouseEventToContainerPoint(raw);
    if (
      !isMoved &&
      Math.abs(pt.x - startPt.x) + Math.abs(pt.y - startPt.y) < DRAG_THRESHOLD
    ) {
      return;
    }
    isMoved = true;
    // Notify handlers BEFORE repositioning the node so handlers that locate
    // the node by its current latlng (distance/polygon `findPtIdx`) can still
    // find the original point before it moves.
    handlers.onDrag?.(ev.latlng);
    (node as L.Marker).setLatLng(ev.latlng);
    if (delMarker) (delMarker as L.Marker).setLatLng(ev.latlng);
  };

  const onUp = (ev: L.LeafletMouseEvent) => {
    if (!session) return;
    endAt = ev.latlng ?? null;
    session.end();
  };

  const onNodeUp = (ev: L.LeafletMouseEvent) => {
    onUp(ev);
  };

  node.on("mousedown", onDown);
  node.on("mouseup", onNodeUp);
  map.on("mousemove", onMove);
  map.on("mouseup", onUp);

  const setEnabled = (v: boolean) => {
    isEnabled = v;
    setCursor(v ? "move" : "");
  };

  const dispose = () => {
    isDisposed = true;
    // A live session would otherwise keep the map's dragging disabled after
    // the node it belonged to is deleted.
    session?.end();
    node.off("mousedown", onDown);
    node.off("mouseup", onNodeUp);
    map.off("mousemove", onMove);
    map.off("mouseup", onUp);
  };

  return { setEnabled, dispose };
};

// Module-scoped flag: the `onEnd` handler calls markDragSyntheticClick() on
// drag end, so the ensuing click (a drag ends with mouseup, which also fires
// a click) is recognized as synthetic and ignored by buildEditOverlay.
// Lives on this module (not window) since both mark and check now import from
// the same edit.ts — no need for a global cross-closure channel.
let dragSyntheticClick = false;

/** Mark a click as drag-synthetic so it doesn't reopen or close an overlay. */
const markDragSyntheticClick = () => {
  dragSyntheticClick = true;
};

/** Consume the one-shot flag; returns true once after mark, then false. */
const isDragSyntheticClick = (): boolean => {
  const v = dragSyntheticClick;
  dragSyntheticClick = false;
  return v;
};

export { bindNodeDrag, buildEditOverlay, isDragSyntheticClick, markDragSyntheticClick };
