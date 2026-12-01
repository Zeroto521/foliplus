// ui/selectSync — one programmatic select write path with a bridged dropdown.
//
// A property write fires no change event, so every consumer used to repeat the
// same three steps (write value, toggle its placeholder class, re-read the
// dropdown). This owns those steps once; callers only declare the policy they
// need — a silent write (default) or one bubbling change for a user-like write.
import { dropdownOf } from "./dropdown.js";

interface SelectWriteOpts {
  /** Dispatch one bubbling change after the write (default: silent). */
  emit?: boolean;
  /** Class toggled off when the value is empty (Heatmap's placeholder). */
  placeholderClass?: string;
}

const writeSelectValue = (
  el: HTMLSelectElement,
  value: string,
  opts: SelectWriteOpts = {},
): void => {
  // A repeated user-like write must not dispatch twice. A silent write still
  // refreshes: the option list may have been rebuilt even when the value held.
  if (opts.emit && el.value === value) return;
  el.value = value;
  if (opts.placeholderClass !== undefined) {
    el.classList.toggle(opts.placeholderClass, value === "");
  }
  if (opts.emit) {
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return;
  }
  dropdownOf(el)?.refresh();
};

export { writeSelectValue };
