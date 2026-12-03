// core/layer/runtime/leafHiddenState — one leaf-hidden fact mask, one class projection.
//
// Four facts share ONE per-leaf mask, but only Filter has a leaf DOM carrier:
// Fold hides a panel row, Visibility removes the layer from the map / marks the
// canvas container, and Marker is an element-identity replay (not a hidden
// source). Writing Fold/Visibility into FILTER_HIDDEN would double-hide and
// drop those leaves from ExportControl's computed-display channel. So the
// mask is the single truth and CLASS_MASK is the only projection rule.
// `effective` is the last set written to the DOM; `desired` is derived from
// the mask and maintained incrementally so a projection stays O(diff), never
// O(12k). `applyLeafClassDiff` remains the only DOM writer.
import {
  type LeafElementCache,
  type LeafSubject,
  applyLeafClassDiff,
} from "./leafClassDiff.js";

const HIDDEN_BIT = {
  Filter: 1,
  Fold: 2,
  Visibility: 4,
  Marker: 8,
} as const;

/** The only bits that may become a leaf class. Never widen this to Fold or
 *  Visibility without an explicit behavior-change decision. */
const CLASS_MASK = HIDDEN_BIT.Filter;

type HiddenBit = (typeof HIDDEN_BIT)[keyof typeof HIDDEN_BIT];

type LayerHiddenState = {
  /** leaf → one bitmask; the single source of hidden facts. */
  leaves: Map<L.Layer, number>;
  /** Derived from `leaves & CLASS_MASK`, maintained incrementally. */
  desired: Set<L.Layer>;
  /** Last set actually written through the class applier. */
  effective: Set<L.Layer>;
  /** Increments once per projection; used for no-op / frame diagnostics. */
  revision: number;
  /** Element-identity replays seen for this layer (diagnostic only). */
  elementEpoch: number;
};

type LeafHiddenIndex = {
  stateOf: (id: string) => LayerHiddenState;
  has: (id: string) => boolean;
  size: () => number;
  /** Set/clear one fact bit for one leaf. Returns true when the fact changed. */
  setBit: (id: string, leaf: L.Layer, bit: HiddenBit, on: boolean) => boolean;
  /** Replace every Filter bit from a predicate snapshot, preserving other
   *  bits. `subjects` are the snapshot records ({leaf}) passed straight in. */
  replaceFilter: (
    id: string,
    subjects: Iterable<LeafSubject>,
    hidden: ReadonlySet<L.Layer>,
  ) => void;
  /** Clear all Filter facts (no snapshot path). */
  clearFilter: (id: string) => void;
  /** Record an element-identity replay: the bit is a fact, never a class. */
  noteElementReplay: (id: string, leaf: L.Layer) => void;
  hasBit: (id: string, leaf: L.Layer, bit: HiddenBit) => boolean;
  /** Read-only Filter projection, for readers that need a Set view. */
  filterSetOf: (id: string) => ReadonlySet<L.Layer> | undefined;
  /** Read-only compatibility view: desired sets re-exposed as a Map so old
   *  readers keep working while they migrate. Derived, never a second truth. */
  asSets: () => Map<string, Set<L.Layer>>;
  /** The one projection: diff effective → desired through the applier. */
  project: (
    id: string,
    subjects: Iterable<LeafSubject>,
    className: string,
    cache: LeafElementCache,
    forceAll?: boolean,
  ) => number;
  delete: (id: string) => boolean;
};

const emptyState = (): LayerHiddenState => ({
  leaves: new Map(),
  desired: new Set(),
  effective: new Set(),
  revision: 0,
  elementEpoch: 0,
});

const subjectLeaf = (subject: LeafSubject): L.Layer =>
  "leaf" in subject ? subject.leaf : subject;

/** Per-map index keyed by layer id — never a global singleton (multi-map
 *  isolation). Every entry dies with its registry record via `delete()`. */
const createLeafHiddenIndex = (): LeafHiddenIndex => {
  const states = new Map<string, LayerHiddenState>();
  const stateOf = (id: string): LayerHiddenState => {
    let state = states.get(id);
    if (!state) {
      state = emptyState();
      states.set(id, state);
    }
    return state;
  };
  const setBit = (id: string, leaf: L.Layer, bit: HiddenBit, on: boolean): boolean => {
    const state = stateOf(id);
    const mask = state.leaves.get(leaf) ?? 0;
    const next = on ? mask | bit : mask & ~bit;
    if (next === mask) return false;
    if (next === 0) state.leaves.delete(leaf);
    else state.leaves.set(leaf, next);
    const wasProjected = (mask & CLASS_MASK) !== 0;
    const nowProjected = (next & CLASS_MASK) !== 0;
    if (wasProjected !== nowProjected) {
      if (nowProjected) state.desired.add(leaf);
      else state.desired.delete(leaf);
    }
    return true;
  };
  return {
    stateOf,
    has: id => states.has(id),
    size: () => states.size,
    setBit,
    replaceFilter: (id, subjects, hidden) => {
      // A rebuilt snapshot may SHRINK: leaves that disappeared from the
      // subject set must lose their Filter bit (the old hiddenSets.set()
      // replaced the whole set). Clearing first, then applying the new
      // hidden set, keeps non-Filter bits intact and the projection O(diff).
      const present = new Set<L.Layer>();
      const list: L.Layer[] = [];
      for (const subject of subjects) {
        const leaf = subjectLeaf(subject);
        present.add(leaf);
        list.push(leaf);
      }
      const state = states.get(id);
      if (state) {
        for (const leaf of [...state.desired]) {
          if (!present.has(leaf)) setBit(id, leaf, HIDDEN_BIT.Filter, false);
        }
      }
      for (const leaf of list) setBit(id, leaf, HIDDEN_BIT.Filter, hidden.has(leaf));
    },
    clearFilter: id => {
      const state = states.get(id);
      if (!state) return;
      for (const leaf of [...state.desired]) setBit(id, leaf, HIDDEN_BIT.Filter, false);
    },
    noteElementReplay: (id, leaf) => {
      const state = stateOf(id);
      state.elementEpoch += 1;
      setBit(id, leaf, HIDDEN_BIT.Marker, true);
    },
    hasBit: (id, leaf, bit) => ((states.get(id)?.leaves.get(leaf) ?? 0) & bit) !== 0,
    filterSetOf: id => {
      const desired = states.get(id)?.desired;
      return desired ? new Set(desired) : undefined;
    },
    asSets: () => new Map([...states].map(([id, s]) => [id, new Set(s.desired)])),
    project: (id, subjects, className, cache, forceAll = false) => {
      const state = stateOf(id);
      const writes = applyLeafClassDiff(
        subjects,
        state.effective,
        state.desired,
        className,
        cache,
        forceAll,
      );
      state.effective = new Set(state.desired);
      state.revision += 1;
      return writes;
    },
    delete: id => states.delete(id),
  };
};

export { HIDDEN_BIT, createLeafHiddenIndex };
export type { HiddenBit };
