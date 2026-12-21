// core/layer/runtime/filterPersistence — the filter segment of the one LayerDoc intent record.
//
// The filter runtime hands back a whole FilterRecord; its one persisted home is
// layers[id].filter[namespace] = { value, owned } inside the LayerDoc intent
// domain. This module projects between the two shapes and is one of the two
// intent owners: it declares exactly the filter slot paths it writes, so the
// layer entry keeps every dimension the other owner wrote. It holds no state
// and never emits an event.
import {
  type FilterRecord,
  type LayerFilterState,
  toFilterRecord,
} from "../model/filterIntent.js";
import type { FilterStoreAdapter } from "../model/filterSource.js";
import {
  INTENT_FIELD,
  LAYER_DOC_DOMAINS,
  layerIntentDomainDispose,
} from "../model/layerDoc/index.js";
import type { LayerIntentDoc, LayerIntentEntry } from "../model/layerDoc/type.js";
import type { DomainHandle, LayerPath } from "#core/persistence/index.js";
import type { MapLike } from "#platform/type.js";

/** Every layer id whose filter slot this write can touch: the stored slots (a
 *  source that disappeared must be deleted) and the runtime record's. One path
 *  per id, because the whole slot map of a layer is one owner's unit. */
const filterPathsOf = (
  intent: LayerIntentDoc | undefined,
  filters: FilterRecord | undefined,
): LayerPath[] => {
  const ids = new Set<string>();
  for (const [layerId, state] of Object.entries(intent?.[INTENT_FIELD.LAYERS] ?? {})) {
    if (state[INTENT_FIELD.FILTER] !== undefined) ids.add(layerId);
  }
  for (const layerId of Object.keys(filters ?? {})) ids.add(layerId);
  return [...ids].map(layerId => [INTENT_FIELD.LAYERS, layerId, INTENT_FIELD.FILTER]);
};

/** Project the runtime record onto the stored intent: the record is the
 *  complete truth for filter slots, so a source absent from it is an explicit
 *  `undefined` (the kernel's delete) and an entry the deletion empties is
 *  pruned there. Every other dimension of the entry is copied through
 *  untouched: this owner declares only the filter path. */
const withFilterRecord = (
  intent: LayerIntentDoc,
  filters: FilterRecord | undefined,
): LayerIntentDoc => {
  const layers: Record<string, LayerIntentEntry> = {};
  for (const [layerId, state] of Object.entries(intent[INTENT_FIELD.LAYERS] ?? {})) {
    layers[layerId] = { ...state };
  }
  for (const [layerId, byNamespace] of Object.entries(filters ?? {})) {
    const filter: LayerFilterState = {};
    for (const [namespace, slot] of Object.entries(byNamespace)) {
      filter[namespace] = { value: slot.value, owned: true };
    }
    layers[layerId] = { ...(layers[layerId] ?? {}), [INTENT_FIELD.FILTER]: filter };
  }
  for (const [layerId, state] of Object.entries(layers)) {
    if (filters?.[layerId] === undefined && state[INTENT_FIELD.FILTER] !== undefined) {
      layers[layerId] = { ...state, [INTENT_FIELD.FILTER]: undefined };
    }
  }
  return { ...intent, [INTENT_FIELD.LAYERS]: layers };
};

/** The LayerDoc filter adapter: the persistence seam the per-map runtime binds
 *  while a real LayerControl is mounted, plus the release of the intent-domain
 *  ownership it holds. Standalone controls keep the in-memory seam and never
 *  reach storage. */
interface LayerDocFilterAdapter extends FilterStoreAdapter {
  /** Release this adapter's intent-domain ownership. */
  dispose(): void;
}

const createLayerDocFilterAdapter = (map: MapLike): LayerDocFilterAdapter => {
  /** One adapter is one logical writer: its handle owns exactly the filter
   *  paths it writes, and a second adapter on the map is a second owner. */
  const writerTag: object = {};
  const domainOf = (): DomainHandle<LayerIntentDoc> =>
    LAYER_DOC_DOMAINS.intent.of(map, writerTag);
  return {
    read: () => {
      const parsed: Record<string, { filter?: LayerFilterState }> = {};
      for (const [layerId, state] of Object.entries(
        domainOf().read()?.[INTENT_FIELD.LAYERS] ?? {},
      )) {
        if (state[INTENT_FIELD.FILTER]) {
          parsed[layerId] = { [INTENT_FIELD.FILTER]: state[INTENT_FIELD.FILTER] };
        }
      }
      return toFilterRecord(parsed);
    },
    write: filters => {
      // A filter write is a user gesture, not a per-frame stream: it applies in
      // order with every pending intent update and writes before returning, so
      // a reload can never observe the previous record. Declaring the slot
      // paths is what keeps the other intent owner's dimensions out of it.
      const domain = domainOf();
      const paths = filterPathsOf(domain.read(), filters);
      if (paths.length === 0) return;
      domain.patchSync(paths, intent => withFilterRecord(intent ?? {}, filters));
    },
    dispose: () => {
      layerIntentDomainDispose(map, writerTag);
    },
  };
};

export { createLayerDocFilterAdapter };
export type { LayerDocFilterAdapter };
