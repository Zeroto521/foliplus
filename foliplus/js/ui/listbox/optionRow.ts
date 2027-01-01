// ui/listbox/optionRow — the ARIA contract shared by every option row.
//
// The listbox engine (buildRow) and SearchControl's result rows each paint
// their own option semantics, and each generated a row id from its own
// counter. That split is the drift this module removes: one helper sets the
// contract (role/tabindex/aria-selected), one id source feeds every
// aria-activedescendant reference.
//
// Contract: this helper ONLY sets ARIA. It never builds DOM, never assigns
// classes, never reads state — the caller owns those. It also never
// generates an id; the caller passes one when the surface needs a stable
// target for aria-activedescendant (a listbox-picker trigger or a
// SearchControl input).
import { ariaBool } from "../aria.js";

type OptionRowContract = {
  /** The row element to annotate. */
  element: HTMLElement;
  /** ARIA role. Default "option"; pass null when the surface owns the role. */
  role?: string | null;
  /** Roving tabindex value. Default -1. */
  tabindex?: number;
  /** Stable id for aria-activedescendant references. Omit (or null) when the
   *  surface owns the id or does not track the focused row by id. */
  id?: string | null;
};

type OptionRowA11y = OptionRowContract & {
  /** Whether this row is the selected one (aria-selected true/false). */
  isSelected: boolean;
};

/** Paint the static option contract (role/tabindex/id). State flips go
 *  through paintOptionRowSelected so the two write paths cannot drift. */
const paintOptionRowContract = (opts: OptionRowContract): void => {
  if (opts.role !== null) opts.element.setAttribute("role", opts.role ?? "option");
  opts.element.tabIndex = opts.tabindex ?? -1;
  // The id is a DOM property contract, not a fresh attribute write on every
  // cursor repaint. Keep the historical property setter (it is what the panel
  // write baseline measures) and skip unchanged values, so the shared helper
  // does not add one setAttribute per row per repaint.
  if (opts.id !== undefined && opts.id !== null && opts.element.id !== opts.id) {
    opts.element.id = opts.id;
  }
};

/** Paint only the selected state of an existing option row. */
const paintOptionRowSelected = (el: HTMLElement, isSelected: boolean): void => {
  el.setAttribute("aria-selected", ariaBool(isSelected));
};

/** Paint the full option contract at build time: role, tabindex, aria-selected. */
const applyOptionRowA11y = (opts: OptionRowA11y): void => {
  paintOptionRowContract(opts);
  paintOptionRowSelected(opts.element, opts.isSelected);
};

/** The ARIA contract shared by every listbox trigger: a button or a
 *  consumer-drawn combobox that opens one listbox. Three adapters used to
 *  spell the same four attributes (dropdown, schemePicker, listbox); collapse
 *  them into one owner so the popup identity cannot drift from the trigger.
 *  Like applyOptionRowA11y this ONLY paints ARIA — the caller owns the DOM,
 *  the list id and the open state. */
type TriggerA11y = {
  /** The trigger element to annotate. */
  element: HTMLElement;
  /** Id of the listbox this trigger controls/owns. Omit when the list id is
   *  not yet known; the caller can call again once it has one. */
  listId?: string;
  /** Whether the popup is currently open. */
  isExpanded: boolean;
};

const applyTriggerA11y = (opts: TriggerA11y): void => {
  opts.element.setAttribute("aria-haspopup", "listbox");
  opts.element.setAttribute("aria-expanded", ariaBool(opts.isExpanded));
  if (opts.listId === undefined) return;
  opts.element.setAttribute("aria-controls", opts.listId);
  opts.element.setAttribute("aria-owns", opts.listId);
};

/** The single id source for option rows that need an aria-activedescendant
 *  target. Prefix distinguishes surfaces (listbox picker rows vs
 *  SearchControl result rows) so ids stay unique per surface while flowing
 *  from one generator.
 *
 *  The counter is module-level and intentionally NEVER reset: ids must stay
 *  unique across every surface for the lifetime of the page, because
 *  aria-activedescendant points at a row by id and a recycled id could point
 *  at a stale row. Do not "fix" this into a per-surface counter - that would
 *  reintroduce the two-source id drift this module exists to remove. */
const nextOptionId = (prefix: string): string =>
  `foliplus-${prefix}-${String(++optionIdCounter)}`;

let optionIdCounter = 0;

export {
  applyOptionRowA11y,
  applyTriggerA11y,
  nextOptionId,
  paintOptionRowContract,
  paintOptionRowSelected,
};
