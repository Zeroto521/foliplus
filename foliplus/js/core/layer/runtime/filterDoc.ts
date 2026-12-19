// core/layer/runtime/filterDoc — the filter segment of the one LayerDoc intent record.
//
// The filter runtime hands back a whole FilterRecord; its one persisted home is
// layers[id].filter[namespace] = { value, owned } inside the LayerDoc intent
// domain. This module projects between the two shapes and is the only filter
// writer of that record: it reads the raw intent, replaces filter slots, keeps
// every other dimension byte-for-byte and writes through the shared debounced
// record queue. It holds no state.
//
// One writer per domain is what keeps the shared queue safe: the intent domain
// is also written by LayerControl's LayerPersistence for its own dimensions, so
// this writer flushes whatever is already queued before it reads, and flushes
// its own patch before it returns. A pending control write can therefore never
// be replaced by this patch (the queue keeps one resolver per domain).
import {
  type FilterRecord,
  type LayerFilterState,
  parseFilterState,
  toFilterRecord,
} from "../model/filterIntent.js";
import type { FilterStoreAdapter } from "../model/filterSource.js";
import { flushLayerDoc, queueLayerDoc, readLayerDoc } from "../model/layerDoc.js";
import { parsePersistedFilter } from "../resolve/filterEval.js";

type MapLike = { getContainer: () => { id: string } };

/** The stored intent domain, raw. Its per-layer values are parsed by their
 *  owners; this module only understands the `filter` key. */
type StoredIntent = {
  renamedNames?: unknown;
  layers?: Record<string, Record<string, unknown>>;
};

const storedIntentOf = (map: MapLike): StoredIntent => {
  const raw = readLayerDoc(map)?.intent;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
  const intent = raw as StoredIntent;
  const layers = intent.layers;
  return {
    ...intent,
    layers:
      layers !== null && typeof layers === "object" && !Array.isArray(layers)
        ? layers
        : {},
  };
};

/** Shape gate plus AST gate for one layer's stored filter slots. The model
 *  owns the slot envelope (`parseFilterState`) and resolve owns the AST schema
 *  (`parsePersistedFilter`); an unparsable value is dropped alone and an empty
 *  result reads as no filter. */
const parseFilterSlots = (raw: unknown): LayerFilterState | undefined => {
  const state = parseFilterState(raw);
  if (!state) return undefined;
  const out: LayerFilterState = {};
  for (const [namespace, slot] of Object.entries(state)) {
    if (slot.value === null) {
      out[namespace] = slot;
      continue;
    }
    const value = parsePersistedFilter(slot.value);
    if (value !== undefined) out[namespace] = { value, owned: true };
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

/** A stored layer entry is empty when it carries no override, label or filter:
 *  the record parser would drop it on the next read anyway. */
const emptyLayerEntry = (state: Record<string, unknown>): boolean => {
  if (state.filter !== undefined) return false;
  const rest = Object.keys(state);
  if (rest.length === 0) return true;
  const overrides = state.overrides;
  return (
    rest.length === 1 &&
    Array.isArray(overrides) &&
    overrides.length === 0 &&
    state.label === undefined
  );
};

/** Replace the stored filter slots with the runtime record: it is the complete
 *  truth, so a source absent from it disappears. Other dimensions of the same
 *  layer are kept, and an entry left empty is dropped. */
const withFilterRecord = (
  layers: Record<string, Record<string, unknown>>,
  filters: FilterRecord | undefined,
): Record<string, Record<string, unknown>> => {
  const next: Record<string, Record<string, unknown>> = {};
  for (const [layerId, state] of Object.entries(layers)) {
    const { filter: _dropped, ...rest } = state;
    next[layerId] = rest;
  }
  for (const [layerId, byNamespace] of Object.entries(filters ?? {})) {
    const state = next[layerId] ?? { overrides: [] };
    const filter: LayerFilterState = { ...parseFilterState(state.filter) };
    for (const [namespace, intent] of Object.entries(byNamespace)) {
      filter[namespace] = { value: intent.value, owned: true };
    }
    next[layerId] = { ...state, filter };
  }
  for (const [layerId, state] of Object.entries(next)) {
    if (emptyLayerEntry(state)) delete next[layerId];
  }
  return next;
};

/** The LayerDoc filter adapter: the persistence seam the per-map runtime binds
 *  while a real LayerControl is mounted. Standalone controls keep the
 *  in-memory seam and never reach storage. */
const createLayerDocFilterAdapter = (map: MapLike): FilterStoreAdapter => ({
  read: () => {
    const layers = storedIntentOf(map).layers ?? {};
    const parsed: Record<string, { filter?: LayerFilterState }> = {};
    for (const [layerId, state] of Object.entries(layers)) {
      const filter = parseFilterSlots(state.filter);
      if (filter) parsed[layerId] = { filter };
    }
    return toFilterRecord(parsed);
  },
  write: filters => {
    // Apply whatever another domain writer queued first: the queue keeps one
    // resolver per domain, so reading without this could write an older record.
    flushLayerDoc(map);
    const intent = storedIntentOf(map);
    const layers = withFilterRecord(intent.layers ?? {}, filters);
    queueLayerDoc(map, { intent: () => ({ ...intent, layers }) });
    // A filter write is a user gesture, not a per-frame stream: flush now so a
    // reload can never observe the previous record.
    flushLayerDoc(map);
  },
});

export { createLayerDocFilterAdapter };
