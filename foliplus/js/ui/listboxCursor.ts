// ui/listboxCursor — the listbox engine's row-cursor mechanics.
//
// This is the engine-internal cursor over its own row elements: disabled-aware
// stepping, wrapping, edge jumps and the trigger's aria-activedescendant
// publication. It is NOT core/interaction/listCursor, which arbitrates a
// different surface's input ownership. This module only reads the structural
// cursor surface the engine already owns; it never builds rows or reads state.
import { ensureActiveVisible } from "#ui/scrollIntoView.js";

type CursorItem = { disabled?: boolean };
type CursorState = {
  trigger: HTMLElement;
  rowEls: HTMLElement[];
  spec: {
    items: () => readonly CursorItem[];
    shape: { activedescendant: "trigger" | "none" };
  };
};

const itemDisabled = (item: CursorItem | undefined): boolean => !!item?.disabled;

const isEnabled = (state: CursorState, index: number): boolean =>
  !itemDisabled(state.spec.items()[index]);

/** The first enabled row from `index`, walking in `step` direction and
 *  wrapping. -1 when every row is disabled (the cursor then stays put). */
const enabledFrom = (state: CursorState, index: number, step: 1 | -1): number => {
  const items = state.spec.items();
  const total = items.length;
  for (let offset = 0; offset < total; offset++) {
    const at = (((index + offset * step) % total) + total) % total;
    if (isEnabled(state, at)) return at;
  }
  return -1;
};

/** Home/End land on the first/last row that can actually be picked. */
const focusEdge = (state: CursorState, edge: "start" | "end"): void => {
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
const focusedIndex = (state: CursorState): number =>
  state.rowEls.findIndex(row => row === document.activeElement);

/** Move by `delta` rows, skipping disabled entries and wrapping around. */
const stepFocus = (state: CursorState, delta: number): void => {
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

const focusOption = (state: CursorState, index: number): void => {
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

export {
  enabledFrom,
  focusEdge,
  focusOption,
  focusedIndex,
  isEnabled,
  itemDisabled,
  stepFocus,
};
