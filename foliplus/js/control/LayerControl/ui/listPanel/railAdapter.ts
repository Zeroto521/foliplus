// control/LayerControl/ui/listPanel/railAdapter — DOM event delegation and attribute writer for the pure rail reducer.
import { inFloatingPanel, isKeyboardVisibleFocus, owningRow } from "../context.js";
import type { LayerUI } from "../surface.js";
import {
  type RailEvent,
  type RailInteractionState,
  type RailRow,
  changedRailRowKeys,
  createRailInteractionState,
  deriveRailRowStates,
  reduceRailInteraction,
} from "./railState.js";
import { setRailSurfaceSync } from "./railSurfaceSync.js";
import {
  RAIL_ATTRIBUTE,
  RAIL_DROP_STATE,
  RAIL_DROP_ZONE,
  RAIL_EVENT,
  RAIL_INTERACTION,
  RAIL_PUSH,
  ROW_KEY_PREFIX,
  ROW_KIND,
  type RailDropZone,
} from "./railVocabulary.js";
import {
  type LayerRole,
  NODE_KEY_PREFIX,
  ORDER_KIND,
  ROLE,
  isGroupRow,
} from "#core/layer/index.js";
import { throttleRaf } from "#platform/throttle.js";
import * as CONST from "#control/LayerControl/const.js";
import {
  effectiveFolderFolded,
  effectiveRoleFolded,
} from "#control/LayerControl/fold/index.js";

type DerivedRailRowState =
  ReturnType<typeof deriveRailRowStates> extends ReadonlyMap<string, infer State>
    ? State
    : never;

interface RailAdapterState {
  interaction: RailInteractionState;
  rows: RailRow[];
  rowStates: ReadonlyMap<string, DerivedRailRowState>;
  elements: ReadonlyMap<string, HTMLElement>;
  pushRow: HTMLElement | null;
  schedule: ReturnType<typeof throttleRaf>;
}

const adapters = new WeakMap<LayerUI, RailAdapterState>();

const layerKey = (id: string): string => NODE_KEY_PREFIX.LAYER + id;
const roleKey = (role: string): string => ROW_KEY_PREFIX.ROLE + role;
const folderKey = (role: string, key: string): string =>
  `${NODE_KEY_PREFIX.FOLDER}${role}:${key}`;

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

const rowElements = (ui: LayerUI): ReadonlyMap<string, HTMLElement> => {
  const result = new Map<string, HTMLElement>();
  const container = ui.uiContainer;
  if (!container) return result;
  for (const row of container.querySelectorAll<HTMLElement>(CONST.SEL.ROW)) {
    const key = rowKeyOf(row);
    if (key) result.set(key, row);
  }
  return result;
};

const roleSequence = (ui: LayerUI): string[] => {
  const roles: string[] = [];
  for (const layer of ui.c.layers) {
    if (!roles.includes(layer.role)) roles.push(layer.role);
  }
  for (const role of [ROLE.OVERLAY, ROLE.BASE]) {
    if (!roles.includes(role)) roles.push(role);
  }
  return roles;
};

const roleHasHeader = (ui: LayerUI, role: string): boolean =>
  ui.c.layers.some(layer => layer.role === role) ||
  (ui.c.folderView?.order[role as LayerRole]?.length ?? 0) > 0;

const rowKindOfLayer = (ui: LayerUI, id: string) =>
  isGroupRow(ui.c.layerRegistry.get(id), ui.c.findLayer(id))
    ? ROW_KIND.GROUP
    : ROW_KIND.LAYER;

/** Project the same View sequence the renderer walks. No DOM ancestry or
 *  registry-position fallback participates in row semantics. */
const projectRailRows = (ui: LayerUI): RailRow[] => {
  const rows: RailRow[] = [];
  const view = ui.c.orderView();
  for (const role of roleSequence(ui)) {
    if (!roleHasHeader(ui, role)) continue;
    rows.push({
      key: roleKey(role),
      kind: ROW_KIND.ROLE,
      parentKey: null,
      depth: 1,
      isLastSibling: true,
      hidden: false,
      draggable: false,
      foldable: true,
    });
    const entries = view.entries[role as LayerRole] ?? [];
    entries.forEach((entry, entryIndex) => {
      const isLast = entryIndex === entries.length - 1;
      if (entry.kind === ORDER_KIND.LAYER) {
        rows.push({
          key: layerKey(entry.layer.id),
          kind: rowKindOfLayer(ui, entry.layer.id),
          parentKey: null,
          depth: 1,
          isLastSibling: isLast,
          hidden: false,
          draggable: true,
          foldable: false,
        });
        return;
      }
      const branchKey =
        entry.kind === ORDER_KIND.GROUP
          ? `${NODE_KEY_PREFIX.GROUP}${role}:${entry.key}`
          : folderKey(role, entry.key);
      rows.push({
        key: branchKey,
        kind: entry.kind,
        parentKey: null,
        depth: entry.depth,
        isLastSibling: isLast,
        hidden: false,
        draggable: true,
        foldable: entry.kind === ORDER_KIND.FOLDER,
      });
      entry.members.forEach((member, memberIndex) => {
        rows.push({
          key: layerKey(member.id),
          kind: rowKindOfLayer(ui, member.id),
          parentKey: branchKey,
          depth: entry.depth + 1,
          isLastSibling: memberIndex === entry.members.length - 1,
          hidden: false,
          draggable: true,
          foldable: false,
        });
      });
    });
  }
  return rows;
};

const projectedFoldedKeys = (
  ui: LayerUI,
  rows: readonly RailRow[],
): ReadonlySet<string> => {
  const folded = new Set<string>();
  for (const role of roleSequence(ui)) {
    if (
      effectiveRoleFolded(
        ui.listPanel.foldedRoles,
        ui.listPanel.authorDefaultFoldedRoles,
        role,
      )
    ) {
      folded.add(roleKey(role));
    }
  }
  const view = ui.c.orderView();
  for (const role of roleSequence(ui)) {
    for (const entry of view.entries[role as LayerRole] ?? []) {
      if (entry.kind !== ORDER_KIND.FOLDER) continue;
      if (
        effectiveFolderFolded(
          ui.listPanel.authorFoldedFolders,
          ui.listPanel.foldedFolders,
          role,
          entry.key,
        )
      ) {
        folded.add(folderKey(role, entry.key));
      }
    }
  }
  // Keep only keys that still name a foldable row; removed branches must not
  // linger in the UI-local cache and suppress a future row with the same key.
  const foldable = new Set(rows.filter(row => row.foldable).map(row => row.key));
  return new Set([...folded].filter(key => foldable.has(key)));
};

const surfaceOwnerKey = (ui: LayerUI): string | null => {
  const surface = ui.overlayPanel.surface;
  if (!surface) return null;
  if (surface.kind === "style") return layerKey(surface.layerId);
  if (surface.kind === "rename") return rowKeyOf(surface.row);
  if (surface.kind === "filter") return rowKeyOf(surface.state.item);
  return rowKeyOf(surface.item);
};

const setAttribute = (row: HTMLElement, name: string, value: string | null): void => {
  if (value === null) {
    if (row.hasAttribute(name)) row.removeAttribute(name);
    return;
  }
  if (row.getAttribute(name) !== value) row.setAttribute(name, value);
};

const dropStateOf = (key: string, state: RailInteractionState): string | null => {
  if (state.draggedRowKey === key) return RAIL_DROP_STATE.SOURCE;
  const target = state.dropTarget;
  if (target?.rowKey !== key) return null;
  if (!target.allowed) return RAIL_DROP_STATE.REFUSE;
  if (target.zone === RAIL_DROP_ZONE.BEFORE) return RAIL_DROP_STATE.BEFORE;
  if (target.zone === RAIL_DROP_ZONE.AFTER) return RAIL_DROP_STATE.AFTER;
  return RAIL_DROP_STATE.JOIN;
};

const writeRailRow = (
  row: HTMLElement,
  state: DerivedRailRowState,
  interaction: RailInteractionState,
): void => {
  setAttribute(row, RAIL_ATTRIBUTE.INTERACTION, state.interaction);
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
  setAttribute(row, RAIL_ATTRIBUTE.RAISED, String(state.raised));
  setAttribute(row, RAIL_ATTRIBUTE.DRAGGABLE, String(state.capability.draggable));
  setAttribute(row, RAIL_ATTRIBUTE.FOLDABLE, String(state.capability.foldable));
  setAttribute(row, RAIL_ATTRIBUTE.DROP, dropStateOf(state.key, interaction));
  setAttribute(row, "draggable", state.capability.draggable ? "true" : null);
};

const pushNeighbor = (
  row: HTMLElement,
  direction: -1 | 1,
  sourceKey: string | null,
  states: ReadonlyMap<string, DerivedRailRowState>,
): HTMLElement | null => {
  let candidate = (
    direction < 0 ? row.previousElementSibling : row.nextElementSibling
  ) as HTMLElement | null;
  while (candidate) {
    if (candidate.classList.contains(CONST.CLASSES.ROLE_ROW)) return null;
    const key = rowKeyOf(candidate);
    if (
      key &&
      key !== sourceKey &&
      states.get(key)?.interaction !== RAIL_INTERACTION.HIDDEN
    ) {
      return candidate;
    }
    candidate = (
      direction < 0 ? candidate.previousElementSibling : candidate.nextElementSibling
    ) as HTMLElement | null;
  }
  return null;
};

const paintRailState = (ui: LayerUI, adapter: RailAdapterState): void => {
  const elements = rowElements(ui);
  const nextStates = deriveRailRowStates(adapter.rows, adapter.interaction);
  const changed = new Set(changedRailRowKeys(adapter.rowStates, nextStates));
  // A rebuild can replace a row while its semantic state is unchanged. Keyed
  // state diffing alone would leave that new DOM node without rail attributes.
  for (const [key, element] of elements) {
    if (adapter.elements.get(key) !== element) changed.add(key);
  }
  adapter.elements = elements;
  adapter.rowStates = nextStates;
  for (const key of changed) {
    const state = nextStates.get(key);
    const row = elements.get(key);
    if (state && row) writeRailRow(row, state, adapter.interaction);
  }

  if (adapter.pushRow) {
    adapter.pushRow.removeAttribute(RAIL_ATTRIBUTE.PUSH);
    adapter.pushRow = null;
  }
  const target = adapter.interaction.dropTarget;
  if (
    !target ||
    !target.allowed ||
    (target.zone !== RAIL_DROP_ZONE.BEFORE && target.zone !== RAIL_DROP_ZONE.AFTER)
  ) {
    return;
  }
  const row = elements.get(target.rowKey);
  if (!row) return;
  const direction = target.zone === RAIL_DROP_ZONE.BEFORE ? -1 : 1;
  const neighbor = pushNeighbor(
    row,
    direction,
    adapter.interaction.draggedRowKey,
    adapter.rowStates,
  );
  if (!neighbor) return;
  setAttribute(
    neighbor,
    RAIL_ATTRIBUTE.PUSH,
    target.zone === RAIL_DROP_ZONE.BEFORE ? RAIL_PUSH.BOTTOM : RAIL_PUSH.TOP,
  );
  adapter.pushRow = neighbor;
};

const ensureAdapter = (ui: LayerUI): RailAdapterState => {
  const existing = adapters.get(ui);
  if (existing) return existing;
  const rows = projectRailRows(ui);
  const adapter: RailAdapterState = {
    interaction: createRailInteractionState(projectedFoldedKeys(ui, rows)),
    rows,
    rowStates: new Map(),
    elements: new Map(),
    pushRow: null,
    schedule: throttleRaf(() => paintRailState(ui, adapter)),
  };
  adapters.set(ui, adapter);
  return adapter;
};

const applyRailEvent = (ui: LayerUI, event: RailEvent): void => {
  const adapter = adapters.get(ui);
  if (!adapter) return;
  const next = reduceRailInteraction(adapter.rows, adapter.interaction, event);
  if (next !== adapter.interaction) {
    adapter.interaction = next;
    adapter.schedule();
  }
};

/** Re-project View/fold/surface facts and schedule one keyed DOM write. */
const syncRailState = (ui: LayerUI): void => {
  if (typeof ui.c?.orderView !== "function") return;
  const adapter = ensureAdapter(ui);
  const rows = projectRailRows(ui);
  const folded = projectedFoldedKeys(ui, rows);
  let interaction = adapter.interaction;
  for (const row of rows) {
    if (!row.foldable) continue;
    const shouldFold = folded.has(row.key);
    if (interaction.foldedKeys.has(row.key) === shouldFold) continue;
    interaction = reduceRailInteraction(rows, interaction, {
      type: RAIL_EVENT.SET_FOLD,
      rowKey: row.key,
      folded: shouldFold,
    });
  }
  const owner = surfaceOwnerKey(ui);
  const openOwners = owner ? [owner] : [];
  if (
    openOwners.length !== interaction.openPanelOwners.length ||
    openOwners.some((key, index) => key !== interaction.openPanelOwners[index])
  ) {
    interaction = { ...interaction, openPanelOwners: openOwners };
  }
  adapter.rows = rows;
  adapter.interaction = interaction;
  adapter.schedule();
};

const flushRailState = (ui: LayerUI): void => {
  adapters.get(ui)?.schedule.flush();
};

const disposeRailAdapter = (ui: LayerUI): void => {
  const adapter = adapters.get(ui);
  if (!adapter) return;
  adapter.schedule.cancel();
  adapter.pushRow?.removeAttribute(RAIL_ATTRIBUTE.PUSH);
  setRailSurfaceSync(ui, null);
  adapters.delete(ui);
};

const handleRailPointerOver = (ui: LayerUI, event: PointerEvent): void => {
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
      ? { type: RAIL_EVENT.POINTER_OVER, rowKey: key, panelOwnerKey: key }
      : { type: RAIL_EVENT.POINTER_OVER, rowKey: key },
  );
};

const handleRailPointerOut = (ui: LayerUI, event: PointerEvent): void => {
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
      ? { type: RAIL_EVENT.POINTER_OUT, rowKey: key, panelOwnerKey: key }
      : { type: RAIL_EVENT.POINTER_OUT, rowKey: key },
  );
};

const handleRailFocusIn = (ui: LayerUI, event: FocusEvent): void => {
  const row = owningRow(event.target);
  const key = rowKeyOf(row);
  if (!key) return;
  if (inFloatingPanel(event.target)) {
    applyRailEvent(ui, { type: RAIL_EVENT.FOCUS_PANEL, ownerKey: key });
    return;
  }
  applyRailEvent(
    ui,
    isKeyboardVisibleFocus(event.target as Element)
      ? { type: RAIL_EVENT.FOCUS_ROW, rowKey: key }
      : { type: RAIL_EVENT.BLUR_ROW, rowKey: key },
  );
};

const handleRailFocusOut = (ui: LayerUI, event: FocusEvent): void => {
  const row = owningRow(event.target);
  if (!row || owningRow(event.relatedTarget) === row) return;
  const key = rowKeyOf(row);
  if (!key) return;
  applyRailEvent(
    ui,
    inFloatingPanel(event.target)
      ? { type: RAIL_EVENT.BLUR_PANEL, ownerKey: key }
      : { type: RAIL_EVENT.BLUR_ROW, rowKey: key },
  );
};

const startRailDrag = (ui: LayerUI, row: HTMLElement): void => {
  const key = rowKeyOf(row);
  if (!key) return;
  applyRailEvent(ui, { type: RAIL_EVENT.DRAG_START, rowKey: key });
  const source = adapters.get(ui);
  if (!source) return;
  if (source.rows.find(candidate => candidate.key === key)?.kind !== ROW_KIND.FOLDER) {
    return;
  }
  for (const candidate of source.rows) {
    if (candidate.parentKey !== key) continue;
    source.elements.get(candidate.key)?.setAttribute(RAIL_ATTRIBUTE.DRAG_FOLDED, "");
  }
};

const setRailDropTarget = (
  ui: LayerUI,
  row: HTMLElement | null,
  zone: RailDropZone,
  allowed: boolean,
): void => {
  const key = rowKeyOf(row);
  if (!key) {
    applyRailEvent(ui, { type: RAIL_EVENT.DRAG_CLEAR });
    return;
  }
  applyRailEvent(ui, {
    type: RAIL_EVENT.DRAG_OVER,
    target: { rowKey: key, zone, allowed },
  });
};

const clearRailDropTarget = (ui: LayerUI): void => {
  applyRailEvent(ui, { type: RAIL_EVENT.DRAG_CLEAR });
};

const syncRailDragClasses = (ui: LayerUI): void => {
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

const clearRailDrag = (ui: LayerUI): void => {
  applyRailEvent(ui, { type: RAIL_EVENT.DRAG_END });
  const adapter = adapters.get(ui);
  if (!adapter) return;
  if (adapter.pushRow) {
    adapter.pushRow.removeAttribute(RAIL_ATTRIBUTE.PUSH);
    adapter.pushRow = null;
  }
  ui.uiContainer
    ?.querySelectorAll(`[${RAIL_ATTRIBUTE.DRAG_FOLDED}]`)
    .forEach(row => row.removeAttribute(RAIL_ATTRIBUTE.DRAG_FOLDED));
  adapter.schedule();
};

const bindRailAdapter = (ui: LayerUI): (() => void) => {
  ensureAdapter(ui);
  setRailSurfaceSync(ui, () => syncRailState(ui));
  syncRailState(ui);
  const container = ui.uiContainer;
  if (!container) return () => disposeRailAdapter(ui);
  const onPointerOver = (event: PointerEvent) => handleRailPointerOver(ui, event);
  const onPointerOut = (event: PointerEvent) => handleRailPointerOut(ui, event);
  container.addEventListener("pointerover", onPointerOver);
  container.addEventListener("pointerout", onPointerOut);
  return () => {
    container.removeEventListener("pointerover", onPointerOver);
    container.removeEventListener("pointerout", onPointerOut);
    disposeRailAdapter(ui);
  };
};

export {
  bindRailAdapter,
  clearRailDrag,
  clearRailDropTarget,
  flushRailState,
  handleRailFocusIn,
  handleRailFocusOut,
  startRailDrag,
  syncRailDragClasses,
  syncRailState,
};
