// core/layer/runtime/filterPersistence — the filter segment of the one LayerDoc intent record.
//
// The filter runtime hands back a whole FilterRecord; its one persisted home is
// layers[id].filter[namespace] = { value, owned } inside the LayerDoc intent
// domain. This module projects between the two shapes and is one of the two
// intent owners: it submits a pure reducer through the shared typed domain
// handle, so the layer entry keeps every dimension the other owner wrote.
// It holds no state and never emits an event.
import {
  type FilterRecord,
  type LayerFilterState,
  toFilterRecord,
} from "../model/filterIntent.js";
import type { FilterStoreAdapter } from "../model/filterSource.js";
import { LAYER_DOC_DOMAINS } from "../model/layerDoc/index.js";
import type { LayerIntentDoc, LayerIntentEntry } from "../model/layerDoc/type.js";
import type { MapLike } from "#platform/type.js";

/** A stored layer entry is empty when it carries no override, label or filter:
 *  the record parser would drop it on the next read anyway. */
const emptyLayerEntry = (entry: LayerIntentEntry): boolean => {
  if (entry.filter !== undefined) return false;
  const rest = Object.keys(entry);
  if (rest.length === 0) return true;
  const overrides = entry.overrides;
  return (
    rest.length === 1 &&
    Array.isArray(overrides) &&
    overrides.length === 0 &&
    entry.label === undefined
  );
};

/** Replace the stored filter slots with the runtime record: it is the complete
 *  truth, so a source absent from it disappears. Other dimensions of the same
 *  layer are kept, and an entry left empty is dropped. */
const withFilterRecord = (
  intent: LayerIntentDoc,
  filters: FilterRecord | undefined,
): LayerIntentDoc => {
  const layers: Record<string, LayerIntentEntry> = {};
  for (const [layerId, state] of Object.entries(intent.layers ?? {})) {
    const rest: LayerIntentEntry = { ...state };
    delete rest.filter;
    layers[layerId] = rest;
  }
  for (const [layerId, byNamespace] of Object.entries(filters ?? {})) {
    const state = layers[layerId] ?? { overrides: [] };
    const filter: LayerFilterState = { ...state.filter };
    for (const [namespace, slot] of Object.entries(byNamespace)) {
      filter[namespace] = { value: slot.value, owned: true };
    }
    layers[layerId] = { ...state, filter };
  }
  for (const [layerId, entry] of Object.entries(layers)) {
    if (emptyLayerEntry(entry)) delete layers[layerId];
  }
  return { ...intent, layers };
};

/** The LayerDoc filter adapter: the persistence seam the per-map runtime binds
 *  while a real LayerControl is mounted. Standalone controls keep the
 *  in-memory seam and never reach storage. */
const createLayerDocFilterAdapter = (map: MapLike): FilterStoreAdapter => ({
  read: () => {
    const parsed: Record<string, { filter?: LayerFilterState }> = {};
    for (const [layerId, state] of Object.entries(
      LAYER_DOC_DOMAINS.intent.of(map).read()?.layers ?? {},
    )) {
      if (state.filter) parsed[layerId] = { filter: state.filter };
    }
    return toFilterRecord(parsed);
  },
  write: filters => {
    // A filter write is a user gesture, not a per-frame stream: it applies in
    // order with every pending intent update and writes before returning, so a
    // reload can never observe the previous record.
    LAYER_DOC_DOMAINS.intent
      .of(map)
      .submitSync(intent => withFilterRecord(intent ?? {}, filters));
  },
});

export { createLayerDocFilterAdapter };
