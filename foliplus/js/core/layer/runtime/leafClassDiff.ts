// core/layer/runtime/leafClassDiff — reusable leaf-state class diff applier.
import { visibleDomOf } from "./carrier.js";

type LeafElementCache = {
  elementsOf: (leaf: L.Layer) => readonly HTMLElement[];
  invalidate: () => void;
  forget: (leaf: L.Layer) => void;
  size: () => number;
};

const createLeafElementCache = (): LeafElementCache => {
  const cache = new Map<L.Layer, readonly HTMLElement[]>();
  return {
    elementsOf: leaf => {
      const cached = cache.get(leaf);
      if (cached) return cached;
      const elements = visibleDomOf(leaf);
      cache.set(leaf, elements);
      return elements;
    },
    invalidate: () => cache.clear(),
    forget: leaf => cache.delete(leaf),
    size: () => cache.size,
  };
};

const applyLeafClassDiff = (
  leaves: Iterable<L.Layer>,
  previous: ReadonlySet<L.Layer>,
  next: ReadonlySet<L.Layer>,
  className: string,
  cache: LeafElementCache,
  forceAll = false,
): number => {
  const subjects = forceAll ? leaves : new Set([...previous, ...next]);
  let writes = 0;
  for (const leaf of subjects) {
    const on = next.has(leaf);
    if (!forceAll && previous.has(leaf) === on) continue;
    for (const el of cache.elementsOf(leaf)) {
      el.classList.toggle(className, on);
      writes += 1;
    }
  }
  return writes;
};

export { applyLeafClassDiff, createLeafElementCache };
export type { LeafElementCache };
