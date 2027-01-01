// platform/object — shared narrowing for untrusted object shapes.

/** Whether `value` is a non-null object (arrays and class instances included).
 *  The one plain shape test every typeof-object guard folds into; the layer
 *  boundary keeps platform primitives free of core imports, so this is the
 *  shared home for both tiers. Use `asObject(value) !== null` when the
 *  question is "plain record". */
const isObjectLike = (value: unknown): value is object =>
  value !== null && typeof value === "object";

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

export { asObject, isObjectLike };
