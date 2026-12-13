// Shared fixture for control tests: the production filter store is configured
// by LayerControl's layer record, but a control-only fixture has no controller.
// This binds the same store to the persisted `intent` domain of the map-scoped
// layer_doc record (`layers[id].filter[source] = { value, owned }`), so a
// "reloaded" manager on the same map still sees its intents and the tests
// observe the same single document shape as production.
import {
  type FilterRecord,
  type FilterStore,
  type LayerFilterState,
  ensureFilterStore,
  flushLayerDoc,
  readLayerDoc,
  saveLayerDoc,
} from "#core/layer/index.js";

type MapWithFoliplus = {
  getContainer?: () => { id: string };
  foliplus?: { filterStore?: FilterStore; [key: string]: unknown };
};

type PersistedLayer = { filter?: LayerFilterState; overrides?: string[] } & Record<
  string,
  unknown
>;
type PersistedIntent = {
  renamedNames?: Record<string, string>;
  layers?: Record<string, PersistedLayer>;
};

const recordOf = (map: MapWithFoliplus): PersistedIntent =>
  (readLayerDoc(map as never)?.intent ?? {}) as PersistedIntent;

/** The runtime filter record the store reads, projected from the layer record. */
const filterRecordOf = (map: MapWithFoliplus): FilterRecord | undefined => {
  const out: FilterRecord = {};
  for (const [layerId, state] of Object.entries(recordOf(map).layers ?? {})) {
    if (!state.filter) continue;
    const byNamespace: Record<string, { touched: true; value: unknown }> = {};
    for (const [namespace, slot] of Object.entries(state.filter)) {
      byNamespace[namespace] = { touched: true as const, value: slot.value };
    }
    out[layerId] = byNamespace as FilterRecord[string];
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

const configureTestFilterStore = (map: MapWithFoliplus): void => {
  map.foliplus ??= {};
  ensureFilterStore(map as never, {
    read: () => filterRecordOf(map),
    write: next => {
      const record = recordOf(map);
      const layers: Record<string, PersistedLayer> = {};
      for (const [layerId, state] of Object.entries(record.layers ?? {})) {
        if (state.filter === undefined) {
          layers[layerId] = state;
          continue;
        }
        const { filter: _dropped, ...rest } = state;
        layers[layerId] = rest;
      }
      for (const [layerId, byNamespace] of Object.entries(next ?? {})) {
        const state = layers[layerId] ?? { overrides: [] };
        const filter: LayerFilterState = { ...state.filter };
        for (const [namespace, intent] of Object.entries(byNamespace)) {
          filter[namespace] = { value: intent.value, owned: true };
        }
        layers[layerId] = { ...state, filter };
      }
      saveLayerDoc(map as never, { intent: { ...record, layers } });
    },
  });
};

const readTestFilterRecord = (map: MapWithFoliplus): FilterRecord | undefined => {
  // The production funnel debounces its layer-doc write and overlays the last
  // value in memory; storage sees it only after a flush. A test that asserts on
  // storage must flush first, or it reads the previous record.
  flushLayerDoc(map as never);
  return filterRecordOf(map);
};

export { configureTestFilterStore, readTestFilterRecord };
