// core/layer/runtime/readonlyMap — the read-only face of a derived index.
//
// A public mutable Map is a write face into an index whose real writer is one
// commit (LayerRegistry.commitItems) or one paired write (SurfaceIndex): a
// caller holding it can desynchronise every derived row behind the owner's
// back, and a `ReadonlyMap` annotation alone stops nothing at runtime. This
// facade keeps the live reads and has no write methods at all, so the
// guarantee is structural rather than a comment.

/** Read-only view of `map` with a stable identity per call site.
 *
 *  A facade, not a `Map` instance and not a Proxy: a Proxy over a Map breaks
 *  every method's internal-slot check, and binding the methods back to the
 *  target would make the view a second writer-adjacent handle. The owner keeps
 *  the Map; consumers get exactly the read half. */
const readonlyMapOf = <K, V>(map: Map<K, V>): ReadonlyMap<K, V> => ({
  get size() {
    return map.size;
  },
  get: key => map.get(key),
  has: key => map.has(key),
  keys: () => map.keys(),
  values: () => map.values(),
  entries: () => map.entries(),
  forEach: (callback, thisArg) => map.forEach(callback, thisArg),
  [Symbol.iterator]: () => map.entries(),
});

export { readonlyMapOf };
