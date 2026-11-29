// control/LayerControl/ui/listPanel/railState — Pure row interaction projection for the layer rail.
import {
  RAIL_DROP_REJECTION,
  RAIL_DROP_STATE,
  RAIL_DROP_ZONE,
  RAIL_EVENT,
  RAIL_FOLD,
  RAIL_INTERACTION,
  RAIL_OCCUPANT,
  RAIL_PUSH,
  ROW_KIND,
  type RailDropRejection,
  type RailDropState,
  type RailDropZone,
  type RailFold,
  type RailInteraction,
  type RailOccupant,
  type RowKind,
} from "./railVocabulary.js";

/** Row facts supplied by View / RowModel. No DOM or Leaflet object is accepted.
 *  The shape is ready for the future #1347 RowModel without importing it here. */
interface RailRow {
  /** Stable row identity; role headers use their own key. */
  key: string;
  /** Node kind only. A nested layer is still a layer; parentKey/depth carry nesting. */
  kind: RowKind;
  /** Null for a role-root row. Role headers are not synthetic parents. */
  parentKey: string | null;
  /** 1-based render depth (root children = 1). */
  depth: number;
  /** Whether this row is the last sibling of its parent. */
  isLastSibling: boolean;
  /** Semantic suppression from the order document, not an ancestor fold. */
  hidden: boolean;
  /** Command / View capability; never inferred from a DOM attribute. */
  draggable: boolean;
  foldable: boolean;
  /** Branch kinds this row accepts in the inside zone. Group membership is
   *  physical and read-only, so a group row accepts nothing here. */
  canContain?: readonly RowKind[];
}

interface RailDropTarget {
  rowKey: string;
  zone: RailDropZone;
  allowed: boolean;
}

/** UI-local interaction state. None of this belongs to the persisted layer doc. */
interface RailInteractionState {
  hoveredRowKey: string | null;
  hoveredPanelOwnerKey: string | null;
  /** The row cursor, which survives focus moving into an owned panel. */
  focusedRowKey: string | null;
  focusInsidePanelOwnerKey: string | null;
  draggedRowKey: string | null;
  dropTarget: RailDropTarget | null;
  /** Structural reason the last drop target was cleared; null when legal. */
  dropRejection: RailDropRejection | null;
  /** Owner-key snapshot of open surfaces; overlay rank stays in overlayRegistry. */
  openPanelOwners: readonly string[];
  /** UI-local branch fold state. Ancestor suppression is derived, not stored per row. */
  foldedKeys: ReadonlySet<string>;
}

type RailEvent =
  | { type: typeof RAIL_EVENT.POINTER_OVER; rowKey: string; panelOwnerKey?: string }
  | { type: typeof RAIL_EVENT.POINTER_OUT; rowKey: string; panelOwnerKey?: string }
  | { type: typeof RAIL_EVENT.FOCUS_ROW; rowKey: string }
  | { type: typeof RAIL_EVENT.BLUR_ROW; rowKey: string }
  | { type: typeof RAIL_EVENT.FOCUS_PANEL; ownerKey: string }
  | { type: typeof RAIL_EVENT.BLUR_PANEL; ownerKey: string }
  | { type: typeof RAIL_EVENT.DRAG_START; rowKey: string }
  | { type: typeof RAIL_EVENT.DRAG_OVER; target: RailDropTarget }
  | { type: typeof RAIL_EVENT.DRAG_CLEAR }
  | { type: typeof RAIL_EVENT.DRAG_END }
  | { type: typeof RAIL_EVENT.PANEL_OPEN; ownerKey: string }
  | { type: typeof RAIL_EVENT.PANEL_CLOSE; ownerKey: string }
  | { type: typeof RAIL_EVENT.SET_FOLD; rowKey: string; folded: boolean };

/** One immutable paint contract for a row. CSS only reads these semantics. */
interface RailRowState {
  key: string;
  interaction: RailInteraction;
  grip: RailOccupant;
  tree: RailOccupant;
  depth: number;
  /** Root-to-parent continuation mask; true means the ancestor has a later sibling. */
  ancestorStems: readonly boolean[];
  isLastSibling: boolean;
  fold: RailFold;
  hiddenByAncestor: string | null;
  raised: boolean;
  /** Neighbor row that carries the insertion-gap push translation. */
  push: (typeof RAIL_PUSH)[keyof typeof RAIL_PUSH] | null;
  /** Child of a dragged folder branch: derived from the drag source key. */
  dragFolded: boolean;
  /** #1365 insertion-gap state, derived here so the adapter never re-reads
   *  RailInteractionState. Null when no drag is in progress. */
  drop: RailDropState | null;
  /** The row owns focus that moved into its panel; the row cursor stays put. */
  panelFocusOwner: boolean;
  capability: {
    draggable: boolean;
    foldable: boolean;
  };
}

const hasRow = (
  rows: ReadonlyMap<string, RailRow>,
  key: string | null,
): key is string => key !== null && rows.has(key);

const panelOwnersWithout = (
  owners: readonly string[],
  ownerKey: string,
): readonly string[] => owners.filter(key => key !== ownerKey);

const panelOwnersWith = (
  owners: readonly string[],
  ownerKey: string,
): readonly string[] => (owners.includes(ownerKey) ? owners : [...owners, ownerKey]);

const foldedKeysWith = (
  foldedKeys: ReadonlySet<string>,
  rowKey: string,
  folded: boolean,
): ReadonlySet<string> => {
  const next = new Set(foldedKeys);
  if (folded) next.add(rowKey);
  else next.delete(rowKey);
  return next;
};

/** Parent chain of a row, excluding the row itself. Cycle-safe and O(depth). */
const ancestorKeysOf = (
  row: RailRow,
  byKey: ReadonlyMap<string, RailRow>,
): readonly string[] => {
  const keys: string[] = [];
  const visited = new Set<string>([row.key]);
  let parentKey = row.parentKey;
  while (parentKey !== null && !visited.has(parentKey)) {
    keys.push(parentKey);
    visited.add(parentKey);
    parentKey = byKey.get(parentKey)?.parentKey ?? null;
  }
  return keys;
};

const acceptsInside = (target: RailRow, source: RailRow): boolean =>
  (
    target.canContain ?? (target.kind === ROW_KIND.FOLDER ? [ROW_KIND.LAYER] : [])
  ).includes(source.kind);

/** Structural drop legality. Command refusal (allowed=false) is kept as a
 *  painted invalid target; a structurally illegal move clears the gap so no
 *  insertion affordance is shown where the Command would reject it. */
const legalDrop = (
  byKey: ReadonlyMap<string, RailRow>,
  source: RailRow,
  target: RailRow,
  zone: RailDropZone,
  foldedKeys: ReadonlySet<string>,
): RailDropRejection | null => {
  if (source.key === target.key) return RAIL_DROP_REJECTION.SELF;
  if (target.hidden || foldedAncestorOf(target, byKey, foldedKeys) !== null) {
    return RAIL_DROP_REJECTION.HIDDEN;
  }
  if (ancestorKeysOf(target, byKey).includes(source.key)) {
    return RAIL_DROP_REJECTION.DESCENDANT;
  }
  const sourceInGroup =
    source.parentKey !== null && byKey.get(source.parentKey)?.kind === ROW_KIND.GROUP;
  const targetInGroup =
    target.parentKey !== null && byKey.get(target.parentKey)?.kind === ROW_KIND.GROUP;
  if (zone === RAIL_DROP_ZONE.INSIDE) {
    if (source.parentKey === target.key) {
      return RAIL_DROP_REJECTION.CAPABILITY;
    }
    // Joining a sibling layer keeps the container; crossing between
    // containers is rejected even for an inside-zone command.
    if (sourceInGroup || targetInGroup) {
      if (source.parentKey !== target.parentKey) {
        return RAIL_DROP_REJECTION.CROSS_CONTAINER;
      }
    }
    // Group membership is physical: a group row is never a join target.
    if (target.kind === ROW_KIND.GROUP) return RAIL_DROP_REJECTION.CAPABILITY;
    if (target.kind !== ROW_KIND.LAYER && !acceptsInside(target, source)) {
      return RAIL_DROP_REJECTION.CAPABILITY;
    }
    return null;
  }
  // before / after insert into target's sibling sequence. A group child may
  // only be reordered inside its own container (cross_container_move).
  if (sourceInGroup || targetInGroup) {
    return source.parentKey === target.parentKey
      ? null
      : RAIL_DROP_REJECTION.CROSS_CONTAINER;
  }
  return null;
};

/** Pure event reducer. Unknown / stale row identities are ignored. */
const reduceRailInteraction = (
  rows: readonly RailRow[],
  state: RailInteractionState,
  event: RailEvent,
): RailInteractionState => {
  const byKey = new Map(rows.map(row => [row.key, row]));
  switch (event.type) {
    case RAIL_EVENT.POINTER_OVER:
      if (!hasRow(byKey, event.rowKey)) return state;
      if (event.panelOwnerKey !== undefined) {
        if (!hasRow(byKey, event.panelOwnerKey)) return state;
        return {
          ...state,
          hoveredRowKey: null,
          hoveredPanelOwnerKey: event.panelOwnerKey,
        };
      }
      return { ...state, hoveredRowKey: event.rowKey, hoveredPanelOwnerKey: null };
    case RAIL_EVENT.POINTER_OUT:
      if (event.panelOwnerKey !== undefined) {
        if (state.hoveredPanelOwnerKey !== event.panelOwnerKey) return state;
        return { ...state, hoveredPanelOwnerKey: null };
      }
      if (state.hoveredRowKey !== event.rowKey) return state;
      return { ...state, hoveredRowKey: null };
    case RAIL_EVENT.FOCUS_ROW:
      if (!hasRow(byKey, event.rowKey)) return state;
      return { ...state, focusedRowKey: event.rowKey };
    case RAIL_EVENT.BLUR_ROW:
      if (state.focusedRowKey !== event.rowKey) return state;
      return { ...state, focusedRowKey: null };
    case RAIL_EVENT.FOCUS_PANEL:
      if (!hasRow(byKey, event.ownerKey)) return state;
      return { ...state, focusInsidePanelOwnerKey: event.ownerKey };
    case RAIL_EVENT.BLUR_PANEL:
      if (state.focusInsidePanelOwnerKey !== event.ownerKey) return state;
      return { ...state, focusInsidePanelOwnerKey: null };
    case RAIL_EVENT.DRAG_START: {
      const row = byKey.get(event.rowKey);
      if (!row?.draggable) return state;
      return {
        ...state,
        draggedRowKey: event.rowKey,
        dropTarget: null,
        dropRejection: null,
        hoveredRowKey: null,
        hoveredPanelOwnerKey: null,
      };
    }
    case RAIL_EVENT.DRAG_OVER: {
      const source =
        state.draggedRowKey === null ? undefined : byKey.get(state.draggedRowKey);
      const target = byKey.get(event.target.rowKey);
      if (!source || !target) return state;
      // A command refusal is reported by the Command layer as allowed=false.
      // It is still a painted invalid target; structural rejection only
      // clears the affordance when a move was otherwise permitted.
      if (!event.target.allowed) {
        const previous = state.dropTarget;
        if (
          previous?.rowKey === event.target.rowKey &&
          previous.zone === event.target.zone &&
          !previous.allowed
        ) {
          return state;
        }
        return { ...state, dropTarget: event.target, dropRejection: null };
      }
      const rejection = legalDrop(
        byKey,
        source,
        target,
        event.target.zone,
        state.foldedKeys,
      );
      if (rejection) {
        if (state.dropTarget === null && state.dropRejection === rejection) {
          return state;
        }
        return { ...state, dropTarget: null, dropRejection: rejection };
      }
      const previous = state.dropTarget;
      if (
        previous?.rowKey === event.target.rowKey &&
        previous.zone === event.target.zone &&
        previous.allowed === event.target.allowed
      ) {
        return state;
      }
      return { ...state, dropTarget: event.target, dropRejection: null };
    }
    case RAIL_EVENT.DRAG_CLEAR:
      if (state.dropTarget === null && state.dropRejection === null) return state;
      return { ...state, dropTarget: null, dropRejection: null };
    case RAIL_EVENT.DRAG_END:
      if (
        state.draggedRowKey === null &&
        state.dropTarget === null &&
        state.dropRejection === null
      ) {
        return state;
      }
      return { ...state, draggedRowKey: null, dropTarget: null, dropRejection: null };
    case RAIL_EVENT.DRAG_OVER:
      if (!hasRow(byKey, state.draggedRowKey)) return state;
      if (!hasRow(byKey, event.target.rowKey)) return state;
      return { ...state, dropTarget: event.target };
    case RAIL_EVENT.DRAG_END:
      if (state.draggedRowKey === null && state.dropTarget === null) return state;
      return { ...state, draggedRowKey: null, dropTarget: null };
    case RAIL_EVENT.PANEL_OPEN:
      if (!hasRow(byKey, event.ownerKey)) return state;
      return {
        ...state,
        openPanelOwners: panelOwnersWith(state.openPanelOwners, event.ownerKey),
      };
    case RAIL_EVENT.PANEL_CLOSE:
      if (!state.openPanelOwners.includes(event.ownerKey)) return state;
      return {
        ...state,
        openPanelOwners: panelOwnersWithout(state.openPanelOwners, event.ownerKey),
      };
    case RAIL_EVENT.SET_FOLD: {
      const row = byKey.get(event.rowKey);
      if (!row?.foldable) return state;
      return {
        ...state,
        foldedKeys: foldedKeysWith(state.foldedKeys, event.rowKey, event.folded),
      };
    }
  }
};

/** Create the initial UI-local state. Fold keys may be restored from control state. */
const createRailInteractionState = (
  foldedKeys: Iterable<string> = [],
): RailInteractionState => ({
  hoveredRowKey: null,
  hoveredPanelOwnerKey: null,
  focusedRowKey: null,
  focusInsidePanelOwnerKey: null,
  draggedRowKey: null,
  dropTarget: null,
  dropRejection: null,
  openPanelOwners: [],
  foldedKeys: new Set(foldedKeys),
});

const ancestorStemsOf = (
  row: RailRow,
  byKey: ReadonlyMap<string, RailRow>,
): readonly boolean[] => {
  const stems: boolean[] = [];
  const visited = new Set<string>([row.key]);
  let parentKey = row.parentKey;
  while (parentKey !== null && !visited.has(parentKey)) {
    const parent = byKey.get(parentKey);
    if (!parent) break;
    visited.add(parentKey);
    stems.push(!parent.isLastSibling);
    parentKey = parent.parentKey;
  }
  stems.reverse();
  return stems;
};

const foldedAncestorOf = (
  row: RailRow,
  byKey: ReadonlyMap<string, RailRow>,
  foldedKeys: ReadonlySet<string>,
): string | null => {
  const visited = new Set<string>([row.key]);
  let parentKey = row.parentKey;
  while (parentKey !== null && !visited.has(parentKey)) {
    const parent = byKey.get(parentKey);
    if (!parent) break;
    if (foldedKeys.has(parentKey)) return parentKey;
    visited.add(parentKey);
    parentKey = parent.parentKey;
  }
  return null;
};

const occupantFor = (present: boolean, active: boolean): RailOccupant => {
  if (!present) return RAIL_OCCUPANT.ABSENT;
  return active ? RAIL_OCCUPANT.HIDDEN : RAIL_OCCUPANT.SHOWN;
};

/** The single #1365 drop vocabulary, derived from one reducer snapshot. The
 *  dragged row is the source, the hovered target paints its gap (or join /
 *  refusal), and every other row paints nothing. */
const dropStateFor = (
  rowKey: string,
  state: RailInteractionState,
): RailDropState | null => {
  if (state.draggedRowKey === null) return null;
  if (state.draggedRowKey === rowKey) return RAIL_DROP_STATE.SOURCE;
  if (state.dropTarget?.rowKey !== rowKey) return null;
  if (!state.dropTarget.allowed) return RAIL_DROP_STATE.REFUSE;
  return state.dropTarget.zone === RAIL_DROP_ZONE.INSIDE
    ? RAIL_DROP_STATE.JOIN
    : state.dropTarget.zone === RAIL_DROP_ZONE.BEFORE
      ? RAIL_DROP_STATE.BEFORE
      : RAIL_DROP_STATE.AFTER;
};

/** Derive every row's paint contract from one UI-local state snapshot. */
const deriveRailRowStates = (
  rows: readonly RailRow[],
  state: RailInteractionState,
): ReadonlyMap<string, RailRowState> => {
  const byKey = new Map(rows.map(row => [row.key, row]));
  const dragSource =
    state.draggedRowKey === null ? null : (byKey.get(state.draggedRowKey) ?? null);
  // The insertion-gap push belongs to the visible sibling sequence of the
  // target's parent, never to DOM neighbors. Hidden rows never take the gap.
  const pushByKey = new Map<string, (typeof RAIL_PUSH)[keyof typeof RAIL_PUSH]>();
  const siblingRows = new Map<string | null, RailRow[]>();
  for (const row of rows) {
    if (row.hidden || foldedAncestorOf(row, byKey, state.foldedKeys) !== null) {
      continue;
    }
    const siblings = siblingRows.get(row.parentKey) ?? [];
    siblings.push(row);
    siblingRows.set(row.parentKey, siblings);
  }
  const target = state.dropTarget;
  if (
    target?.allowed &&
    (target.zone === RAIL_DROP_ZONE.BEFORE || target.zone === RAIL_DROP_ZONE.AFTER)
  ) {
    const targetRow = byKey.get(target.rowKey);
    if (targetRow) {
      const siblings = siblingRows.get(targetRow.parentKey) ?? [];
      const index = siblings.findIndex(row => row.key === targetRow.key);
      const neighbor =
        siblings[index + (target.zone === RAIL_DROP_ZONE.BEFORE ? -1 : 1)];
      if (neighbor && neighbor.key !== state.draggedRowKey) {
        pushByKey.set(
          neighbor.key,
          target.zone === RAIL_DROP_ZONE.BEFORE ? RAIL_PUSH.BOTTOM : RAIL_PUSH.TOP,
        );
      }
    }
  }
  const result = new Map<string, RailRowState>();
  for (const row of rows) {
    const hiddenByAncestor = foldedAncestorOf(row, byKey, state.foldedKeys);
    const hidden = row.hidden || hiddenByAncestor !== null;
    const isDragSource = state.draggedRowKey === row.key;
    const isDropTarget = state.dropTarget?.rowKey === row.key;
    const panelHover = state.hoveredPanelOwnerKey !== null;
    const focused = state.focusedRowKey === row.key;
    const hovered = !panelHover && state.hoveredRowKey === row.key;
    const active = isDragSource || focused || hovered;
    const interaction: RailInteraction = hidden
      ? RAIL_INTERACTION.HIDDEN
      : isDragSource
        ? RAIL_INTERACTION.DRAG_SOURCE
        : isDropTarget
          ? state.dropTarget?.allowed
            ? RAIL_INTERACTION.DROP_VALID
            : RAIL_INTERACTION.DROP_INVALID
          : focused
            ? RAIL_INTERACTION.FOCUS
            : hovered
              ? RAIL_INTERACTION.HOVER
              : RAIL_INTERACTION.REST;
    const fold: RailFold = hidden
      ? RAIL_FOLD.HIDDEN
      : !row.foldable
        ? RAIL_FOLD.NONE
        : state.foldedKeys.has(row.key)
          ? RAIL_FOLD.COLLAPSED
          : RAIL_FOLD.EXPANDED;
    result.set(row.key, {
      key: row.key,
      interaction,
      grip:
        hidden || !row.draggable
          ? RAIL_OCCUPANT.ABSENT
          : active
            ? RAIL_OCCUPANT.SHOWN
            : RAIL_OCCUPANT.HIDDEN,
      tree: hidden ? RAIL_OCCUPANT.ABSENT : occupantFor(row.parentKey !== null, active),
      depth: row.depth,
      ancestorStems: ancestorStemsOf(row, byKey),
      isLastSibling: row.isLastSibling,
      fold,
      hiddenByAncestor,
      raised: state.openPanelOwners.includes(row.key),
      push: pushByKey.get(row.key) ?? null,
      dragFolded:
        dragSource?.kind === ROW_KIND.FOLDER && row.parentKey === dragSource.key,
      drop: hidden ? null : dropStateFor(row.key, state),
      panelFocusOwner: state.focusInsidePanelOwnerKey === row.key,
      capability: { draggable: row.draggable, foldable: row.foldable },
    });
  }
  return result;
};

/** Pure keyed diff used by the DOM adapter; unchanged rows are never rewritten. */
const changedRailRowKeys = (
  before: ReadonlyMap<string, RailRowState>,
  after: ReadonlyMap<string, RailRowState>,
): readonly string[] => {
  const keys = new Set([...before.keys(), ...after.keys()]);
  const changed: string[] = [];
  for (const key of keys) {
    const prev = before.get(key);
    const next = after.get(key);
    if (prev === next) continue;
    if (prev === undefined || next === undefined) {
      changed.push(key);
      continue;
    }
    if (
      prev.interaction !== next.interaction ||
      prev.grip !== next.grip ||
      prev.tree !== next.tree ||
      prev.depth !== next.depth ||
      prev.isLastSibling !== next.isLastSibling ||
      prev.fold !== next.fold ||
      prev.hiddenByAncestor !== next.hiddenByAncestor ||
      prev.raised !== next.raised ||
      prev.push !== next.push ||
      prev.dragFolded !== next.dragFolded ||
      prev.drop !== next.drop ||
      prev.panelFocusOwner !== next.panelFocusOwner ||
      prev.capability.draggable !== next.capability.draggable ||
      prev.capability.foldable !== next.capability.foldable ||
      prev.ancestorStems.length !== next.ancestorStems.length ||
      prev.ancestorStems.some((value, index) => value !== next.ancestorStems[index])
    ) {
      changed.push(key);
    }
  }
  return changed;
};

export type { RailEvent, RailInteractionState, RailRow, RailRowState };
export {
  changedRailRowKeys,
  createRailInteractionState,
  deriveRailRowStates,
  reduceRailInteraction,
};
