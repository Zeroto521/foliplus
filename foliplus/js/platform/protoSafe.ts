// platform/protoSafe — the one prototype-safe key vocabulary and own-key dictionary.
//
// External strings (GeoJSON property names, CONFIG-authored $get paths, event
// payload keys, locale codes) reach object reads and writes. A plain object
// answers inherited names ("constructor", "toString") from Object.prototype,
// silently drops a "__proto__" write, or re-prototypes the dictionary on
// assignment. Two rules cover every such boundary, and they are spelled here
// once so a new caller cannot re-open the hole by copying half of them:
//
//   - isSafeKey(key): the key is not one of the three names that reach a
//     prototype through a plain-object write. This is a *rejection* list for
//     code that walks external keys; it is not a substitute for an own-key
//     dictionary (an inherited "toString" is still answered by a plain object).
//   - ownDict(source?): a null-prototype dictionary, optionally a shallow copy
//     of source's own enumerable keys. Every read and write below it is an
//     own-key operation, which is what makes "inherited" unrepresentable.
//
// No DOM, no CONFIG, no Leaflet: pure value primitives.
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/** Whether `key` is outside the prototype-reaching set. */
const isSafeKey = (key: string): boolean => !FORBIDDEN_KEYS.has(key);

/** A null-prototype dictionary; with `source`, a shallow own-key copy of it. */
const ownDict = <T>(source?: Record<string, T> | null): Record<string, T> =>
  Object.assign(Object.create(null) as Record<string, T>, source);

export { FORBIDDEN_KEYS, isSafeKey, ownDict };
