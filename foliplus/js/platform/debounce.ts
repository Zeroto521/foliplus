// platform/debounce — Debounce a function so it fires only after a quiet period.
import type { Debounced } from "./type.js";

// Debounce utility for foliplus components.
// Imported statically by components at build time.

/**
 * What `debounce()` returns: a debounced copy of `func` that fires only after
 * `delayMs` ms have passed with no further call, plus two handles on the
 * pending call.
 */

const debounce = (func: (...args: unknown[]) => void, delayMs: number): Debounced => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  // The last call's arguments: flush() runs the pending call NOW, so it must
  // pass the same arguments the timer would have passed.
  let lastArgs: unknown[] = [];
  const debounced = (...args: unknown[]) => {
    lastArgs = args;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      func(...lastArgs);
    }, delayMs);
  };
  debounced.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  debounced.flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
      func(...lastArgs);
    }
  };
  return debounced;
};

export { debounce };
export type { Debounced };
