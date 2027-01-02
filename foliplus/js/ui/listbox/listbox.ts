// ui/listbox/listbox — the ONE listbox engine behind every self-built dropdown.
//
// The shared select replacement (ui/listbox/dropdown) and the scheme picker
// (ui/scheme/schemePicker) grew up as two parallel implementations that shared
// only their ARIA contract text. Each bug needed the same fix twice (#832's
// wheel fix, #824's disabled affordance), and the divergence was a *conscious*
// decision (see schemePicker's note at :199-222): element <div> vs <button>,
// disabled aria-disabled vs native disabled, data key data-scheme-name vs
// data-value, selected class foliplus-is-active vs foliplus-is-selected, click
// wiring, and a consumer-drawn trigger vs a module-owned label button.
//
// This module owns ALL of that mechanism once — row rendering skeleton, the
// ARIA listbox contract, keyboard walk, positioning/flip/clamp, portal mount +
// surface re-seat, wheel containment, focus restore, teardown — and the six
// *shape* differences drop to explicit config in one file, covered by one set
// of contract tests. A bug fix now lands in exactly one place.
//
// The engine does NOT own the value model or the trigger's appearance. The
// consumer owns those (dropdown bridges a native select; the picker draws a
// color bar); the engine owns the listbox the trigger opens.
//
// The shape slots are fixed and documented here so they never become a second
// divergence source: each has a contract-test case on both sides.
import { KEY } from "../key.js";
import { placeSurface } from "../placement/adapter.js";
import { type DropdownSurface, SIDE } from "../type.js";
import {
  applyOptionRowA11y,
  applyTriggerA11y,
  nextOptionId,
  paintOptionRowSelected,
} from "./optionRow.js";
import { ensureActiveVisible } from "./scrollIntoView.js";
import { dom } from "#platform/dom.js";
import {
  type Floating,
  bindFloatingGestures,
  mountFloating,
} from "#platform/floating.js";
import { clamp } from "#platform/math.js";
import { registerPortalRoot } from "#platform/portalRoot.js";
import { throttleRaf } from "#platform/throttle.js";

/** One option row, mirroring the native <option> fields the panels already use. */
interface ListboxItem {
  value: string;
  label: string;
  isDisabled?: boolean;
  /** Native tooltip, mirroring SelectOption.title. */
  title?: string;
  /** Fallback tooltip for a disabled option that carries no title. */
  disabledHint?: string;
}

/**
 * The six explicit shape slots. Each one is a point where the two historical
 * builders deliberately diverged; folding them into engine config (instead of
 * merging the behavior) keeps S-A/S-B behavior-equivalent so existing tests
 * stay untouched. Every slot is covered by a contract-test case on both shapes.
 */
type ListboxRowShape = {
  /** dropdown/menu rows are <button>; picker rows are <div> (behavior-equivalent). */
  rowTag: "button" | "div";
  /** data-value (dropdown) vs data-scheme-name (picker). */
  dataKey: "data-value" | "data-scheme-name";
  /** foliplus-is-selected (dropdown) vs foliplus-is-active (picker). */
  selectedClass: string;
  /** native disabled (dropdown, skips tab order) vs aria-disabled (picker, still focusable). */
  disabledAttr: "disabled" | "aria-disabled";
  /** Trigger-side aria-activedescendant management: the picker tracks the
   *  focused row on the trigger; the dropdown does not (its trigger is a
   *  button that keeps its own focus, and the list rows are tabindex=-1). */
  activedescendant: "trigger" | "none";
  /** Row content: default is the label text; the picker draws a color block. */
  renderRow?: (
    item: ListboxItem,
    ctx: { isSelected: boolean; index: number },
  ) => HTMLElement;
};

/** The popup-host contract: where an open popup mounts and how it hears that
 *  the covering surface changed. Consumers pass platform/fullscreen's
 *  dropdownSurface(scope); builders that create listboxes on a consumer's
 *  behalf (ui/rampForm, ui/label/labelControl) forward it untouched. */
/**
 * Dismiss ownership: the per-map overlay registry. The engine builds the entry
 * for its open list and never installs a document/window listener of its own,
 * so there is exactly one Escape / outside-press dispatcher on the page and a
 * stacked popup closes one layer at a time.
 */
/** The overlay entry the listbox engine fills in when the consumer hands it a
 *  registry register. The engine lives in ui and cannot import core, so the
 *  entry shape is structural (a plain object the registry accepts) and the
 *  register function is injected by the consumer (core/control has the map). */
interface RegistryOverlayEntry {
  id: string;
  isOpen(): boolean;
  close(opts: { restoreFocus: boolean }): void | boolean;
  panels(): Element[];
  dismissOn: "mousedown" | "click";
  pressPriority: number;
  escapeRank?: number;
}

type ListboxDismiss = {
  /** Register a floating surface with the per-map overlay registry.
   *  Returns its unregister (called on close). */
  register(entry: RegistryOverlayEntry): () => void;
  /** Stable identity for the Escape order / duplicate rejection. */
  id: string;
  /** Escape + press rank: higher = closer to the top. */
  rank: number;
  /** Which press event dismisses the open list. The registry evaluates every
   *  outside press on the capture phase, so a control's own stopPropagation
   *  cannot hide it; the choice below is only which event (mousedown vs click)
   *  counts — the row panels default to mousedown, the picker to click. */
  dismissOn?: "mousedown" | "click";
};

/** CSS classes the engine toggles. The consumer supplies them so the engine
 *  never hardcodes another module's stylesheet contract. */
interface ListboxClasses {
  /** The list element (e.g. foliplus-dropdown-list). */
  list: string;
  /** Each row (e.g. foliplus-dropdown-option). */
  row: string;
  /** Optional label span inside a row. */
  rowLabel?: string;
  /** Added to the list while it is portalled. */
  portal: string;
  /** Added to the list when it flips above the trigger. */
  up: string;
  /** Toggled on the trigger while the list is open. */
  open: string;
}

interface ListboxSpec {
  /** The trigger the engine toggles. Consumer-owned (button or color bar). */
  trigger: HTMLElement;
  /** Current items, re-read on every open/refresh (panels rebuild their lists). */
  items: () => readonly ListboxItem[];
  /** Current selected values, re-read for row state. */
  selected: () => readonly string[];
  isMultiple?: boolean;
  shape: ListboxRowShape;
  classes: ListboxClasses;
  /** Stable id for the list element, when the consumer already owns an id
   *  namespace (the dropdown keeps its historical ids for tests and a11y
   *  wiring). Default: the engine's generated id. */
  id?: string;
  surface?: DropdownSurface;
  /** The dismissal contract: the consumer injects the per-map overlay
   *  registry's register, keeping the boundary that ui never imports core.
   *  The engine never listens on document/window itself — the registry's single
   *  dispatcher owns outside-press, Escape and focus return. */
  dismiss: ListboxDismiss;
  /** Called at the very start of open(), before rows are rendered, so the
   *  consumer can re-read its value/items from a source that may have changed
   *  since the last open (a bridged select's options are rebuilt whenever the
   *  panel changes). */
  onBeforeOpen?: () => void;
  /** Called on open (after items refresh) and after every row activation, so
   *  the consumer re-renders its trigger (label text / color bar). */
  renderTrigger?: () => void;
  /** Row activated by click or Enter/Space. The consumer mutates its value
   *  model and fires its change callback; the engine decides close vs stay
   *  open (single closes, multiple stays) and refreshes the row state. */
  onRowActivate: (index: number) => void;
  onToggle?: (isOpen: boolean, list: HTMLElement | null) => void;
  /** Positioning strategy. "auto" (default) is the shared dropdown rule
   *  (max-content width, room-based clamp, flip by a two-row minimum). "fixed"
   *  fixes the popup to the trigger width with an 8px viewport edge clamp and
   *  flips by the full popup height (the scheme picker's historical rule).
   *  Both are strategy parameters of one kernel call (computePlacement:
   *  width / minRoom / edgeGap), not two implementations. */
  place?: "auto" | "fixed";
  /** Focus a row on open. The picker lands on the selected row (fallback row
   *  0); the dropdown focuses nothing (its rows are reached by keyboard). */
  focusOnOpen?: "first" | "last" | "selected";
  /** Called after every position pass (portal) or after the inline mount —
   *  the consumer publishes a measured lane (scrollbar width) here. */
  onPosition?: () => void;
  /** Inline mount: append into the trigger's parent instead of portalling to
   *  the surface, no fixed coordinates / portal class / surface listeners.
   *  CSS anchors the list. Default false (the dropdown always portals). */
  isInline?: boolean;
  /** Inline mount host. Default: trigger.parentElement ?? trigger. */
  inlineHost?: () => HTMLElement;
  /** Trigger keyboard mode. "open" (default): Arrow opens and focuses the list;
   *  Enter/Space is left to the trigger (a <button> fires its own click).
   *  "cycle": Arrow cycles the selection without opening, Enter/Space open. */
  triggerKeys?: "open" | "cycle";
  /** stopPropagation on a trigger click. The picker's trigger sits inside a
   *  panel whose own handlers must not see the press. */
  stopTriggerClick?: boolean;
  /** Detach the closed list from the DOM instead of parking it in the
   *  trigger's wrapper. The dropdown parks its hidden list in the wrapper
   *  (a closed control keeps its DOM shape); the picker detaches it, which
   *  is what keeps the closed list out of the owning panel — a detached
   *  node is not inside any overlay. Default false (park in wrapper). */
  detachOnClose?: boolean;
}

interface Listbox {
  getList(): HTMLElement | null;
  isOpen(): boolean;
  open(): void;
  close(opts?: { restoreFocus?: boolean }): void;
  toggle(): void;
  /** Re-render rows from a fresh items()/selected() read; re-pins while open. */
  refresh(): void;
  destroy(): void;
}

/** Vertical gap kept between the popup and the viewport edge. */
const POPUP_EDGE_GAP = 8;
/** Gap between the trigger and the popup, matching --foliplus-menu-gap. */
const POPUP_GAP = 4;
/** Rows the popup shows before it scrolls internally. */
const MAX_VISIBLE_ROWS = 8;
/** A popup with less room than this below flips above the trigger. */
const MIN_ROWS_BELOW = 2;

/** Generated element-id prefix for the engine's list element. Owned here so
 *  the generated-id guard pins one spelling; it is an id prefix, not a class. */
const LISTBOX_ID_PREFIX = "foliplus-listbox";

let idCounter = 0;
const nextListId = (): string => `${LISTBOX_ID_PREFIX}-${String(++idCounter)}`;

interface InternalState {
  trigger: HTMLElement;
  list: HTMLElement;
  rowEls: HTMLElement[];
  spec: ListboxSpec;
  isOpen: boolean;
  isDestroyed: boolean;
  mountCleanup: (() => void)[];
  /** The mounted floating layer (portal mount/re-pin/re-seat/wheel). */
  floating: Floating | null;
}

/** Open popups, newest last. One at a time: two portalled lists on <body>
 *  would stack z-index on each other and orphan the older node. */
const openStates: InternalState[] = [];

const isItemDisabled = (item: ListboxItem | undefined): boolean => !!item?.isDisabled;

const isEnabled = (state: InternalState, index: number): boolean =>
  !isItemDisabled(state.spec.items()[index]);

/** The first enabled row from `index`, walking in `step` direction and
 *  wrapping. -1 when every row is disabled (the cursor then stays put). */
const enabledFrom = (state: InternalState, index: number, step: 1 | -1): number => {
  const items = state.spec.items();
  const total = items.length;
  for (let offset = 0; offset < total; offset++) {
    const at = (((index + offset * step) % total) + total) % total;
    if (isEnabled(state, at)) return at;
  }
  return -1;
};

/** Home/End land on the first/last row that can actually be picked. A native
 *  select skips disabled options for those keys, and so must this listbox. */
const focusEdge = (state: InternalState, edge: "start" | "end"): void => {
  const items = state.spec.items();
  const total = items.length;
  for (let offset = 0; offset < total; offset++) {
    const index = edge === "start" ? offset : total - 1 - offset;
    if (isEnabled(state, index)) {
      focusOption(state, index);
      return;
    }
  }
};

/** Index of the focused row, or -1 when focus is still on the trigger. */
const focusedIndex = (state: InternalState): number =>
  state.rowEls.findIndex(row => row === document.activeElement);

/** Move by `delta` rows, skipping disabled entries and wrapping around so the
 *  keyboard never parks on a row that cannot be picked. */
const stepFocus = (state: InternalState, delta: number): void => {
  const total = state.rowEls.length;
  if (total === 0) return;
  const start = focusedIndex(state);
  let index = start === -1 ? (delta > 0 ? -1 : 0) : start;
  for (let step = 0; step < total; step++) {
    index = (index + delta + total) % total;
    if (isEnabled(state, index)) {
      focusOption(state, index);
      return;
    }
  }
};

const focusOption = (state: InternalState, index: number): void => {
  const option = state.rowEls[index];
  if (!option) return;
  option.focus();
  // A clamped popup scrolls internally; keep the focused row visible.
  ensureActiveVisible(option);
  // The picker tracks the focused row on the trigger; the dropdown does not.
  if (state.spec.shape.activedescendant === "trigger") {
    // buildRow assigns a stable id to every row of the trigger shape, so the
    // id is an engine invariant here — no need to re-check it.
    state.trigger.setAttribute("aria-activedescendant", option.id);
  }
};

/** Build one row per the shape. The ARIA trio comes from the shared helper;
 *  the data key, disabled semantics and selected class come from the shape. */
const buildRow = (
  state: InternalState,
  item: ListboxItem,
  index: number,
): HTMLElement => {
  const { shape, classes } = state.spec;
  const isSelected = state.spec.selected().includes(item.value);
  const attrs: Record<string, string | undefined> = {
    class: classes.row,
    [shape.dataKey]: item.value,
  };
  if (shape.rowTag === "button") attrs.type = "button";
  if (item.title) attrs.title = item.title;
  else if (item.isDisabled && item.disabledHint) attrs.title = item.disabledHint;
  if (shape.disabledAttr === "disabled" && item.isDisabled) {
    attrs.disabled = "";
  } else if (shape.disabledAttr === "aria-disabled" && item.isDisabled) {
    attrs["aria-disabled"] = "true";
  }
  // The picker shape tracks the focused row on the trigger via
  // aria-activedescendant, so its rows need stable ids to reference.
  if (shape.activedescendant === "trigger") attrs.id = nextOptionId("listbox-row");
  const row = dom.el(shape.rowTag, attrs) as HTMLElement;
  applyOptionRowA11y({ element: row, isSelected, id: attrs.id });
  row.classList.toggle(shape.selectedClass, isSelected);
  // The trigger shape tracks the focused row via aria-activedescendant. A
  // click (or a programmatic .focus()) focuses a row directly, bypassing
  // focusOption, so the engine listens for the row's own focus event and
  // re-publishes it. The guard re-checks the active element: a focus event
  // queued after focus already left the list must not claim it is on the row.
  if (shape.activedescendant === "trigger") {
    row.addEventListener("focus", () => {
      if (document.activeElement === row) {
        state.trigger.setAttribute("aria-activedescendant", row.id);
      }
    });
  }
  const content = shape.renderRow
    ? shape.renderRow(item, { isSelected, index })
    : dom.el("span", classes.rowLabel ? { class: classes.rowLabel } : null, item.label);
  row.appendChild(content);
  return row;
};

/** Re-render every row from a fresh items()/selected() read. */
const renderRows = (state: InternalState): void => {
  const items = state.spec.items();
  state.list.textContent = "";
  state.rowEls = items.map((item, index) => {
    const row = buildRow(state, item, index);
    row.addEventListener("click", () => {
      if (isItemDisabled(item)) return;
      state.spec.onRowActivate(index);
      // Multiple mode keeps the list open and refreshes the toggled row.
      if (state.spec.isMultiple) {
        const selectedNow = state.spec.selected().includes(item.value);
        paintOptionRowSelected(row, selectedNow);
        row.classList.toggle(state.spec.shape.selectedClass, selectedNow);
      } else {
        close(state, { restoreFocus: true });
      }
    });
    return row;
  });
  state.list.append(...state.rowEls);
};

/** Pin the popup to the trigger in viewport coordinates. The flip verdict,
 *  the vertical clamp, the edge gap and the max-height all come from the
 *  shared placement adapter (placeSurface); the two historical rules are
 *  parameters, not a second implementation:
 *    - "auto" (the dropdown rule) flips above only when the below strip
 *      cannot hold the two-row minimum;
 *    - "fixed" (the scheme picker rule) flips above when the below strip
 *      cannot hold the whole popup.
 *  The adapter also resolves the horizontal edge clamp. What stays here is the
 *  width preference (grow to the content, never below the trigger width, cap
 *  at the owning cell); it is handed to the adapter so the box is positioned
 *  against the width it actually renders — a horizontal policy, not a second
 *  flip/clamp.
 *
 *  classList.add/remove throw on an empty token; the scheme picker's up
 *  slot is deliberately empty (its stylesheet keys nothing off the flipped
 *  class). Skip empty strings. */
const classAdd = (el: HTMLElement, cls: string): void => {
  if (cls) el.classList.add(cls);
};
const classRemove = (el: HTMLElement, cls: string): void => {
  if (cls) el.classList.remove(cls);
};
const positionList = (state: InternalState): void => {
  const list = state.list;
  const fixed = state.spec.place === "fixed";
  // Read phase one: the anchor and the owning cell are outside the list, so
  // their boxes are independent of every style write below. Reading them here
  // keeps all list-dependent reads in one later batch.
  const rect = state.trigger.getBoundingClientRect();
  const cell = state.trigger.parentElement?.parentElement ?? null;
  const cellRight = cell?.getBoundingClientRect().right ?? null;

  // Write phase: clear the height cap/up class and put the list in its measured
  // shape BEFORE any list-dependent read. The old order interleaved writes with
  // per-row offsetHeight reads, forcing a synchronous layout for every row.
  list.style.maxHeight = "";
  classRemove(list, state.spec.classes.up);
  list.style.position = "fixed";
  // CSS gives in-flow mounts the gap via margin-top; a fixed (portalled) mount
  // expresses the same gap via its offset, so the margin must be zeroed or the
  // two stack and every real scheme dropdown sits 4px low (P2-1).
  list.style.marginTop = "0px";
  // placement-adapter: clears the in-flow right anchor for a fixed portal.
  list.style.right = "auto";
  list.style.width = "max-content";

  // Single concentrated read pass: two boxes of the SAME layout snapshot and a
  // bounded pair of row measurements. Every menu row uses one shared height
  // recipe (--foliplus-menu-row-height), so the first and last row bound the value
  // the old full-map Math.max found without an O(N) walk.
  const natural = list.getBoundingClientRect().height;
  const contentWidth = list.getBoundingClientRect().width;
  const firstRow = state.rowEls[0];
  const lastRow = state.rowEls[state.rowEls.length - 1];
  const rowHeight = Math.max(
    24,
    firstRow?.offsetHeight ?? 0,
    lastRow?.offsetHeight ?? 0,
  );
  const desired = Math.min(natural, rowHeight * MAX_VISIBLE_ROWS);
  const room = cellRight === null ? rect.width : cellRight - rect.left;

  // The auto shape's width preference: grow to the content, never below the
  // trigger width, never past the owning cell. It is resolved before the
  // kernel so the horizontal placement uses the width that actually renders;
  // the fixed shape takes the anchor width instead.
  const boxWidth = fixed ? "anchor" : clamp(room, rect.width, contentWidth);

  // Flip verdict, vertical clamp, edge gap, width and height cap: one adapter
  // call. The two shapes differ only in the flip threshold (minRoom), the width
  // they hand in, and the bottom anchor the portal has always used when it
  // flips above.
  const placement = placeSurface(list, {
    anchor: rect,
    size: { width: contentWidth, height: desired },
    gap: POPUP_GAP,
    edgeGap: POPUP_EDGE_GAP,
    width: boxWidth,
    // Both shapes always keep at least one row on screen.
    minRows: 1,
    rowHeight,
    align: "left",
    // "auto": two visible rows are enough to open downward. "fixed": the whole
    // popup must fit below or it flips (the picker's historical rule).
    minRoom: fixed ? desired : Math.min(desired, rowHeight * MIN_ROWS_BELOW),
    isBottomWhenAbove: !fixed,
    onSide: side => {
      if (side === SIDE.ABOVE) classAdd(list, state.spec.classes.up);
    },
  });

  list.style.width = `${String(placement.maxWidth)}px`;
  list.classList.add(state.spec.classes.portal);
  if (placement.maxHeight < natural) {
    list.style.maxHeight = `${String(Math.round(placement.maxHeight))}px`;
  }
  state.spec.onPosition?.();
};
const close = (state: InternalState, opts?: { restoreFocus?: boolean }): void => {
  const wasOpen = state.isOpen;
  state.isOpen = false;
  const openIndex = openStates.indexOf(state);
  if (openIndex >= 0) openStates.splice(openIndex, 1);
  state.list.hidden = true;
  classRemove(state.list, state.spec.classes.up);
  classRemove(state.list, state.spec.classes.portal);
  state.list.style.maxHeight = "";
  state.trigger.classList.remove(state.spec.classes.open);
  applyTriggerA11y({ element: state.trigger, isExpanded: false });
  state.trigger.removeAttribute("aria-activedescendant");
  state.floating?.dispose();
  state.floating = null;
  state.mountCleanup.forEach(fn => fn());
  state.mountCleanup = [];
  // The popup goes back into the wrapper when it is closed: the open state is
  // the only one that has to escape the panel's clip box.
  if (state.spec.detachOnClose) {
    state.list.remove();
  } else {
    const wrapper = state.spec.isInline
      ? (state.spec.inlineHost?.() ?? state.trigger.parentElement ?? state.trigger)
      : state.trigger.parentElement;
    if (wrapper && state.list.parentElement !== wrapper) wrapper.append(state.list);
  }
  if (wasOpen && opts?.restoreFocus !== false) state.trigger.focus();
  if (wasOpen) state.spec.onToggle?.(false, null);
};

const open = (state: InternalState): void => {
  if (state.isDestroyed || state.isOpen) return;
  for (const other of [...openStates]) {
    // openStates only ever contains open states (close() splices the state out),
    // so the other's isOpen flag is redundant here.
    close(other, { restoreFocus: false });
  }
  openStates.push(state);
  state.spec.onBeforeOpen?.();
  renderRows(state);
  state.spec.renderTrigger?.();
  // Mount on the portal host *before* unhiding so the first measurement has a
  // laid-out box to read (a detached list reports 0×0). Inline mode stays in
  // the trigger's parent — CSS anchors it, no fixed coordinates.
  if (state.spec.isInline) {
    const host =
      state.spec.inlineHost?.() ?? state.trigger.parentElement ?? state.trigger;
    if (state.list.parentElement !== host) host.appendChild(state.list);
    state.list.hidden = false;
    state.isOpen = true;
    state.trigger.classList.add(state.spec.classes.open);
    applyTriggerA11y({ element: state.trigger, isExpanded: true });
    state.spec.onPosition?.();
  } else {
    state.floating = mountFloating({
      root: state.list,
      anchor: state.trigger,
      position: () => positionList(state),
      surface: state.spec.surface,
      registerPortalRoot,
    });
    state.list.hidden = false;
    state.isOpen = true;
    state.trigger.classList.add(state.spec.classes.open);
    applyTriggerA11y({ element: state.trigger, isExpanded: true });
    positionList(state);
  }

  if (!state.spec.isInline) {
    // The overlay registry owns outside-press + Escape + focus return. The
    // engine registers a floating surface for the open list (rank above its
    // host panel) so a stacked popup closes one layer at a time, and the
    // registry's single dispatcher never competes with a second keydown.
    // The consumer injects register (core/control has the map); the engine
    // only builds the entry, keeping the boundary that ui never imports core.
    // Every portalled listbox is registered — there is no local variant: a
    // popup that the registry cannot see is a popup whose Escape reaches the
    // host panel and whose outside press never closes it.
    const wrapper = state.trigger.parentElement;
    state.mountCleanup.push(
      state.spec.dismiss.register({
        id: state.spec.dismiss.id,
        isOpen: () => state.isOpen,
        // The portalled list is not inside the trigger's wrapper, so the
        // containment is wrapper + list.
        panels: () => (wrapper?.isConnected ? [wrapper, state.list] : [state.list]),
        close: opts => close(state, opts),
        dismissOn: state.spec.dismiss.dismissOn ?? "mousedown",
        pressPriority: state.spec.dismiss.rank,
        escapeRank: state.spec.dismiss.rank,
      }),
    );

    // The trigger is the popup's width source and can resize without a window
    // resize (a panel gaining/losing a layout scrollbar lane moves every control
    // inside it by that lane). Follow the trigger, coalesced per frame.
    const followTrigger = throttleRaf(() => {
      if (state.isOpen && !state.spec.isInline) positionList(state);
    });
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(followTrigger);
      observer.observe(state.trigger);
      state.mountCleanup.push(() => {
        observer.disconnect();
        followTrigger.cancel();
      });
    }
  }

  // Focus the requested row now that the list is in the DOM and all listeners
  // are installed (the picker lands on the selected row; the dropdown focuses
  // nothing). Doing this before the toggle callback lets the consumer read the
  // focused row.
  if (state.spec.focusOnOpen && state.rowEls.length > 0) {
    let index = 0;
    if (state.spec.focusOnOpen === "selected") {
      const selected = state.spec.selected();
      const found = state.rowEls.findIndex((row, i) =>
        selected.includes(state.spec.items()[i]?.value ?? ""),
      );
      index = found >= 0 ? found : 0;
    } else if (state.spec.focusOnOpen === "last") {
      index = state.rowEls.length - 1;
    }
    const target = enabledFrom(
      state,
      index,
      state.spec.focusOnOpen === "last" ? -1 : 1,
    );
    if (target >= 0) focusOption(state, target);
  }

  state.spec.onToggle?.(true, state.list);
};

const onListKeyDown = (state: InternalState, event: KeyboardEvent): void => {
  const key = event.key;
  if (key === KEY.ARROW_DOWN || key === KEY.ARROW_UP) {
    event.preventDefault();
    event.stopPropagation();
    stepFocus(state, key === KEY.ARROW_DOWN ? 1 : -1);
    return;
  }
  if (key === KEY.HOME || key === KEY.END) {
    event.preventDefault();
    event.stopPropagation();
    focusEdge(state, key === KEY.HOME ? "start" : "end");
    return;
  }
  if (key === KEY.SPACE || key === KEY.ENTER) {
    event.preventDefault();
    event.stopPropagation();
    const index = focusedIndex(state);
    if (index >= 0) {
      const item = state.spec.items()[index];
      if (!isItemDisabled(item)) {
        state.spec.onRowActivate(index);
        if (state.spec.isMultiple) {
          const selectedNow = state.spec.selected().includes(item.value);
          // index comes from rowEls.findIndex(activeElement) above, so the row
          // exists; no second existence check (it would be an unreachable
          // branch) and both paints use the shared option-row owner.
          const row = state.rowEls[index];
          paintOptionRowSelected(row, selectedNow);
          row.classList.toggle(state.spec.shape.selectedClass, selectedNow);
        } else {
          close(state, { restoreFocus: true });
        }
      }
    }
    return;
  }
  if (key === KEY.TAB) {
    // Returning focus to the trigger is what lets the browser's own Tab
    // movement continue from the control instead of from the row that is
    // about to be hidden. No preventDefault.
    close(state, { restoreFocus: true });
  }
};

const onTriggerKeyDown = (state: InternalState, event: KeyboardEvent): void => {
  const key = event.key;
  if (key === KEY.ARROW_DOWN || key === KEY.ARROW_UP) {
    event.preventDefault();
    event.stopPropagation();
    if (state.isOpen) {
      if (state.spec.triggerKeys === "cycle") return;
      stepFocus(state, key === KEY.ARROW_DOWN ? 1 : -1);
      return;
    }
    if (state.spec.triggerKeys === "cycle") {
      // The picker cycles the selection without opening, never wrapping:
      // ArrowDown stops at the last enabled scheme, ArrowUp at the first.
      const items = state.spec.items();
      const selected = state.spec.selected();
      const current = items.findIndex(item => selected.includes(item.value));
      if (current < 0) return;
      const step = key === KEY.ARROW_DOWN ? 1 : -1;
      let index = -1;
      for (let at = current + step; at >= 0 && at < items.length; at += step) {
        if (isEnabled(state, at)) {
          index = at;
          break;
        }
      }
      if (index >= 0 && index !== current) state.spec.onRowActivate(index);
      return;
    }
    const items = state.spec.items();
    open(state);
    if (state.rowEls.length > 0) {
      const from = key === KEY.ARROW_DOWN ? 0 : Math.max(0, items.length - 1);
      const index = enabledFrom(state, from, key === KEY.ARROW_DOWN ? 1 : -1);
      if (index >= 0) focusOption(state, index);
    }
    return;
  }
  if ((key === KEY.ENTER || key === KEY.SPACE) && state.spec.triggerKeys === "cycle") {
    event.preventDefault();
    event.stopPropagation();
    open(state);
    return;
  }
  if ((key === KEY.HOME || key === KEY.END) && state.isOpen) {
    event.preventDefault();
    event.stopPropagation();
    focusEdge(state, key === KEY.HOME ? "start" : "end");
  }
};

const createListbox = (spec: ListboxSpec): Listbox => {
  const listId = spec.id ?? nextListId();
  const list = dom.el("div", {
    id: listId,
    class: spec.classes.list,
    role: "listbox",
    ...(spec.isMultiple ? { "aria-multiselectable": "true" } : {}),
  }) as HTMLElement;
  list.hidden = true;
  // Gesture containment: the popup must never pan or zoom the map beneath it.
  // Non-inline mode is covered automatically by mountFloating (the unified
  // entry); inline mode mounts inside the trigger's parent (CSS-anchored, no
  // portal) so it binds here via the unified bindFloatingGestures entry.
  // Either way one entry point — no caller remembers a raw touch/wheel bind.
  if (spec.isInline) bindFloatingGestures(list);
  applyTriggerA11y({ element: spec.trigger, listId, isExpanded: false });

  const state: InternalState = {
    trigger: spec.trigger,
    list,
    rowEls: [],
    spec,
    isOpen: false,
    isDestroyed: false,
    mountCleanup: [],
    floating: null,
  };

  const onTriggerClick = (event: MouseEvent): void => {
    // destroy() removes this listener before setting state.isDestroyed, so the
    // isDestroyed flag can never be observed here — the guard would be dead.
    // The picker's trigger sits inside a panel whose own handlers must not
    // see the press, so it stops propagation before toggling.
    if (spec.stopTriggerClick) event.stopPropagation();
    if (state.isOpen) close(state, { restoreFocus: false });
    else open(state);
  };
  const onTriggerKey = (event: KeyboardEvent): void => onTriggerKeyDown(state, event);
  const onListKey = (event: KeyboardEvent): void => onListKeyDown(state, event);
  spec.trigger.addEventListener("click", onTriggerClick);
  spec.trigger.addEventListener("keydown", onTriggerKey);
  list.addEventListener("keydown", onListKey);

  const listbox: Listbox = {
    getList: () => (state.isDestroyed ? null : state.list),
    isOpen: () => state.isOpen,
    open() {
      if (state.isDestroyed) return;
      open(state);
    },
    close(closeOptions) {
      if (state.isDestroyed) return;
      close(state, closeOptions);
    },
    toggle() {
      if (state.isDestroyed) return;
      if (state.isOpen) close(state, { restoreFocus: false });
      else open(state);
    },
    refresh() {
      if (state.isDestroyed) return;
      if (!state.isOpen) return;
      // Rebuilding the rows detaches the focused row and leaves the trigger's
      // aria-activedescendant pointing at a detached id. Capture the focused
      // row before the rebuild, then restore focus to its replacement (same
      // value first, then the same index, then the next enabled row) and let
      // focusOption republish the activedescendant. When no row survives, the
      // stale attribute is cleared instead of dangling.
      const focused = focusedIndex(state);
      const focusedValue =
        focused >= 0 ? state.spec.items()[focused]?.value : undefined;
      renderRows(state);
      // Inline mounts are CSS-anchored: positionList writes fixed/portal
      // coordinates, which would pin an inline list to the viewport forever.
      // They publish their own measurement through onPosition instead.
      if (state.spec.isInline) state.spec.onPosition?.();
      else positionList(state);
      if (focused >= 0) {
        let index = -1;
        if (focusedValue !== undefined) {
          const found = state.spec
            .items()
            .findIndex(item => item.value === focusedValue);
          if (found >= 0 && isEnabled(state, found)) index = found;
        }
        if (index < 0) {
          const from = Math.min(focused, state.spec.items().length - 1);
          if (from >= 0) index = enabledFrom(state, from, 1);
        }
        if (index >= 0) focusOption(state, index);
        else if (state.spec.shape.activedescendant === "trigger") {
          state.trigger.removeAttribute("aria-activedescendant");
        }
      } else if (state.spec.shape.activedescendant === "trigger") {
        // Focus stayed on the trigger: drop an activedescendant whose row no
        // longer exists in the rebuilt list.
        const active = state.trigger.getAttribute("aria-activedescendant");
        if (active && !state.rowEls.some(row => row.id === active)) {
          state.trigger.removeAttribute("aria-activedescendant");
        }
      }
    },
    destroy() {
      if (state.isDestroyed) return;
      close(state, { restoreFocus: false });
      state.isDestroyed = true;
      spec.trigger.removeEventListener("click", onTriggerClick);
      spec.trigger.removeEventListener("keydown", onTriggerKey);
      list.removeEventListener("keydown", onListKey);
      list.remove();
    },
  };

  // Attach the list to the trigger's wrapper so the closed DOM shape is intact.
  const wrapper = spec.trigger.parentElement;
  if (wrapper) wrapper.append(list);
  return listbox;
};

export { createListbox };
