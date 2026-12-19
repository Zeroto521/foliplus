// Shared fixture for control tests: the production filter runtime is configured
// by LayerControl's layer record, but a control-only fixture has no controller.
// This binds the same runtime to the persisted `intent` domain of the
// map-scoped layer_doc record (`layers[id].filter[source] = { value, owned }`),
// so a "reloaded" manager on the same map still sees its intents and the tests
// observe the same single document shape as production. It also gives a
// control-only test map a LayerAPI filter face backed by that same runtime, so
// tests drive Heatmap/Measure through the public LayerAPI contract only.
import {
  type FilterRecord,
  type LayerFilter,
  type LayerFilterState,
  flushLayerDoc,
  queueLayerDoc,
  readLayerDoc,
} from "#core/layer/index.js";
import { bindFilterPersistence } from "#core/layer/runtime/filterRuntime.js";

type FilterRuntime = ReturnType<typeof bindFilterPersistence>;

type MapWithFoliplus = {
  getContainer?: () => { id: string };
  foliplus?: {
    LayerAPI?: Record<string, unknown>;
    [key: string]: unknown;
  };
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

const runtimes = new WeakMap<MapWithFoliplus, FilterRuntime>();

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

/** Run filter commands against the test map's runtime as if the layer exists
 *  (the fixture has no LayerControl registry; the public commands still route
 *  through the same runtime and host callback isolation as production). */
const installFilterApi = (map: MapWithFoliplus, runtime: FilterRuntime): void => {
  map.foliplus ??= {};
  const api = (map.foliplus.LayerAPI ??= {});
  // A real LayerController facade already carries the public filter face and
  // its own layer-existence validation: leave it untouched.
  if (
    typeof api.registerFilterHost === "function" &&
    typeof api.getFilterSlot === "function" &&
    typeof api.getFilterModel === "function"
  ) {
    return;
  }
  Object.assign(api, {
    // Non-filter LayerAPI members the Heatmap manager may reach through its
    // own map before a UI swaps in the richer window.map stub.
    dropPersisted: () => false,
    touchLayer: () => false,
    registerFilterHost: (registration: unknown) =>
      runtime.registerFilterHost(registration as never),
    setFilterDeclaration: (layerId: string, source: string, declared: LayerFilter) =>
      runtime.setDeclaration(layerId, source, declared),
    getFilterValue: (layerId: string, source: string) =>
      runtime.getFilter(layerId, source),
    getFilterSlot: (layerId: string, source: string) =>
      runtime.getFilterSlot(layerId, source),
    getFilterModel: (layerId: string, source: string) =>
      runtime.getFilterModel(layerId, source),
    dispatch: (command: { kind: string }) => {
      if (
        command.kind === "filter" ||
        command.kind === "filterReset" ||
        command.kind === "filterDrop" ||
        command.kind === "filterRevalidate"
      ) {
        return runtime.dispatchFilter(command as never, () => true);
      }
      return { ok: false, reason: "dispatch.notAttached" };
    },
  });
  Object.defineProperty(api, "__testStore", {
    value: runtime,
    enumerable: false,
  });
};

const configureTestFilterStore = (map: MapWithFoliplus): void => {
  map.foliplus ??= {};
  const runtime = bindFilterPersistence(map as never, {
    read: () => filterRecordOf(map),
    write: (next: FilterRecord | undefined) => {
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
      queueLayerDoc(map as never, { intent: { ...record, layers } });
      flushLayerDoc(map as never);
    },
  });
  runtimes.set(map, runtime);
  installFilterApi(map, runtime);
};

const readTestFilterRecord = (map: MapWithFoliplus): FilterRecord | undefined => {
  // The production funnel debounces its layer-doc write and overlays the last
  // value in memory; storage sees it only after a flush. A test that asserts on
  // storage must flush first, or it reads the previous record.
  flushLayerDoc(map as never);
  return filterRecordOf(map);
};

/** Per-map filter runtime for fixtures that seed a "restored" record or list sources. */
const testFilterRuntimeOf = (map: MapWithFoliplus): FilterRuntime => {
  const runtime = runtimes.get(map);
  if (!runtime) throw new Error("test filter runtime is not configured for this map");
  return runtime;
};

/** Seed an owned persisted value without normalize/apply/publish side effects. */
const restoreTestFilter = (
  map: MapWithFoliplus,
  layerId: string,
  source: string,
  filter: LayerFilter,
): void => {
  testFilterRuntimeOf(map).restore(layerId, source, filter);
};

export {
  configureTestFilterStore,
  readTestFilterRecord,
  restoreTestFilter,
  testFilterRuntimeOf,
  testFilterRuntimeOf as testFilterStoreOf,
};
