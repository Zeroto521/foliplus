// core/layer/runtime/leafClassDiff — reusable leaf-state class diff applier.
import { visibleDomOf } from "./carrier.js";

type LeafSubject = L.Layer | { leaf: L.Layer };

/** Leaf → visible DOM elements, cached until that leaf's element can change.
 *  The elements are already owned by Leaflet's layers; caching the array adds
 *  no retention beyond those layers. The owner invalidates on a matching
 *  layer add/remove (group → all leaves) or an icon rebuild (that leaf). */
type LeafElementCache = {
  elementsOf: (leaf: L.Layer) => readonly HTMLElement[];
  invalidate: () => void;
  forget: (leaf: L.Layer) => void;
  size: () => number;
};

const subjectLeaf = (subject: LeafSubject): L.Layer =>
  "leaf" in subject ? subject.leaf : subject;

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

/**
 * Apply one class for a leaf-state change.
 *
 * Contract:
 *  1. `subjects` is visited only when `forceAll=true`; in diff mode the
 *     subject is previous∪next, walked once per set and never the full leaf
 *     universe. A `{leaf}` record is accepted so callers pass snapshots
 *     straight through without allocating a 12k-element array.
 *  2. The return value is the number of class writes, for tests and
 *     diagnostics only; production callers ignore it.
 *  3. The caller must guarantee `previous` is the last set written with the
 *     SAME `className`; mixing channels would clear another channel's class.
 *  4. This is channel-agnostic: later visibility/fold/marker class passes
 *     reuse it, so no filter-specific logic belongs here.
 */
const applyLeafClassDiff = (
  subjects: Iterable<LeafSubject>,
  previous: ReadonlySet<L.Layer>,
  next: ReadonlySet<L.Layer>,
  className: string,
  cache: LeafElementCache,
  forceAll = false,
): number => {
  let writes = 0;
  const write = (leaf: L.Layer, on: boolean): void => {
    for (const el of cache.elementsOf(leaf)) {
      el.classList.toggle(className, on);
      writes += 1;
    }
  };
  if (forceAll) {
    for (const subject of subjects) {
      const leaf = subjectLeaf(subject);
      write(leaf, next.has(leaf));
    }
    return writes;
  }
  // No union Set allocation: each side is walked once and only its own
  // exclusive members are written.
  for (const leaf of previous) if (!next.has(leaf)) write(leaf, false);
  for (const leaf of next) if (!previous.has(leaf)) write(leaf, true);
  return writes;
};

/** Direct single-leaf write for an element that was just rebuilt. */
const applyLeafClass = (
  elements: Iterable<HTMLElement>,
  on: boolean,
  className: string,
): number => {
  let writes = 0;
  for (const el of elements) {
    el.classList.toggle(className, on);
    writes += 1;
  }
  return writes;
};

export { applyLeafClass, applyLeafClassDiff, createLeafElementCache, subjectLeaf };
export type { LeafElementCache, LeafSubject };
