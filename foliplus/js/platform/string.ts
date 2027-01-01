// platform/string — the one string gate for the data layer.
//
// Every consumer that asks "is this a string?" or "is this a usable non-empty
// string?" goes through these predicates: intent validation (intent.ts),
// OrderDoc placement parsing (model/doc.ts), filter grammar parsing
// (model/filterParse.ts, resolve/filterFeature.ts, resolve/filterEval.ts),
// dimension adapters (resolve/dimension/*), the filter runtime
// (runtime/filterRuntime.ts), the persistence record and the pane-spec
// injection gate (runtime/pane.ts). A second inline `typeof x === "string"`
// check would be a second answer to the same question, and the two would drift.
//
// The implementation lives in the platform tier because the persistence kernel
// may import only relative kernel modules or #platform/*; it has no DOM,
// Leaflet or config dependency. core/value/index.ts re-exports these names
// directly from here so the core value barrel and its consumers keep the same
// export surface without a forwarding module.
//
// Three predicates, three questions:
//   - isString: a string at all (the dimension adapters' accept gate).
//   - isNonEmptyString: a string that is not the empty string (a persisted
//     placement / filter key must carry at least one character).
//   - isNonBlankString: a string that is not empty or whitespace (a user-facing
//     name such as a field, scheme or label must carry a printable character).
// The non-blank gate is separate on purpose: `"  "` has length > 0 but carries
// no value, and a name that trims to nothing must not pass a config check.
/** Whether a value is a string (a type guard, so callers narrow instead of
 *  re-checking typeof). */
const isString = (value: unknown): value is string => typeof value === "string";

/** Whether a value is a string with at least one character (a type guard). The
 *  empty string is not a usable identifier, so it is excluded. */
const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

/** Whether a value is a string carrying at least one non-whitespace character
 *  (a type guard). Whitespace-only strings are not usable names. */
const isNonBlankString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

export { isNonBlankString, isNonEmptyString, isString };
