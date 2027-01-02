// control/LayerControl/ui/listPanel/cursor — roving cursor state and navigation primitives
// LayerControl UI — Roving cursor state + navigation primitives.
// Owns the activeIdx / FOCUSED-marker / ListCursor bookkeeping; both the list
// rebuild path (list.ts) and the keyboard handler (keyboard.ts) delegate here
// so they don't need to import each other.
import { owningRow } from "../context.js";
import type { LayerUi } from "../surface.js";
import { ROW_KIND, type RowKind } from "./railVocabulary.js";
import { type LayerRole, isFolderKind } from "#core/layer/index.js";
import { LIST_CURSOR_MODE, ListCursor } from "#ui/index.js";
import * as CONST from "#control/LayerControl/const.js";
import { readFolderFold, readRoleFold } from "#control/LayerControl/fold/index.js";

/** Ensure the shared ListCursor and re-apply ARIA / roving tabindex.
 *  setIndex, not adopt: callers that already painted FOCUSED (keyboard /
 *  restoreCursor) must keep it; only the pointer path adopts (strips). */
const syncListCursor = (ui: LayerUi): void => {
  // initTypesAndVisibility is on a timer and can fire after the panel is
  // torn down (unit tests, control remove) — do not touch a detached root.
  if (!ui.uiContainer?.isConnected) return;
  ui.listPanel.listCursor ??= new ListCursor({
    root: ui.uiContainer,
    itemSelector: `${CONST.SEL.LAYER_ITEM},${CONST.SEL.TOGGLE_ALL}`,
    activeClass: CONST.CLASSES.FOCUSED,
    mode: LIST_CURSOR_MODE.ROVING,
  });
  ui.listPanel.listCursor.refresh();
  ui.listPanel.listCursor.setIndex(ui.listPanel.activeIdx ?? -1);
};

/** Identity of the row the keyboard cursor points at, for re-homing after
 *  rows move or rebuild: a layer row by id, a toggle-all row by role. The
 *  kind tag is load-bearing — a layer may legally be named "overlay" or
 *  "base", the same strings the role headers carry, and a bare string
 *  would let a same-named header steal the re-home (the header sits ahead
 *  of the rows in every findIndex). */
type CursorRef =
  | { kind: typeof ROW_KIND.LAYER; id: string }
  | { kind: typeof ROW_KIND.FOLDER; role: string; key: string }
  | { kind: typeof ROW_KIND.ROLE; role: string }
  | null;

/** A ref that is actually pointing at something. */
type NonNullRef = Exclude<CursorRef, null>;

/** One matcher per ref kind: `refOf` constructs a ref and `rowByRef` reads it
 *  back through this same table, so construction and lookup cannot drift.
 *  Exhaustive by type: a new row kind without a matcher is a compile error. */
const REF_MATCHERS: Readonly<
  Record<
    Exclude<RowKind, typeof ROW_KIND.GROUP>,
    (el: HTMLElement, ref: NonNullRef) => boolean
  >
> = {
  [ROW_KIND.LAYER]: (el, ref) =>
    ref.kind === ROW_KIND.LAYER && el.getAttribute(CONST.DATA.LAYER_ID) === ref.id,
  [ROW_KIND.FOLDER]: (el, ref) =>
    ref.kind === ROW_KIND.FOLDER &&
    el.getAttribute(CONST.DATA.FOLDER_KEY) === ref.key &&
    el.getAttribute(CONST.DATA.ROLE) === ref.role,
  [ROW_KIND.ROLE]: (el, ref) =>
    ref.kind === ROW_KIND.ROLE &&
    el.getAttribute(CONST.DATA.ROLE) === ref.role &&
    !el.hasAttribute(CONST.DATA.FOLDER_KEY),
};

/** Read one row's cursor identity: layer rows key on data-layer-id,
 *  toggle-all rows on data-role — the two attributes never co-occur on a
 *  row. */
const refOf = (el: HTMLElement): CursorRef => {
  const id = el.getAttribute(CONST.DATA.LAYER_ID);
  if (id) return { kind: ROW_KIND.LAYER, id };
  const role = el.getAttribute(CONST.DATA.ROLE);
  if (!role) return null;
  // A folder row carries data-role too (it belongs to a role), so it needs its
  // own kind: without it the re-home resolved the folder to the role header —
  // the first element with that data-role — and clicking a folder row moved
  // the cursor onto the role row.
  const key = el.getAttribute(CONST.DATA.FOLDER_KEY);
  return key ? { kind: ROW_KIND.FOLDER, role, key } : { kind: ROW_KIND.ROLE, role };
};

/** The one row lookup all three re-home paths share — the rebuild-grade
 *  restore (`restoreCursor`), the incremental identity reconcile
 *  (`reconcileCursorByIdentity`) and the in-place fold repaint
 *  (`reconcileCursorAfterFold`): kind-keyed, so a layer named "overlay"
 *  never resolves to the overlay role header and back.
 *
 *  Linear over the panel rows on purpose: the row count is the visible
 *  panel (hundreds at most), a re-home runs only on a move/rebuild (not per
 *  frame), and a Map index would be a second cache to keep in sync with the
 *  DOM the rows own. Revisit if the row count or re-home frequency grows. */
const rowByRef = (items: HTMLElement[], ref: NonNullRef): number =>
  items.findIndex(el => {
    // One dispatch cast: the table row and the ref share the kind by
    // construction (the union's tag), which TypeScript cannot correlate.
    const matcher = REF_MATCHERS[ref.kind] as (
      el: HTMLElement,
      ref: NonNullRef,
    ) => boolean;
    return matcher(el, ref);
  });

const cursorRef = (ui: LayerUi): CursorRef => {
  if (ui.listPanel.activeIdx === null) return null;
  const el = getNavigableItems(ui)[ui.listPanel.activeIdx];
  return el ? refOf(el) : null;
};

/** True when a row is hidden by an ancestor fold — the same fact the renderer
 *  uses when it paints GROUP_FOLDED, read from the fold stores instead of the
 *  painted class. A painted class is a rendering artifact: it can be absent on
 *  a freshly rebuilt row or stale after a fold, while the fold facts are the
 *  single source. The role header itself stays visible (it is the way back to
 *  its members), and a folder header's own fold state never hides the header.
 */
const foldedAwayOf = (ui: LayerUi, el: HTMLElement): boolean => {
  const role = (el.getAttribute(CONST.DATA.LAYER_TYPE) ??
    el.getAttribute(CONST.DATA.ROLE)) as LayerRole | null;
  if (!role) return false;
  const isHeader = el.classList.contains(CONST.CLASSES.TOGGLE_ALL);
  const roleFolded = readRoleFold(ui.listPanel, role);
  if (!isHeader && roleFolded) return true;
  if (isHeader) return false;
  const id = el.getAttribute(CONST.DATA.LAYER_ID);
  if (!id || typeof ui.c.orderView !== "function") return false;
  for (const entry of ui.c.orderView().entries[role] ?? []) {
    if (
      "members" in entry &&
      isFolderKind(entry.kind) &&
      entry.members.some(member => member.id === id)
    ) {
      return readFolderFold(ui.listPanel, role, entry.key);
    }
  }
  return false;
};
/** Re-attach the cursor (marker + DOM focus) to the rebuilt row. A row hidden
 *  by folding is not focusable, so the cursor falls back to that role's
 *  toggle-all row. If the row is gone entirely, the cursor is cleared.
 *
 *  Rebuild-grade only: the rows were destroyed, so the cursor and DOM focus
 *  have nowhere to go but back onto a fresh element. The incremental
 *  counterpart is {@link reconcileCursorByIdentity}. */

const restoreCursor = (ui: LayerUi, ref: CursorRef): void => {
  if (ref === null) {
    ui.listPanel.activeIdx = null;
    return;
  }
  const items = getNavigableItems(ui);
  let index = rowByRef(items, ref);
  if (index !== -1 && foldedAwayOf(ui, items[index])) {
    // A layer row carries its role in data-layer-type; a folder row carries it
    // in data-role. Both fall back to the same role header.
    const role =
      items[index].getAttribute(CONST.DATA.LAYER_TYPE) ??
      items[index].getAttribute(CONST.DATA.ROLE);
    index = items.findIndex(
      el =>
        el.classList.contains(CONST.CLASSES.TOGGLE_ALL) &&
        el.getAttribute(CONST.DATA.ROLE) === role,
    );
  }
  if (index !== -1) setActiveItem(ui, index);
  else clearActiveItem(ui);
};

/** Re-home the cursor onto the row a captured identity names, after any
 *  mutation that can change the navigable sequence — a reorder, a late
 *  registration, a row removal. The elements — and any focused descendant
 *  (checkbox, ⋮ button, rename input, a panel control) — survive those
 *  mutations, so DOM focus is NOT taken or re-aimed; the ledger (`activeIdx`,
 *  the FOCUSED marker, `aria-selected`, the one roving tab stop) is repainted
 *  onto the row the identity resolves to. A row that left the panel clears
 *  the cursor and hands the tab stop to the first visible row — the roving
 *  contract ("exactly one row stop") never lapses. */
const reconcileCursorByIdentity = (ui: LayerUi, ref: CursorRef): void => {
  if (!ui.uiContainer?.isConnected) return;
  if (ref === null) {
    // No identity to re-home: a stale `activeIdx` must not survive, or the
    // roving tab stop lands on whatever row now sits at that index (the last
    // one, after the clamp) instead of the first row. Clearing the cursor is
    // also what resets the stop to row 0.
    clearActiveItem(ui);
    return;
  }
  const items = getNavigableItems(ui);
  const index = rowByRef(items, ref);
  if (index === -1) {
    clearActiveItem(ui);
    return;
  }
  // Marker and ledger first, then a refresh: a membership change between
  // capture and here may have repainted the marker onto whichever row now
  // sits at the old index, and the refresh is what repaints `aria-selected`
  // from the corrected index.
  moveActiveMarker(ui, items[index], items);
  ui.listPanel.listCursor?.refresh();
};

/** Get all keyboard-navigable rows: layer items and toggle-all rows, in DOM
 *  order.
 *
 *  Enumerates the row elements themselves, not their checkboxes. The old
 *  checkbox-first traversal silently dropped any row without a checkbox, so
 *  arrow-key navigation and Tab order could disagree about which rows exist.
 *  Rows are selected by class rather than `[tabindex]` because the inline
 *  rename input is also `tabindex=0` and is not a navigable row. */
const getNavigableItems = (ui: LayerUi): HTMLElement[] => {
  const container = ui.uiContainer;
  if (!container) return [];
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      `${CONST.SEL.LAYER_ITEM},${CONST.SEL.TOGGLE_ALL}`,
    ),
  );
};

/** Index of the nearest row in `step` direction that is not folded away,
 *  or -1 when the cursor would leave the list. Folded rows are display:none
 *  and not focusable, so a plain index + 1 / - 1 would strand the cursor
 *  on them. */

const findVisibleNeighbor = (
  ui: LayerUi,
  items: HTMLElement[],
  index: number,
  step: 1 | -1,
): number => {
  for (let i = index + step; i >= 0 && i < items.length; i += step) {
    if (!foldedAwayOf(ui, items[i])) return i;
  }
  return -1;
};

/** Get the currently focused layer item element. */

const getActiveLayerItem = (ui: LayerUi): HTMLElement | null => {
  if (ui.listPanel.activeIdx === null) return null;
  return getNavigableItems(ui)[ui.listPanel.activeIdx] ?? null;
};

/** Set the active item index and apply focus styling. */

const setActiveItem = (ui: LayerUi, index: number): void => {
  clearActiveItem(ui);
  const items = getNavigableItems(ui);
  if (index < 0 || index >= items.length) {
    ui.listPanel.activeIdx = null;
    return;
  }
  const item = items[index];
  moveActiveMarker(ui, item, items);
  item.focus();
};

/** Move the focus marker onto an item. The marker lives on the element as
 *  well as in activeIdx, so it must travel with the cursor — otherwise the
 *  row that was clicked before keeps the marker and reads as the active row.
 *  blurActiveItem() scans the DOM rather than following activeIdx, so a
 *  marker stranded on an old, rebuilt element is picked up too. Callers pass
 *  the item list they already hold rather than re-querying for indexOf. */

const moveActiveMarker = (
  ui: LayerUi,
  item: HTMLElement | null,
  items: HTMLElement[],
): void => {
  blurActiveItem(ui);
  // indexOf yields -1 for an item outside the list; normalize it to null so
  // activeIdx never holds an index getActiveLayerItem() would misread.
  const index = item ? items.indexOf(item) : -1;
  ui.listPanel.activeIdx = index === -1 ? null : index;
  item?.classList.add(CONST.CLASSES.FOCUSED);
  // Tab stop follows the cursor; setIndex does not touch FOCUSED.
  ui.listPanel.listCursor?.setIndex(ui.listPanel.activeIdx ?? -1);
};

/** Remove the focus marker from whichever item carries it.
 *  Scans the DOM instead of following activeIdx: a re-render rebuilds the
 *  item elements, leaving the marker on an old, now-detached node. */

const blurActiveItem = (ui: LayerUi): void => {
  ui.uiContainer
    ?.querySelector(`.${CONST.CLASSES.FOCUSED}`)
    ?.classList.remove(CONST.CLASSES.FOCUSED);
};

/** Clear the active item state. */

const clearActiveItem = (ui: LayerUi): void => {
  blurActiveItem(ui);
  // Focus can outlive the ledger: a row (or an in-row control) that keeps DOM
  // focus would be re-read by resolveActiveIdx() and resurrect the cursor the
  // caller just cleared. Blur only a row this panel owns.
  const focusedRow = owningRow(document.activeElement);
  if (focusedRow && ui.uiContainer?.contains(focusedRow)) {
    (document.activeElement as HTMLElement | null)?.blur();
  }
  ui.listPanel.activeIdx = null;
  ui.listPanel.listCursor?.setIndex(-1);
};

/** Index of the keyboard cursor from DOM focus, or the previous index.
 *  One ledger: focus on a row (or a child control) *is* the cursor. */

const resolveActiveIdx = (ui: LayerUi, items: HTMLElement[]): number | null => {
  const row = owningRow(document.activeElement);
  if (row) {
    const index = items.indexOf(row);
    if (index !== -1) {
      ui.listPanel.activeIdx = index;
      return index;
    }
  }
  return ui.listPanel.activeIdx;
};

/** Align the cursor marker with whichever row resolveActiveIdx() names.
 *  Keep the existing cursor when resolve cannot name a new row. */

const syncActiveItem = (ui: LayerUi): void => {
  const items = getNavigableItems(ui);
  const index = resolveActiveIdx(ui, items);
  if (index === null) return;
  moveActiveMarker(ui, items[index], items);
  ui.listPanel.listCursor?.setIndex(index);
};

/** Reconcile the cursor after an in-place fold repaint. Every row survives,
 *  so DOM focus is left where it is; only a cursor the fold just hid re-homes
 *  to that role's toggle-all row, exactly as the rebuild-grade
 *  {@link restoreCursor} does. */
const reconcileCursorAfterFold = (ui: LayerUi, ref: CursorRef): void => {
  if (!ui.uiContainer?.isConnected) return;
  const items = getNavigableItems(ui);
  const index = ref === null ? -1 : rowByRef(items, ref);
  if (index !== -1 && foldedAwayOf(ui, items[index])) {
    restoreCursor(ui, ref);
    return;
  }
  reconcileCursorByIdentity(ui, ref);
};

export {
  syncListCursor,
  cursorRef,
  reconcileCursorAfterFold,
  restoreCursor,
  reconcileCursorByIdentity,
  getNavigableItems,
  findVisibleNeighbor,
  getActiveLayerItem,
  setActiveItem,
  moveActiveMarker,
  blurActiveItem,
  clearActiveItem,
  resolveActiveIdx,
  syncActiveItem,
};
export type { CursorRef };
