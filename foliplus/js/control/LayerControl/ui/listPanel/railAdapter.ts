// control/LayerControl/ui/listPanel/railAdapter — DOM event delegation and attribute writer for the pure rail reducer.
import { inFloatingPanel, isKeyboardVisibleFocus, owningRow } from "../context.js";
import { SURFACE_KIND } from "../overlayPanel/openSurface.js";
import type { LayerUi } from "../surface.js";
import {
  type RailEvent,
  type RailInteractionState,
  type RailRow,
  type RailRowState,
  changedRailRowKeys,
  createRailInteractionState,
  deriveRailRowStates,
  reduceRailInteraction,
} from "./railState.js";
import { setRailSurfaceSync } from "./railSurfaceSync.js";
import {
  RAIL_ATTRIBUTE,
  RAIL_DROP_ZONE,
  RAIL_EVENT,
  ROW_KEY_PREFIX,
  ROW_KIND,
  type RailAttribute,
  type RailDropZone,
  railCanContain,
} from "./railVocabulary.js";
import { roleHasHeader } from "./rolesWithHeader.js";
import {
  type LayerRole,
  ORDER_KIND,
  ROLE_ORDER,
  branchDocKeyOf,
  folderDocKey,
  isFolderKind,
  isGroupRow,
  layerKeyOf,
} from "#core/layer/index.js";
import { throttleRaf } from "#platform/throttle.js";
import * as CONST from "#control/LayerControl/const.js";
import { readFolderFold, readRoleFold } from "#control/LayerControl/fold/index.js";

interface RailAdapterState {
  interaction: RailInteractionState;
  rows: RailRow[];
  rowStates: ReadonlyMap<string, RailRowState>;
  elements: ReadonlyMap<string, HTMLElement>;
  /** Set only by View/render syncs; pointer frames reuse the cached lookup. */
  isElementsDirty: boolean;
  paintScheduler: ReturnType<typeof throttleRaf>;
}

const adapters = new WeakMap<LayerUi, RailAdapterState>();

const layerKey = (id: string): string => layerKeyOf(id);
const roleKey = (role: string): string => ROW_KEY_PREFIX.ROLE + role;
const folderKey = (role: string, key: string): string =>
  folderDocKey(role as LayerRole, key);

const rowKeyOf = (row: Element | null): string | null => {
  if (!row) return null;
  const orderKey = row.getAttribute(CONST.DATA.ORDER_KEY);
  if (orderKey) return orderKey;
  const role = row.getAttribute(CONST.DATA.ROLE);
  if (role && row.classList.contains(CONST.CLASSES.TOGGLE_ALL)) {
    return roleKey(role);
  }
  return null;
};

const rowElements = (ui: LayerUi): ReadonlyMap<string, HTMLElement> => {
  const result = new Map<string, HTMLElement>();
  const container = ui.uiContainer;
  if (!container) return result;
  for (const row of container.querySelectorAll<HTMLElement>(CONST.SEL.ROW)) {
    const key = rowKeyOf(row);
    if (key) result.set(key, row);
  }
  return result;
};

const roleSequence = (ui: LayerUi): string[] => {
  const roles: string[] = [];
  for (const layer of ui.c.layers) {
    if (!roles.includes(layer.role)) roles.push(layer.role);
  }
  for (const role of ROLE_ORDER) {
    if (!roles.includes(role)) roles.push(role);
  }
  return roles;
};

const rowKindOfLayer = (ui: LayerUi, id: string) =>
  isGroupRow(ui.c.layerRegistry.get(id), ui.c.findLayer(id))
    ? ROW_KIND.GROUP
    : ROW_KIND.LAYER;

/** Project the same View sequence the renderer walks. No DOM ancestry or
 *  registry-position fallback participates in row semantics. */
const projectRailRows = (ui: LayerUi): RailRow[] => {
  const rows: RailRow[] = [];
  const view = ui.c.orderView();
  for (const role of roleSequence(ui)) {
    if (
      !roleHasHeader(
        { layers: ui.c.layers, folderView: ui.c.folderView },
        role as LayerRole,
      )
    ) {
      continue;
    }
    rows.push({
      key: roleKey(role),
      kind: ROW_KIND.ROLE,
      parentKey: null,
      foldAncestorKeys: [],
      depth: 1,
      isLastSibling: true,
      isHidden: false,
      isDraggable: false,
      canFold: true,
      canContain: railCanContain(ROW_KIND.ROLE),
    });
    const entries = view.entries[role as LayerRole] ?? [];
    entries.forEach((entry, entryIndex) => {
      const isLast = entryIndex === entries.length - 1;
      // The entry shape narrows; a leaf kind is exactly the layer face
      // (isLeafKind is the descriptor's answer, not a second kind list).
      if (ORDER_KIND.LAYER in entry) {
        const rowKind = rowKindOfLayer(ui, entry.layer.id);
        rows.push({
          key: layerKey(entry.layer.id),
          kind: rowKind,
          parentKey: null,
          foldAncestorKeys: [roleKey(role)],
          depth: 1,
          isLastSibling: isLast,
          isHidden: false,
          isDraggable: true,
          canFold: false,
          canContain: railCanContain(rowKind),
        });
        return;
      }
      const branchKey = branchDocKeyOf(entry.kind, role, entry.key);
      rows.push({
        key: branchKey,
        kind: entry.kind,
        parentKey: null,
        foldAncestorKeys: [roleKey(role)],
        depth: entry.depth,
        isLastSibling: isLast,
        isHidden: false,
        isDraggable: true,
        canFold: isFolderKind(entry.kind),
        // The document descriptor is the capability; the rail policy narrows it
        // in one place (group membership is physical).
        canContain: railCanContain(entry.kind),
      });
      // Hoist the narrowed branch facts: a parameter's narrowing is reset in a
      // nested function, but these consts carry it in.
      const memberCount = entry.members.length;
      const branchDepth = entry.depth;
      entry.members.forEach((member, memberIndex) => {
        const memberKind = rowKindOfLayer(ui, member.id);
        rows.push({
          key: layerKey(member.id),
          kind: memberKind,
          parentKey: branchKey,
          foldAncestorKeys: [roleKey(role), branchKey],
          depth: branchDepth + 1,
          isLastSibling: memberIndex === memberCount - 1,
          isHidden: false,
          isDraggable: true,
          canFold: false,
          canContain: railCanContain(memberKind),
        });
      });
    });
  }
  return rows;
};

const projectedFoldedKeys = (
  ui: LayerUi,
  rows: readonly RailRow[],
): ReadonlySet<string> => {
  const folded = new Set<string>();
  for (const role of roleSequence(ui)) {
    if (readRoleFold(ui.listPanel, role)) {
      folded.add(roleKey(role));
    }
  }
  const view = ui.c.orderView();
  for (const role of roleSequence(ui)) {
    for (const entry of view.entries[role as LayerRole] ?? []) {
      // `in` narrows; the descriptor face decides which branch kind folds.
      if (!("members" in entry) || !isFolderKind(entry.kind)) continue;
      if (readFolderFold(ui.listPanel, role, entry.key)) {
        folded.add(folderKey(role, entry.key));
      }
    }
  }
  // Keep only keys that still name a foldable row; removed branches must not
  // linger in the UI-local cache and suppress a future row with the same key.
  const foldable = new Set(rows.filter(row => row.canFold).map(row => row.key));
  return new Set([...folded].filter(key => foldable.has(key)));
};

const surfaceOwnerKey = (ui: LayerUi): string | null => {
  const surface = ui.overlayPanel.surface;
  if (!surface) return null;
  if (surface.kind === SURFACE_KIND.STYLE) return layerKey(surface.layerId);
  if (surface.kind === SURFACE_KIND.RENAME) return rowKeyOf(surface.row);
  if (surface.kind === SURFACE_KIND.FILTER) return rowKeyOf(surface.state.item);
  return rowKeyOf(surface.item);
};

const setAttribute = (row: HTMLElement, name: string, value: string | null): void => {
  if (value === null) {
    if (row.hasAttribute(name)) row.removeAttribute(name);
    return;
  }
  if (row.getAttribute(name) !== value) row.setAttribute(name, value);
};

const writeRailRow = (row: HTMLElement, state: RailRowState): void => {
  setAttribute(
    row,
    RAIL_ATTRIBUTE.INTERACTION satisfies RailAttribute,
    state.interaction,
  );
  setAttribute(row, RAIL_ATTRIBUTE.GRIP, state.grip);
  setAttribute(row, RAIL_ATTRIBUTE.TREE, state.tree);
  setAttribute(row, RAIL_ATTRIBUTE.DEPTH, String(state.depth));
  setAttribute(row, RAIL_ATTRIBUTE.LAST, String(state.isLastSibling));
  setAttribute(
    row,
    RAIL_ATTRIBUTE.STEMS,
    state.ancestorStems.length > 0
      ? state.ancestorStems.map(value => (value ? "1" : "0")).join(",")
      : null,
  );
  setAttribute(row, RAIL_ATTRIBUTE.FOLD, state.fold);
  setAttribute(row, RAIL_ATTRIBUTE.HIDDEN_BY, state.hiddenByAncestor);
  setAttribute(row, RAIL_ATTRIBUTE.RAISED, String(state.isRaised));
  setAttribute(row, RAIL_ATTRIBUTE.DRAGGABLE, String(state.capability.isDraggable));
  setAttribute(row, RAIL_ATTRIBUTE.FOLDABLE, String(state.capability.canFold));
  // The reducer owns the five drop states and panel-focus ownership; the
  // adapter only writes them, never re-derives them from interaction state.
  setAttribute(row, RAIL_ATTRIBUTE.DROP, state.drop);
  setAttribute(
    row,
    RAIL_ATTRIBUTE.PANEL_FOCUS,
    state.isPanelFocusOwner ? "true" : null,
  );
  setAttribute(row, RAIL_ATTRIBUTE.PUSH, state.push);
  setAttribute(row, RAIL_ATTRIBUTE.DRAG_FOLDED, state.isDragFolded ? "" : null);
  setAttribute(row, "draggable", state.capability.isDraggable ? "true" : null);
};

const paintRailState = (ui: LayerUi, adapter: RailAdapterState): void => {
  const nextStates = deriveRailRowStates(adapter.rows, adapter.interaction);
  const changed = new Set(changedRailRowKeys(adapter.rowStates, nextStates));
  if (adapter.isElementsDirty) {
    // One row scan per render/rebuild, never per pointer or drag frame. A
    // replacement node is a changed row even when its semantic state is equal.
    const fresh = rowElements(ui);
    for (const [key, element] of fresh) {
      if (adapter.elements.get(key) !== element) changed.add(key);
    }
    adapter.elements = fresh;
    adapter.isElementsDirty = false;
  }
  const elements = adapter.elements;
  adapter.rowStates = nextStates;
  for (const key of changed) {
    const state = nextStates.get(key);
    const row = elements.get(key);
    if (state && row) writeRailRow(row, state);
  }
};

const ensureAdapter = (ui: LayerUi): RailAdapterState => {
  const existing = adapters.get(ui);
  if (existing) return existing;
  const rows = projectRailRows(ui);
  const adapter: RailAdapterState = {
    interaction: createRailInteractionState(projectedFoldedKeys(ui, rows)),
    rows,
    rowStates: new Map(),
    elements: new Map(),
    isElementsDirty: true,
    paintScheduler: throttleRaf(() => paintRailState(ui, adapter)),
  };
  adapters.set(ui, adapter);
  return adapter;
};

const applyRailEvent = (ui: LayerUi, event: RailEvent): void => {
  const adapter = adapters.get(ui);
  if (!adapter) return;
  const next = reduceRailInteraction(adapter.rows, adapter.interaction, event);
  if (next === adapter.interaction) return;
  adapter.interaction = next;
  // Pointer / focus handlers are read by browser probes in the same evaluate
  // call as the dispatched event, so they must paint synchronously. Drag
  // events coalesce through the single rAF scheduler: a drag start and its
  // drop-target update land in one frame, keeping writes <=4 per row.
  const isImmediate =
    event.kind === RAIL_EVENT.POINTER_OVER ||
    event.kind === RAIL_EVENT.POINTER_OUT ||
    event.kind === RAIL_EVENT.FOCUS_ROW ||
    event.kind === RAIL_EVENT.BLUR_ROW ||
    event.kind === RAIL_EVENT.FOCUS_PANEL ||
    event.kind === RAIL_EVENT.BLUR_PANEL;
  adapter.paintScheduler();
  if (isImmediate) adapter.paintScheduler.flush();
};

/** Re-project View/fold/surface facts and schedule one keyed DOM write. */
const syncRailState = (ui: LayerUi): void => {
  if (typeof ui.c?.orderView !== "function") return;
  const adapter = ensureAdapter(ui);
  const rows = projectRailRows(ui);
  const folded = projectedFoldedKeys(ui, rows);
  let interaction = adapter.interaction;
  for (const row of rows) {
    if (!row.canFold) continue;
    const shouldFold = folded.has(row.key);
    if (interaction.foldedKeys.has(row.key) === shouldFold) continue;
    interaction = reduceRailInteraction(rows, interaction, {
      kind: RAIL_EVENT.SET_FOLD,
      rowKey: row.key,
      isFolded: shouldFold,
    });
  }
  const owner = surfaceOwnerKey(ui);
  const openOwners = owner ? [owner] : [];
  for (const previous of interaction.openPanelOwners) {
    if (!openOwners.includes(previous)) {
      interaction = reduceRailInteraction(rows, interaction, {
        kind: RAIL_EVENT.PANEL_CLOSE,
        ownerKey: previous,
      });
    }
  }
  if (owner && !interaction.openPanelOwners.includes(owner)) {
    interaction = reduceRailInteraction(rows, interaction, {
      kind: RAIL_EVENT.PANEL_OPEN,
      ownerKey: owner,
    });
  }
  adapter.rows = rows;
  const changed = interaction !== adapter.interaction;
  adapter.interaction = interaction;
  adapter.paintScheduler();
  // A fold / surface toggle is a discrete action read by computed-style
  // probes in the same turn; flush when state actually moved. Repeated
  // no-op View syncs still coalesce into one frame.
  if (changed) adapter.paintScheduler.flush();
};

/** Invalidate the cached row lookup after a render changes DOM nodes. */
const markRailRowsDirty = (ui: LayerUi): void => {
  const adapter = adapters.get(ui);
  if (adapter) adapter.isElementsDirty = true;
};

const flushRailState = (ui: LayerUi): void => {
  adapters.get(ui)?.paintScheduler.flush();
};

/** Clear the reducer-owned cursor for rows named by the legacy cursor class
 *  or DOM focus. Escape and outside-press drop the JS class and read computed
 *  style in the same turn; without this the next frame keeps painting the
 *  old focus attribute. */
const clearRailCursor = (ui: LayerUi): void => {
  const adapter = adapters.get(ui);
  if (!adapter) return;
  const candidates = new Set<HTMLElement>();
  const marked = ui.uiContainer?.querySelector<HTMLElement>(
    `.${CONST.CLASSES.FOCUSED}`,
  );
  if (marked) candidates.add(marked);
  const active = owningRow(document.activeElement);
  if (active instanceof HTMLElement) candidates.add(active);
  let interaction = adapter.interaction;
  for (const row of candidates) {
    const key = rowKeyOf(row);
    if (!key) continue;
    interaction = reduceRailInteraction(adapter.rows, interaction, {
      kind: RAIL_EVENT.BLUR_ROW,
      rowKey: key,
    });
    interaction = reduceRailInteraction(adapter.rows, interaction, {
      kind: RAIL_EVENT.POINTER_OUT,
      rowKey: key,
    });
  }
  if (interaction !== adapter.interaction) {
    adapter.interaction = interaction;
    adapter.paintScheduler();
    adapter.paintScheduler.flush();
  }
};

const disposeRailAdapter = (ui: LayerUi): void => {
  const adapter = adapters.get(ui);
  if (!adapter) return;
  adapter.paintScheduler.cancel();
  setRailSurfaceSync(ui, null);
  adapters.delete(ui);
};

const handleRailPointerOver = (ui: LayerUi, event: PointerEvent): void => {
  const row = owningRow(event.target);
  const sameRow = owningRow(event.relatedTarget) === row;
  if (
    !row ||
    (sameRow && !inFloatingPanel(event.target) && !inFloatingPanel(event.relatedTarget))
  ) {
    return;
  }
  const key = rowKeyOf(row);
  if (!key) return;
  applyRailEvent(
    ui,
    inFloatingPanel(event.target)
      ? { kind: RAIL_EVENT.POINTER_OVER, rowKey: key, panelOwnerKey: key }
      : { kind: RAIL_EVENT.POINTER_OVER, rowKey: key },
  );
};

const handleRailPointerOut = (ui: LayerUi, event: PointerEvent): void => {
  const row = owningRow(event.target);
  const sameRow = owningRow(event.relatedTarget) === row;
  if (
    !row ||
    (sameRow && !inFloatingPanel(event.target) && !inFloatingPanel(event.relatedTarget))
  ) {
    return;
  }
  const key = rowKeyOf(row);
  if (!key) return;
  applyRailEvent(
    ui,
    inFloatingPanel(event.target) || inFloatingPanel(event.relatedTarget)
      ? { kind: RAIL_EVENT.POINTER_OUT, rowKey: key, panelOwnerKey: key }
      : { kind: RAIL_EVENT.POINTER_OUT, rowKey: key },
  );
};

const handleRailFocusIn = (ui: LayerUi, event: FocusEvent): void => {
  const row = owningRow(event.target);
  const key = rowKeyOf(row);
  if (!key) return;
  if (inFloatingPanel(event.target)) {
    applyRailEvent(ui, { kind: RAIL_EVENT.FOCUS_PANEL, ownerKey: key });
    return;
  }
  applyRailEvent(
    ui,
    isKeyboardVisibleFocus(event.target as Element)
      ? { kind: RAIL_EVENT.FOCUS_ROW, rowKey: key }
      : { kind: RAIL_EVENT.BLUR_ROW, rowKey: key },
  );
};

const handleRailFocusOut = (ui: LayerUi, event: FocusEvent): void => {
  const row = owningRow(event.target);
  if (!row || owningRow(event.relatedTarget) === row) return;
  const key = rowKeyOf(row);
  if (!key) return;
  applyRailEvent(
    ui,
    inFloatingPanel(event.target)
      ? { kind: RAIL_EVENT.BLUR_PANEL, ownerKey: key }
      : { kind: RAIL_EVENT.BLUR_ROW, rowKey: key },
  );
};

const startRailDrag = (ui: LayerUi, row: HTMLElement): void => {
  const key = rowKeyOf(row);
  if (key) applyRailEvent(ui, { kind: RAIL_EVENT.DRAG_START, rowKey: key });
};

const setRailDropTarget = (
  ui: LayerUi,
  row: HTMLElement | null,
  zone: RailDropZone,
  isAllowed: boolean,
): void => {
  const key = rowKeyOf(row);
  if (!key) {
    applyRailEvent(ui, { kind: RAIL_EVENT.DRAG_CLEAR });
    return;
  }
  applyRailEvent(ui, {
    kind: RAIL_EVENT.DRAG_OVER,
    target: { rowKey: key, zone, isAllowed },
  });
};

const clearRailDropTarget = (ui: LayerUi): void => {
  applyRailEvent(ui, { kind: RAIL_EVENT.DRAG_CLEAR });
};

const syncRailDragClasses = (ui: LayerUi): void => {
  const row = ui.listPanel.lastDragOverItem;
  if (!row) {
    clearRailDropTarget(ui);
    return;
  }
  if (row.classList.contains(CONST.CLASSES.DRAG_OVER_BLOCKED)) {
    setRailDropTarget(ui, row, RAIL_DROP_ZONE.INSIDE, false);
    return;
  }
  if (row.classList.contains(CONST.CLASSES.DRAG_OVER_TOP)) {
    setRailDropTarget(ui, row, RAIL_DROP_ZONE.BEFORE, true);
    return;
  }
  if (row.classList.contains(CONST.CLASSES.DRAG_OVER_BOTTOM)) {
    setRailDropTarget(ui, row, RAIL_DROP_ZONE.AFTER, true);
    return;
  }
  if (row.classList.contains(CONST.CLASSES.DRAG_OVER_INTO)) {
    setRailDropTarget(ui, row, RAIL_DROP_ZONE.INSIDE, true);
    return;
  }
  clearRailDropTarget(ui);
};

const clearRailDrag = (ui: LayerUi): void => {
  // Drag paint (source, gap, push and folded children) is one reducer diff.
  applyRailEvent(ui, { kind: RAIL_EVENT.DRAG_END });
};

const bindRailAdapter = (ui: LayerUi): (() => void) => {
  ensureAdapter(ui);
  setRailSurfaceSync(ui, () => syncRailState(ui));
  syncRailState(ui);
  const container = ui.uiContainer;
  if (!container) return () => disposeRailAdapter(ui);
  const onPointerOver = (event: PointerEvent) => handleRailPointerOver(ui, event);
  const onPointerOut = (event: PointerEvent) => handleRailPointerOut(ui, event);
  // listener-exempt: two constant container-level delegated listeners own the
  // rail; no control instance is in scope here, and the unbind below is paired.
  container.addEventListener("pointerover", onPointerOver);
  // listener-exempt: paired delegated pointer listener, unpinned by the unbind below.
  container.addEventListener("pointerout", onPointerOut);
  return () => {
    // listener-exempt: clear only the two delegated handlers above.
    container.removeEventListener("pointerover", onPointerOver);
    // listener-exempt: clear only the two delegated handlers above.
    container.removeEventListener("pointerout", onPointerOut);
    disposeRailAdapter(ui);
  };
};

export {
  bindRailAdapter,
  clearRailCursor,
  clearRailDrag,
  clearRailDropTarget,
  flushRailState,
  handleRailFocusIn,
  handleRailFocusOut,
  markRailRowsDirty,
  startRailDrag,
  syncRailDragClasses,
  syncRailState,
};
