// ui/listbox/selectSync — one programmatic select write path with a bridged dropdown.
//
// A property write fires no change event, so every consumer used to repeat the
// same three steps (write value, toggle its placeholder class, re-read the
// dropdown). This owns those steps once; every write is silent and refreshes
// the bridge. User-like change dispatch lives in the control that owns the
// event (dropdown.commit / checkbox handlers), not in this write helper.
import { dropdownOf } from "./dropdown.js";

interface SelectWriteOptions {
  /** Class toggled off when the value is empty (Heatmap's placeholder). */
  placeholderClass?: string;
}

const writeSelectValue = (
  el: HTMLSelectElement,
  value: string,
  opts: SelectWriteOptions = {},
): void => {
  // Always refresh: the option list may have been rebuilt even when the value
  // held, and a property write fires no change event on its own.
  el.value = value;
  if (opts.placeholderClass !== undefined) {
    el.classList.toggle(opts.placeholderClass, value === "");
  }
  dropdownOf(el)?.refresh();
};

export { writeSelectValue };
