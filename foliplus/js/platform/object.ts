// platform/object — shared narrowing for untrusted object shapes.

/** `value` as a string-keyed record when it is a non-null, non-array object,
 *  null otherwise. JSON payloads, persisted records and CONF slices all
 *  arrive as `unknown`, and three modules used to spell this same three-way
 *  test themselves; one home keeps the boundary (arrays and null rejected,
 *  other objects passed through) from drifting per copy. */
const asObject = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

export { asObject };
