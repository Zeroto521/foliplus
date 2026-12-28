// Shared fixture for control tests: the production filter runtime is configured
// by LayerControl's layer record, but a control-only fixture has no controller.
// This binds the same runtime to the persisted `intent` domain of the
// map-scoped layer_doc record (`layers[id].filter[source] = { value, owned }`),
// so a "reloaded" manager on the same map still sees its intents and the tests
// observe the same single document shape as production. It also gives a
// control-only test map a LayerApi filter face backed by that same runtime, so
// tests drive Heatmap/Measure through the public LayerApi contract only.
import { asDouble } from "./fixture.js";
import {
  type FilterHostRegistration,
  type FilterRecord,
  type LayerFilter,
  type LayerFilterCommandUnion,
  type LayerFilterState,
  createLayerDocFilterAdapter,
  flushLayerDoc,
  layerIntentDomainOf,
} from "#core/layer/index.js";
import { bindFilterPersistence } from "#core/layer/runtime/filterRuntime.js";

type FilterRuntime = ReturnType<typeof bindFilterPersistence>;

/** The narrow carrier contract the domain factories read a map through. */
type MapLikeOf = Parameters<typeof layerIntentDomainOf>[0];

type MapWithFoliplus = {
  getContainer?: () => { id: string };
  foliplus?: {
    layerApi?: Record<string, unknown>;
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

/** One fixture reader identity: a read registers nothing it later writes. */
const READER: object = {};

const recordOf = (map: MapWithFoliplus): PersistedIntent =>
  (layerIntentDomainOf(asDouble<MapLikeOf>(map), READER).read() ??
    {}) as PersistedIntent;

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
  const api = (map.foliplus.layerApi ??= {});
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
    // Non-filter LayerApi members the Heatmap manager may reach through its
    // own map before a UI swaps in the richer window.map stub.
    clearPersisted: () => false,
    markLayerUpdated: () => false,
    notifyDataChanged: () => {},
    registerFilterHost: (registration: unknown) =>
      runtime.registerFilterHost(asDouble<FilterHostRegistration>(registration)),
    setFilterDeclaration: (layerId: string, source: string, declared: LayerFilter) =>
      runtime.setFilterDeclaration(layerId, source, declared),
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
        return runtime.dispatchFilter(
          asDouble<LayerFilterCommandUnion>(command),
          () => true,
        );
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
  // The production adapter is the one LayerDoc filter writer: the fixture must
  // not keep a second copy of its merge rules.
  const runtime = bindFilterPersistence(
    map,
    createLayerDocFilterAdapter(asDouble<MapLikeOf>(map)),
  );
  runtimes.set(map, runtime);
  installFilterApi(map, runtime);
};

const readTestFilterRecord = (map: MapWithFoliplus): FilterRecord | undefined => {
  // The production funnel debounces its layer-doc write and overlays the last
  // value in memory; storage sees it only after a flush. A test that asserts on
  // storage must flush first, or it reads the previous record.
  flushLayerDoc(asDouble<MapLikeOf>(map));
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
  filter: LayerFilter | undefined,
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
