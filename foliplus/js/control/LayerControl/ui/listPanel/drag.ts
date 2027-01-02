// control/LayerControl/ui/listPanel/drag — HTML5 drag reorder and role fold
// LayerControl UI — HTML5 drag reorder + role fold.
import type { LayerUi } from "../surface.js";
import { displayEntries, refreshFoldRows } from "./list.js";
import {
  clearRailDrag,
  clearRailDropTarget,
  startRailDrag,
  syncRailDragClasses,
} from "./railAdapter.js";
import { frameRows, rowAt, rowNode } from "./rowFrame.js";
import type { RowModel } from "./rowModel.js";
import {
  HIDDEN_BIT,
  type LayerRecord,
  type LayerRole,
  ORDER_KIND,
  isFolderKind,
  isGroupRow,
  rootLayerEntry,
} from "#core/layer/index.js";
import { HINT_DURATION, ensureOverlayRegistry } from "#core/overlay/index.js";
import * as CONST from "#control/LayerControl/const.js";
import {
  UI_PREFERENCE_WRITE_KIND,
  writeUiPreference,
} from "#control/LayerControl/domain/uiPreferenceWrite.js";
import { readFolderFold, readRoleFold } from "#control/LayerControl/fold/index.js";

/** Fold or unfold one role. Shared by the pointer (row click) and the
 *  keyboard (Enter / Space over the chevron) so both paths stay in sync. */
const toggleFold = (ui: LayerUi, role: string): void => {
  // Flip the EFFECTIVE state and write it as an explicit user opinion (both
  // directions — a manual expand of an author-folded role records false).
  const current = readRoleFold(ui.listPanel, role);
  writeUiPreference(ui.c.controlState, {
    kind: UI_PREFERENCE_WRITE_KIND.FOLD,
    listPanel: ui.listPanel,
    role,
  });
  // Fold is a fact on the leaf mask, not a leaf class: only the panel row
  // projects it. The fact write never bumps panelVersion or repaints leaves.
  ui.c.setScopeHiddenFact?.(HIDDEN_BIT.Fold, role, !current);
  // Fold repaint only: skip the author-seed / order-replay funnels so a fold
  // cannot invalidate the role-aggregate cache it is about to read.
  refreshFoldRows(ui);
};

/** Fold or unfold one folder. The single entry for the pointer (row click /
 *  chevron) and the keyboard (Enter / Space), exactly as toggleFold is for a
 *  role — no second fold implementation. */
const toggleFolderFold = (ui: LayerUi, role: string, name: string): void => {
  // Record the flip as an explicit opinion in BOTH directions: an expand over
  // an author default fold has to be distinguishable from "never touched".
  writeUiPreference(ui.c.controlState, {
    kind: UI_PREFERENCE_WRITE_KIND.FOLD,
    listPanel: ui.listPanel,
    folder: { role, name },
  });
  ui.c.setScopeHiddenFact?.(HIDDEN_BIT.Fold, role, !isFolderFolded(ui, role, name));
  refreshFoldRows(ui);
};

/** Whether a folder is currently folded, honoring the priority chain
 *  built-in (expanded) < author default < user override. The author default
 *  (ui.listPanel.authorFoldedFolders) sits below the user override, so a
 *  user's manual fold always wins; Reset clears the user override and the
 *  folder falls back to the author default. */
const isFolderFolded = (ui: LayerUi, role: string, name: string): boolean =>
  readFolderFold(ui.listPanel, role, name);

/** The folder key a folder row owns, or null for any other row. Ownership is
 *  the model's: an entry of kind folder is the only row a folder gesture may
 *  start from or land on. */
const folderKeyOf = (row: RowModel | null | undefined): string | null =>
  row?.entry && "members" in row.entry && isFolderKind(row.entry.kind)
    ? row.entry.key
    : null;

/** The committed row under the pointer, plus its element. DOM does one job
 *  here: finding the element the event landed in (closest). Every identity and
 *  ownership fact comes from the committed model frame, so a gesture never
 *  reads a second (DOM) source of truth. */
const dragRowAt = (
  ui: LayerUi,
  event: DragEvent,
): { row: RowModel; node: HTMLElement } | null => {
  const node = (event.target as HTMLElement | null)?.closest(
    CONST.SEL.LAYER_ITEM,
  ) as HTMLElement | null;
  if (!node) return null;
  const row = rowAt(ui, node);
  return row ? { row, node } : null;
};

/** Whether the event landed in a row element the committed frame does not
 *  know. Such a row names no identity, so it is a stale or foreign node: the
 *  gesture ignores it instead of treating it as background space (which would
 *  silently commit a move to the gap position). */
const onUnknownRow = (event: DragEvent): boolean =>
  Boolean((event.target as HTMLElement | null)?.closest(CONST.SEL.LAYER_ITEM));

/** Translate a model row's layer id into its registry index. The row carries
 *  the identity while reorder takes registry indices — not positions. A late
 *  registration can sit anywhere, so a positional index here would drag a
 *  neighbor's layer. The registry owns the id → position map, so dragover does
 *  not scan anything on every event. Returns -1 for a row with no id (or one
 *  the registry does not know). */
const registryIdx = (ui: LayerUi, id: string | null): number =>
  id ? ui.c.layerRegistry.indexOfId(id) : -1;

/** Current registry index of the dragged drag's entry, or -1 when the session
 *  went stale. The gesture is dragged with the entry itself, not its position:
 *  an HTML5 drag spans events and timers, and any reorder in between would
 *  silently re-point a saved index at a neighbor. Resolving through the
 *  entry also retires the session on identity loss — an unregister or a
 *  same-id replacement makes `indexOf` miss, because the registry now holds
 *  a different object under the same id. The entry comes in already gated by
 *  the caller (`dragEntry` checked non-null); no assertion lives here. */
const dragIdx = (ui: LayerUi, entry: LayerRecord): number => {
  const registry = ui.c.layerRegistry;
  const index = registry.indexOfId(entry.id);
  // The id alone is not the lease: a same-id replacement makes the id
  // resolve while the entry the gesture dragged with is gone, and moving the
  // successor would move a layer the user never grabbed.
  return index !== -1 && registry.at(index) === entry ? index : -1;
};

const handleDragStart = (ui: LayerUi, event: DragEvent) => {
  // A press that began on a floating row panel is not a reorder gesture: the
  // panel is a detail surface, not a drag handle, and it is a *descendant* of
  // the draggable row — so the browser reports the row as the drag source and
  // the panel's own `dragstart` listener can never fire. The registry's press
  // dispatcher carries the verdict, not the drag event.
  if (ensureOverlayRegistry(ui.c.map).lastPressInside()) {
    event.preventDefault();
    return;
  }
  const hit = dragRowAt(ui, event);
  if (!hit) return;
  const { row, node: item } = hit;

  // A folder row drags its whole branch. The branch identity is role + key, not
  // a registry entry: the folder row owns no layer, and the entry order lives
  // in the layout, so the gesture carries the key the layout knows.
  const folderKey = folderKeyOf(row);
  if (folderKey) {
    ui.listPanel.dragFolder = { role: row.role, key: folderKey };
    startRailDrag(ui, item);
    // No rebuild here. The row is the drag source, and replacing it mid-gesture
    // cancels the native drag — the browser drops a source that left the DOM,
    // which is why a folder could not be dragged at all. The branch still
    // travels as one unit: the drop commits the layout's entry order, not the
    // members' positions, so the members do not need to be folded away.
    item.classList.add(CONST.CLASSES.DRAGGING);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    return;
  }

  if (!row.layer) return;
  const entry = ui.c.layerRegistry.get(row.layer.id);
  if (!entry) return;
  ui.listPanel.dragEntry = entry;
  startRailDrag(ui, item);
  item.classList.add(CONST.CLASSES.DRAGGING);
  if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
};

/** One transient hint per gesture, throttled so a drag that keeps crossing
 *  the same refusal does not stack toasts. */
const showDragHint = (ui: LayerUi, key: string) => {
  const now = Date.now();
  if (now - ui.listPanel.lastDragHintAt < CONST.DRAG.HINT_COOLDOWN_MS) return;
  ui.listPanel.lastDragHintAt = now;
  ui.c.map.foliplus!.hint.set(ui.config.name, "", ui.translate(key), {
    duration: HINT_DURATION.SHORT,
  });
};

const showReorderBlockedHint = (ui: LayerUi) => {
  showDragHint(ui, "same_role_only");
};

/** Whether the pointer sits in the bottom half of a row, i.e. the drop lands
 *  after it. The entry order is a list, so the half decides before/after. */
const dropsAfter = (event: DragEvent, row: HTMLElement): boolean => {
  const rect = row.getBoundingClientRect();
  return event.clientY > rect.top + rect.height / 2;
};

/** The folder row a folder drag may land on: a folder row of the same role,
 *  other than the one being dragged. Returns null for anything else, so a
 *  folder cannot be dropped onto a layer row or into the other role. */
const folderDropTarget = (ui: LayerUi, event: DragEvent): HTMLElement | null => {
  const dragged = ui.listPanel.dragFolder;
  if (!dragged) return null;
  const hit = dragRowAt(ui, event);
  if (!hit) return null;
  const key = folderKeyOf(hit.row);
  if (!key || key === dragged.key) return null;
  if (hit.row.role !== dragged.role) return null;
  return hit.node;
};

/** A group row never joins a folder: its children are its own
 *  sub-layers, and a folder groups registry rows. Dropping one on a folder row
 *  is refused rather than silently accepted. */
const isGroupDrag = (ui: LayerUi, layerId: string): boolean =>
  isGroupRow(ui.c.layerRegistry.get(layerId), ui.c.findLayer(layerId));

/** The entry that follows `entry` in the role's entry order, or
 *  null when it is the last entry. Used to place a layer AFTER a folder branch:
 *  inserting before the next entry is the same position. */
const entryAfter = (ui: LayerUi, role: string, entry: string): string | null => {
  const entries = displayEntries(ui, role);
  const index = entries.findIndex(candidate =>
    "members" in candidate && isFolderKind(candidate.kind)
      ? candidate.key === entry
      : ORDER_KIND.LAYER in candidate && rootLayerEntry(candidate.layer.id) === entry,
  );
  if (index < 0 || index + 1 >= entries.length) return null;
  const next = entries[index + 1];
  // `in` narrows; the descriptor face decides which branch kind owns a key.
  if ("members" in next && isFolderKind(next.kind)) return next.key;
  return ORDER_KIND.LAYER in next ? rootLayerEntry(next.layer.id) : null;
};

/** Which third of a folder row the pointer is over. The middle takes the layer
 *  INTO the folder; the edges place it as a root entry before/after the branch,
 *  which is how a layer gets between two folders — the rows are adjacent, so
 *  there is no gap to drop into. */
/** The drop-zone vocabulary — the only place the three zone words live.
 *  `DropZone` derives from it, so a comparison against a table member is
 *  type-checked; the emitted strings are unchanged (an outside consumer that
 *  compares the raw word still matches). */
const DROP_ZONE = {
  BEFORE: "before",
  INTO: "into",
  AFTER: "after",
} as const;
type DropZone = (typeof DROP_ZONE)[keyof typeof DROP_ZONE];

const folderDropZone = (row: HTMLElement, clientY: number): DropZone => {
  const rect = row.getBoundingClientRect();
  if (rect.height === 0) return DROP_ZONE.INTO;
  const ratio = (clientY - rect.top) / rect.height;
  if (ratio < 0.25) return DROP_ZONE.BEFORE;
  if (ratio > 0.75) return DROP_ZONE.AFTER;
  return DROP_ZONE.INTO;
};

/** Why a layer gesture may not land on the row under the pointer, or null
 *  when it may. The ONE verdict for a layer drop: dragover paints it and drop
 *  obeys it, so a refusal can never be drawn and then committed. */
type DropRefusal = "same_role_only" | "no_nest";

const layerDropRefusal = (
  ui: LayerUi,
  draggedEntry: LayerRecord,
  targetRow: RowModel,
  zone: ReturnType<typeof folderDropZone>,
): DropRefusal | null => {
  // A folder row is one entry of one role: another role's folder is not a
  // target at all, and a group never joins a folder (its children are its own
  // sub-layers).
  if (folderKeyOf(targetRow)) {
    if (targetRow.role !== draggedEntry.role) return "same_role_only";
    if (zone === DROP_ZONE.INTO && isGroupDrag(ui, draggedEntry.id)) return "no_nest";
    return null;
  }
  // A non-folder row reaching the verdict is a registered layer: both callers
  // resolve its registry index first, and a row without a layer id has none.
  const targetId = targetRow.layer!.id;
  // A group never nests inside a folder (a member row is the same rule reached
  // from the inside) nor inside another group's middle.
  if (isGroupDrag(ui, draggedEntry.id)) {
    if (isGroupDrag(ui, targetId) && zone === DROP_ZONE.INTO) return "no_nest";
    if (ui.c.folderNameOf(targetId)) return "no_nest";
  }
  const dragged = dragIdx(ui, draggedEntry);
  const targetIdx = registryIdx(ui, targetId);
  // The gate is total: a stale index is refused, never accepted.
  if (!ui.c.canReorderBetween(dragged, targetIdx)) return "same_role_only";
  return null;
};

/** The entry the pointer sits BEFORE, for a drop that lands in the
 *  gap between rows (no row under the cursor). Null means "after every entry".
 *  Only entry rows count: a member row resolves to the folder branch above it,
 *  so a drop in the middle of a folder's members lands before that folder. */
const blockEntryBefore = (ui: LayerUi, clientY: number): string | null => {
  // The model sequence is the row order; the element only supplies geometry.
  for (const row of frameRows(ui)) {
    if (row.entryKey === null) continue;
    const node = rowNode(ui, row.key);
    /* istanbul ignore next -- a committed frame row that is not mounted owns no drop position. */
    if (!node) continue;
    const rect = node.getBoundingClientRect();
    if (rect.height === 0) continue;
    if (rect.top + rect.height / 2 > clientY) return row.entryKey;
  }
  return null;
};

const handleDragOverInner = (ui: LayerUi, event: DragEvent) => {
  // A folder drag only ever reorders entries: it never enters the layer-index (entry sequence)
  // path below, which would resolve a folder row to no registry entry.
  const draggedFolder = ui.listPanel.dragFolder;
  if (draggedFolder) {
    const row = folderDropTarget(ui, event);
    const prev = ui.listPanel.lastDragOverItem;
    if (prev && prev !== row) {
      prev.classList.remove(
        CONST.CLASSES.DRAG_OVER_TOP,
        CONST.CLASSES.DRAG_OVER_BOTTOM,
        CONST.CLASSES.DRAG_OVER_BLOCKED,
      );
    }
    if (!row) {
      ui.listPanel.lastDragOverItem = null;
      if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
      // A folder over a group row is a refusal worth naming: the two are
      // different kinds of entry, and silence reads as a broken drag.
      const over = dragRowAt(ui, event);
      const overLayerId = over?.row.layer?.id;
      if (over && overLayerId && isGroupDrag(ui, overLayerId)) {
        showDragHint(ui, "no_nest");
      } else if (folderKeyOf(over?.row) !== null) {
        // A folder entry of the OTHER role: entries belong to one section.
        showDragHint(ui, "same_role_only");
      } else if (over && overLayerId) {
        // A layer row: a root layer is an entry of its own, and a member row
        // belongs to the folder branch above it — either way the folder can be
        // placed beside that branch, but only inside the same role.
        const entry = over.row.entryKey;
        if (entry === draggedFolder.key) return; // its own branch: no-op
        if (over.row.role !== draggedFolder.role || !entry) {
          showDragHint(ui, "same_role_only");
        } else {
          event.preventDefault();
          if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
          // A legal beside-placement clears any refusal painted earlier in the
          // gesture: the marker classes and BLOCKED are mutually exclusive.
          over.node.classList.remove(
            CONST.CLASSES.DRAG_OVER_TOP,
            CONST.CLASSES.DRAG_OVER_BOTTOM,
            CONST.CLASSES.DRAG_OVER_BLOCKED,
          );
          over.node.classList.add(
            dropsAfter(event, over.node)
              ? CONST.CLASSES.DRAG_OVER_BOTTOM
              : CONST.CLASSES.DRAG_OVER_TOP,
          );
          ui.listPanel.lastDragOverItem = over.node;
        }
      }
      return;
    }
    // A folder never nests inside another folder. The middle of the row is the
    // "into" gesture; the edges still reorder the branch, so the refusal is
    // named rather than silently ignored.
    if (folderDropZone(row, event.clientY) === DROP_ZONE.INTO) {
      if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
      row.classList.remove(CONST.CLASSES.DRAG_OVER_TOP, CONST.CLASSES.DRAG_OVER_BOTTOM);
      // Draw the refusal: without it the middle half of the row is a strip
      // that neither lights up nor accepts, and the user cannot tell whether
      // the pointer is over a droppable zone.
      row.classList.add(CONST.CLASSES.DRAG_OVER_BLOCKED);
      ui.listPanel.lastDragOverItem = row;
      showDragHint(ui, "no_nest");
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    // The edge zone is a legal beside-placement: clear the INTO refusal chrome
    // (and any previous marker) before painting the beside marker, so the rail
    // adapter reads an accepted zone rather than a refusal.
    row.classList.remove(
      CONST.CLASSES.DRAG_OVER_TOP,
      CONST.CLASSES.DRAG_OVER_BOTTOM,
      CONST.CLASSES.DRAG_OVER_BLOCKED,
    );
    row.classList.add(
      dropsAfter(event, row)
        ? CONST.CLASSES.DRAG_OVER_BOTTOM
        : CONST.CLASSES.DRAG_OVER_TOP,
    );
    ui.listPanel.lastDragOverItem = row;
    return;
  }

  const dragged = ui.listPanel.dragEntry ? dragIdx(ui, ui.listPanel.dragEntry) : -1;
  if (dragged < 0) {
    // The dragged entry retired mid-gesture (an unregister or a same-id
    // replacement): the session is over now. The source row may already be
    // gone, so a later native dragend cannot be counted on to reach this
    // group — the hover chrome comes down here.
    clearDragState(ui);
    return;
  }
  event.preventDefault();
  const hit = dragRowAt(ui, event);
  const item = hit?.node ?? null;
  const targetRow = hit?.row ?? null;
  const prev = ui.listPanel.lastDragOverItem;
  if (prev && prev !== item) {
    prev.classList.remove(
      CONST.CLASSES.DRAG_OVER_TOP,
      CONST.CLASSES.DRAG_OVER_BOTTOM,
      CONST.CLASSES.DRAG_OVER_INTO,
      CONST.CLASSES.DRAG_OVER_BLOCKED,
    );
  }
  // A folder row is a drop target: the layer joins that folder. A group
  // row is not — its children are its own sub-layers, so it never joins a
  // folder.
  const folderKey = folderKeyOf(targetRow);
  if (item && targetRow && folderKey) {
    const zone = folderDropZone(item, event.clientY);
    // The shared verdict owns acceptance (cross-role, group-into-folder): the
    // hover and the drop read the same answer.
    const refusal = layerDropRefusal(ui, ui.listPanel.dragEntry!, targetRow, zone);
    if (refusal) {
      if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
      item.classList.remove(
        CONST.CLASSES.DRAG_OVER_TOP,
        CONST.CLASSES.DRAG_OVER_BOTTOM,
        CONST.CLASSES.DRAG_OVER_INTO,
        CONST.CLASSES.DRAG_OVER_BLOCKED,
      );
      ui.listPanel.lastDragOverItem = null;
      showDragHint(ui, refusal);
      return;
    }
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    item.classList.remove(
      CONST.CLASSES.DRAG_OVER_TOP,
      CONST.CLASSES.DRAG_OVER_BOTTOM,
      CONST.CLASSES.DRAG_OVER_INTO,
      CONST.CLASSES.DRAG_OVER_BLOCKED,
    );
    item.classList.add(
      zone === DROP_ZONE.BEFORE
        ? CONST.CLASSES.DRAG_OVER_TOP
        : zone === DROP_ZONE.AFTER
          ? CONST.CLASSES.DRAG_OVER_BOTTOM
          : CONST.CLASSES.DRAG_OVER_INTO,
    );
    ui.listPanel.lastDragOverItem = item;
    return;
  }
  if (!hit && onUnknownRow(event)) return;
  if (!item || !targetRow) {
    // The gap between rows: the layer lands at that branch position.
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    ui.listPanel.lastDragOverItem = null;
    return;
  }

  const targetId = targetRow.layer?.id ?? null;
  const targetIdx = registryIdx(ui, targetId ?? null);
  if (targetIdx < 0) return;
  item.classList.remove(
    CONST.CLASSES.DRAG_OVER_TOP,
    CONST.CLASSES.DRAG_OVER_BOTTOM,
    CONST.CLASSES.DRAG_OVER_INTO,
    CONST.CLASSES.DRAG_OVER_BLOCKED,
  );
  ui.listPanel.lastDragOverItem = item;

  // The same verdict the drop obeys: group nesting rules and the reorder gate.
  const refusal = layerDropRefusal(
    ui,
    ui.listPanel.dragEntry!,
    targetRow,
    folderDropZone(item, event.clientY),
  );
  if (refusal) {
    if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
    ui.listPanel.lastDragOverItem = null;
    showDragHint(ui, refusal);
    return;
  }
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";

  if (targetIdx < dragged) item.classList.add(CONST.CLASSES.DRAG_OVER_TOP);
  else if (targetIdx > dragged) item.classList.add(CONST.CLASSES.DRAG_OVER_BOTTOM);
};

const handleDragOver = (ui: LayerUi, event: DragEvent): void => {
  try {
    handleDragOverInner(ui, event);
  } finally {
    syncRailDragClasses(ui);
  }
};

const handleDragLeave = (event: DragEvent, ui?: LayerUi) => {
  const item = (event.target as HTMLElement).closest(
    CONST.SEL.LAYER_ITEM,
  ) as HTMLElement | null;
  if (item) {
    item.classList.remove(
      CONST.CLASSES.DRAG_OVER_TOP,
      CONST.CLASSES.DRAG_OVER_BOTTOM,
      CONST.CLASSES.DRAG_OVER_INTO,
      CONST.CLASSES.DRAG_OVER_BLOCKED,
    );
    if (ui) clearRailDropTarget(ui);
  }
};

const handleDrop = (ui: LayerUi, event: DragEvent) => {
  event.preventDefault();

  // Folder branch reorder: the whole branch travels, so the commit is the
  // layout's branch order, not a registry move.
  const draggedFolder = ui.listPanel.dragFolder;
  if (draggedFolder) {
    const folderNode = folderDropTarget(ui, event);
    const folderRow = folderNode ? rowAt(ui, folderNode) : null;
    const targetKey = folderRow?.entryKey ?? "";
    // No folder row under the pointer: a root layer row is an entry of its own,
    // so the folder can be placed beside it. Anything else (another role, a
    // group) was refused during dragover and commits nothing.
    const over = folderNode ? null : dragRowAt(ui, event);
    const overId = over?.row.layer?.id ?? null;
    const overRole = over?.row.role;
    try {
      if (folderNode && targetKey) {
        ui.c.reorderFolder(
          draggedFolder.role as LayerRole,
          draggedFolder.key,
          targetKey,
          dropsAfter(event, folderNode),
        );
      } else if (
        over &&
        overId &&
        overRole === draggedFolder.role &&
        !isGroupDrag(ui, overId)
      ) {
        // A member row belongs to the folder branch above it; a root layer row
        // is an entry of its own. The model row's entryKey resolves both.
        const entry = over.row.entryKey;
        if (entry && entry !== draggedFolder.key) {
          ui.c.reorderFolder(
            draggedFolder.role as LayerRole,
            draggedFolder.key,
            entry,
            dropsAfter(event, over.node),
          );
        }
      }
    } finally {
      clearDragState(ui);
    }
    return;
  }

  const hit = dragRowAt(ui, event);
  const target = hit?.node ?? null;
  const targetRow = hit?.row ?? null;
  const draggedEntry = ui.listPanel.dragEntry;
  if (!draggedEntry) return;
  if (!targetRow && onUnknownRow(event)) {
    // A row the frame does not know names no drop position; the gesture still
    // ends here, because a programmatic drop never sends a native dragend.
    clearDragState(ui);
    return;
  }

  // A folder row takes the layer into that folder — unless the layer is a
  // group, whose children are its own sub-layers.
  const folderKey = folderKeyOf(targetRow);
  if (target && targetRow && folderKey) {
    try {
      const zone = folderDropZone(target, event.clientY);
      // The verdict comes before the write: a refused hover commits nothing.
      const refusal = layerDropRefusal(ui, draggedEntry, targetRow, zone);
      if (refusal) {
        showDragHint(ui, refusal);
        return;
      }
      if (zone === DROP_ZONE.INTO) {
        ui.c.moveLayerToFolder(draggedEntry.id, folderKey);
      } else if (zone === DROP_ZONE.BEFORE) {
        ui.c.moveLayerToRootAt(draggedEntry.id, folderKey);
      } else {
        ui.c.moveLayerToRootAt(
          draggedEntry.id,
          entryAfter(ui, targetRow.role, folderKey),
        );
      }
    } finally {
      clearDragState(ui);
    }
    return;
  }

  // No row under the pointer: the layer lands at that branch position, which is
  // how it gets between two folder branches.
  if (!target || !targetRow) {
    const before = blockEntryBefore(ui, event.clientY);
    try {
      ui.c.moveLayerToRootAt(draggedEntry.id, before);
    } finally {
      clearDragState(ui);
    }
    return;
  }

  // The session is validated at every use, not just at the end: the entry
  // the gesture dragged with must still be the one the registry holds. An
  // unregister, or a replacement under the same id, retires the whole
  // session here — entry, hover chrome and all — instead of moving
  // whatever now sits at the old position.
  const dragged = dragIdx(ui, draggedEntry);
  if (dragged < 0) {
    clearDragState(ui);
    return;
  }

  const targetId = targetRow.layer?.id ?? null;
  const targetIdx = targetId ? registryIdx(ui, targetId) : -1;
  if (targetIdx < 0) {
    clearDragState(ui);
    return;
  }
  // The verdict BEFORE any write: a refused drop must not adopt (or leave) a
  // folder on its way to the refusal. Same helper the hover painted.
  const refusal = layerDropRefusal(
    ui,
    draggedEntry,
    targetRow,
    folderDropZone(target, event.clientY),
  );
  if (refusal) {
    showDragHint(ui, refusal);
    clearDragState(ui);
    return;
  }
  if (dragged === targetIdx) {
    // A drop on the dragged row finishes the gesture: a programmatic drop never
    // sends the native dragend the browser would, so the session comes down
    // here instead of staying dragged with no commit behind it.
    clearDragState(ui);
    return;
  }
  // Dropping on a row adopts that row's folder: onto a root row the layer
  // leaves its folder, onto a member row it joins that member's folder. The
  // tree guide follows from the assignment, so this is the whole move. Keys,
  // not display names: a renamed folder's name no longer normalizes to its key,
  // so a name-keyed move would materialise a second folder under the new name.
  const targetFolder = ui.c.folderKeyOf(targetId!) ?? "";
  const sourceFolder = ui.c.folderKeyOf(draggedEntry.id) ?? "";
  if (targetFolder !== sourceFolder && !isGroupDrag(ui, draggedEntry.id)) {
    ui.c.moveLayerToFolder(draggedEntry.id, targetFolder);
  }

  // Everything else is the controller's commit funnel — registry move, z
  // repricing, saved order, the panel-order signal that relocates the rows,
  // and the layer CHANGE — the same sequence a keyboard or API move runs, so
  // a drag is no longer invisible to event consumers. A terminal consumer
  // can throw out of it after the commit landed; the gesture state comes
  // down regardless, or the panel would keep claiming a drag in flight.
  try {
    ui.c.reorderLayer(draggedEntry.id, targetId!);
  } finally {
    clearDragState(ui);
  }
};

/** Idempotent gesture teardown: the dragged session, the hover marker and the
 *  drag chrome all go — whether the drop committed, was refused, threw, or
 *  the control unmounted mid-gesture. The drop's commit boundary, the
 *  native dragend and the unbind boundary share it; it clears the pure
 *  session state even when the panel itself is already gone. */
const clearDragState = (ui: LayerUi): void => {
  ui.listPanel.dragEntry = null;
  ui.listPanel.dragFolder = null;
  ui.listPanel.lastDragOverItem = null;
  for (const row of frameRows(ui)) {
    rowNode(ui, row.key)?.classList.remove(
      CONST.CLASSES.DRAGGING,
      CONST.CLASSES.DRAG_OVER_TOP,
      CONST.CLASSES.DRAG_OVER_BOTTOM,
      CONST.CLASSES.DRAG_OVER_INTO,
      CONST.CLASSES.DRAG_OVER_BLOCKED,
    );
  }
  clearRailDrag(ui);
};

const handleDragEnd = (ui: LayerUi) => {
  clearDragState(ui);
};

export {
  toggleFold,
  toggleFolderFold,
  handleDragStart,
  showReorderBlockedHint,
  handleDragOver,
  handleDragLeave,
  handleDrop,
  handleDragEnd,
  clearDragState,
};
