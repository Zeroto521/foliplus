// control/LayerControl/persistence/filterDoc — the single filter-write funnel.
//
// The filter store hands back a whole FilterRecord; the one persisted home is
// the layer record (layers[id].filter[namespace] = { value, owned }). This part
// projects between the two shapes and schedules the write through the shared
// layer-doc intent funnel. It holds no state.
import type { LayerPersistedRecord, PersistedLayerState } from "../type.js";
import type { LayerPersistence } from "./index.js";
import {
  type FilterRecord,
  type LayerFilterState,
  toFilterRecord,
} from "#core/layer/index.js";

interface PersistenceFilterDocDeps {
  persistence: LayerPersistence;
}

/** Replace the stored filter slots with the runtime record: it is the complete
 *  truth, so a source absent from it disappears. Other dimensions of the same
 *  layer are kept, and an entry left empty is dropped (the parser would drop
 *  it on the next read anyway). */
const withFilterRecord = (
  record: LayerPersistedRecord,
  filters: FilterRecord | undefined,
): LayerPersistedRecord => {
  const layers: Record<string, PersistedLayerState> = {};
  for (const [layerId, state] of Object.entries(record.layers)) {
    if (state.filter === undefined) {
      layers[layerId] = state;
      continue;
    }
    const { filter: _dropped, ...rest } = state;
    layers[layerId] = rest as PersistedLayerState;
  }
  for (const [layerId, byNamespace] of Object.entries(filters ?? {})) {
    const state: PersistedLayerState = layers[layerId] ?? { overrides: [] };
    const filter: LayerFilterState = { ...state.filter };
    for (const [namespace, intent] of Object.entries(byNamespace)) {
      filter[namespace] = { value: intent.value, owned: true };
    }
    layers[layerId] = { ...state, filter };
  }
  for (const [layerId, state] of Object.entries(layers)) {
    if (
      state.overrides.length === 0 &&
      state.label === undefined &&
      state.filter === undefined
    ) {
      delete layers[layerId];
    }
  }
  return { ...record, layers };
};

/** Zero-state part: the controller's filter-document write. */
const createPersistenceFilterDoc = (deps: PersistenceFilterDocDeps) => {
  const { persistence } = deps;
  /** The single filter-write funnel: project the store's record onto the layer
   *  record and schedule the intent write. The store's host.apply projects the
   *  condition onto the leaves, so this path never re-enters the content-change
   *  funnel. No filter module calls storage. */
  const writeFilterDoc = (filters: FilterRecord | undefined): void => {
    const next = withFilterRecord(persistence.load(), filters);
    persistence.schedule({ layers: () => next.layers, filtersAuthoritative: true });
    // A filter write is a user gesture, not a per-frame stream: flush it now so
    // a reload (or a storage-reading probe) can never observe the previous
    // record. The debounce only coalesces the other document writes of the
    // same gesture; this record is written immediately.
    persistence.flushAll();
  };

  /** The store's read face: the persisted record, projected. The write above
   *  flushes synchronously, so there is no debounce window an in-memory copy
   *  would have to cover - and a copy would shadow a newer write from another
   *  controller on the same map, whose record this adapter reads after a
   *  rebind. The layer document is the one truth, also for its own read-back. */
  const readFilterDoc = (): FilterRecord | undefined =>
    toFilterRecord(persistence.load().layers);

  return { readFilterDoc, writeFilterDoc };
};

export { createPersistenceFilterDoc };
