// core/value/finite — the one finite-number gate for the data layer.
//
// Every consumer that asks "can this value drive a numeric read?" goes through
// this predicate: field inference (field.ts), ramp classification (ramp.ts),
// filter evaluation (layer/resolve/filterEval.ts), feature-field discovery
// (layer/resolve/filterFeature.ts) and snapshot normalisation (layer/snapshot.ts).
// A second typeof-number/Number.isFinite check would be a second answer to the
// same question, and the two would drift.
//
// The gate is strict on purpose: NaN and +/-Infinity cannot be ordered, so a
// non-finite sample must not offer its field to a classification, and a numeric
// string is a string column, not a number column.
/** Whether a value is a usable finite number (a type guard, so callers narrow
 *  instead of re-checking typeof). NaN, +/-Infinity, numeric strings, null and
 *  every non-number are excluded. */
const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

export { isFiniteNumber };
