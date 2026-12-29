// platform/object — shared narrowing for untrusted object shapes.

/** `value` as a string-keyed record when it is a plain object (its prototype
 *  is `Object.prototype` or `null`), null otherwise. JSON payloads, persisted
 *  records and CONF slices all arrive as `unknown`, and three modules used to
 *  spell this same test themselves; one home keeps the boundary (arrays,
 *  Map/Date/class instances and null rejected, plain records passed through)
 *  from drifting per copy. */
const asObject = (value: unknown): Record<string, unknown> | null =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null)
    ? (value as Record<string, unknown>)
    : null;

export { asObject };
