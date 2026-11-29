// platform/log — namespaced foliplus diagnostics.
/* eslint-disable no-console -- this module IS the console wrapper */
// Every foliplus console message and thrown error message carries a `[<name>]`
// prefix so output is greppable and attributable at a glance. Components pass
// CONFIG.name; shared modules that take a caller name (e.g. storage) keep their
// parameterised one.
//
// One separator everywhere — a space after `]`. A log line and a thrown
// message differ only in how they are delivered: one goes to the console, the
// other becomes a stack-trace heading.
// PROBE ONLY: temporary comment to flip the probe diff back to code=true.
import type { Logger } from "./type.js";

/**
 * Create a logger bound to a `[<name>]` prefix.
 * e.g. createLogger("MeasureControl").warn("export failed:", err)
 *      → console.warn("[MeasureControl] export failed:", err)
 *      → createLogger("MeasureControl").msg("crop too small")
 *      → "[MeasureControl] crop too small"
 */
const createLogger = (name: string): Logger => {
  const namespaced = (message: string): string => `[${name}] ${message}`;

  return {
    warn: (message, ...args) => console.warn(namespaced(message), ...args),
    error: (message, ...args) => console.error(namespaced(message), ...args),
    debug: (message, ...args) => console.debug(namespaced(message), ...args),
    msg: namespaced,
  };
};

export { createLogger };
