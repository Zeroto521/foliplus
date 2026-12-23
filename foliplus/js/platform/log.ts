// platform/log — namespaced foliplus diagnostics.
/* eslint-disable no-console -- this module IS the console wrapper */
// Every foliplus console message and thrown error message carries a `[<name>]`
// prefix so output is greppable and attributable at a glance. Components pass
// CONFIG.name; shared modules that take a caller name (e.g. storage) keep their
// parameterised one.
//
// `name` may also be a thunk, resolved on every output instead of when the
// logger is created. It is the one shape for a component module that may not
// read CONFIG at module scope (config-narrowing): it writes
// `createLogger(() => CONFIG.name)` once and gets the current runtime name on
// each message, with no per-site lazy wrapper or name cache.
//
// One separator everywhere — a space after `]`. A log line and a thrown
// message differ only in how they are delivered: one goes to the console, the
// other becomes a stack-trace heading.
import type { Logger } from "./type.js";

/**
 * Create a logger bound to a `[<name>]` prefix.
 *
 * A string is captured once; a thunk is resolved on every output, so the
 * prefix follows the current value and the call itself reads nothing.
 *
 * e.g. createLogger("MeasureControl").warn("export failed:", err)
 *      → console.warn("[MeasureControl] export failed:", err)
 *      → createLogger("MeasureControl").msg("crop too small")
 *      → "[MeasureControl] crop too small"
 */
const createLogger = (name: string | (() => string)): Logger => {
  const nameOf: () => string = typeof name === "function" ? name : () => name;
  const namespaced = (message: string): string => `[${nameOf()}] ${message}`;

  return {
    warn: (message, ...args) => console.warn(namespaced(message), ...args),
    error: (message, ...args) => console.error(namespaced(message), ...args),
    debug: (message, ...args) => console.debug(namespaced(message), ...args),
    msg: namespaced,
  };
};

export { createLogger };
