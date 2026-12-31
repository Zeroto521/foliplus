// core/layer/api — LayerApi facade management.
// ensureLayerApi creates a lightweight stub when no LayerControl exists;
// requireLayerApi throws when LayerControl is required (Export/Heatmap).
import { FILTER_SOURCE } from "./model/filterIntent.js";
import { layerQueryOf } from "./query/api.js";
import { LAYER_API_CAPABILITIES, LAYER_COMMAND, LAYER_REASON } from "./query/public.js";
import type { LayerApi } from "./query/type.js";
import { contentChangeOf } from "./runtime/contentChange.js";
import { createLayerDocFilterAdapter } from "./runtime/filterPersistence.js";
import {
  bindFilterPersistence,
  ensureFilterRuntime,
  layerFilterFaceOf,
} from "./runtime/filterRuntime.js";
import { LayerFactory } from "./runtime/layerFactory.js";
import { PaneManager } from "./runtime/pane.js";
import type { LayerDocFilterAdapter } from "./runtime/type.js";
import { mountMapApi } from "#core/mapApi.js";
import { ensureHint } from "#core/overlay/index.js";
import { createLogger } from "#platform/log.js";

/** One real LayerControl's ownership of a map: the owner and the LayerDoc
 *  filter adapter its runtime persists through. They are one record because
 *  they are created and dropped together - an owner without its adapter (or
 *  the reverse) cannot exist. This table - not the mounted LayerApi's shape -
 *  is the one answer to "is a real LayerControl here". Weak so a dropped map
 *  leaves nothing behind. */
const layerControls = new WeakMap<
  L.Map,
  { readonly owner: LayerApi; readonly adapter: LayerDocFilterAdapter }
>();

/** The lightweight stubs this factory minted. A stub is a value, not an owner:
 *  the table above stays empty for it, and keeping its identity here lets
 *  `ensureLayerApi(map, true)` stay idempotent without inspecting the object. */
const stubApis = new WeakSet<LayerApi>();

/** Register `owner` as the map's LayerControl. One map has one LayerControl
 *  (the entry gate refuses a second), so an existing different owner keeps the
 *  slot and this answers false. Re-registering the same owner is a no-op true.
 *
 *  The mount also binds the runtime's persistence: filter state belongs to the
 *  map's LayerDoc only while a real LayerControl owns the map. The adapter is
 *  created once per map and released by `unregisterLayerControl`, which hands
 *  the runtime back to its in-memory seam. */
const registerLayerControl = (map: L.Map, owner: LayerApi): boolean => {
  const existing = layerControls.get(map);
  if (existing !== undefined && existing.owner !== owner) return false;
  if (existing === undefined) {
    const adapter = createLayerDocFilterAdapter(map);
    layerControls.set(map, { owner, adapter });
    bindFilterPersistence(map, adapter);
  }
  return true;
};

/** Drop `owner` only while it is still the registered one: a control that was
 *  already replaced must never clear the live owner's slot, nor release the
 *  persistence the live owner is writing through. */
const unregisterLayerControl = (map: L.Map, owner: LayerApi): void => {
  const binding = layerControls.get(map);
  if (binding?.owner !== owner) return;
  layerControls.delete(map);
  ensureFilterRuntime(map).disposeAdapter(binding.adapter);
  // Release the intent-domain ownership only after the runtime has handed the
  // persisted record back: a remount on this map can then claim the paths.
  binding.adapter.dispose();
};

/** The map's LayerControl, or undefined when only the stub is mounted. */
const layerControlOf = (map: L.Map): LayerApi | undefined =>
  layerControls.get(map)?.owner;

/** Whether a real LayerControl owns this map. */
const hasLayerControl = (map: L.Map): boolean => layerControls.has(map);

/**
 * Ensure that `map.foliplus.layerApi` is available, creating a lightweight
 * default if no LayerControl has been added. This lets consumers always
 * call `map.foliplus.layerApi.xxx` without null checks — the lightweight
 * version provides createLayers/createCanvas directly; the full version
 * (from LayerControl) adds registry, sorting, and panel integration.
 *
 * The lightweight defaults:
 *   createLayers / createCanvas — fully functional (via LayerFactory)
 *   layers / unregisterLayer / deleteLayer / forgetSavedOrder
 *     / deletePersistedLayerState / bringLayerToFront — no-op
 *   setVisible / setStyle — no-op (standalone core has no style owner)
 *   moveLayerUp / moveLayerDown — omitted (read as `undefined`, i.e. no reorder
 *     possible); consumers treat the absent optional slot as `false`
 *   extractPoints / getLayerPanes — return empty
 *   view / getLayer / visibility — empty view (version 0), null, false
 *   filters — the per-map core FilterRuntime IS the implementation: hosts,
 *     declarations, writes, reads, resets, drops and revalidation work
 *     standalone with the in-memory adapter until a LayerController binds the
 *     LayerDoc adapter to the same runtime.
 *
 * @param map - Leaflet map instance.
 * @returns The LayerApi instance (always a valid object).
 */
const ensureLayerApi = (map: L.Map, force = false): LayerApi => {
  // Ensure per-map hint system (creates map.foliplus if needed, idempotent).
  ensureHint(map);
  const current = map.foliplus!.layerApi;
  if (!force && current) return current;
  // force (LayerControl teardown) downgrades the map's live API to the stub.
  // The owner table, not the API's shape, says whether a real control is
  // mounted; an already-minted stub is the target state, so keep it.
  if (force && current && !hasLayerControl(map) && stubApis.has(current)) {
    return current;
  }

  // Lightweight LayerApi — no LayerControl, no registry, no panel.
  // createLayers/createCanvas are fully functional; query methods are no-ops.
  const panes = new PaneManager(map);
  const contentChange = contentChangeOf(map);
  const knownContentIds = new Set<string>();
  const factory = new LayerFactory({
    map,
    panes,
    registerLayer: opts => {
      knownContentIds.add(opts.id);
      if (opts.layer && !map.hasLayer(opts.layer)) map.addLayer(opts.layer);
      return null;
    },
    unregisterLayer: id => {
      knownContentIds.delete(id);
      return true;
    },
    /* eslint-disable @typescript-eslint/no-empty-function -- lightweight API: no registry to reorder or invalidate */
    bringLayerToFront: () => {},
    invalidateType: () => {}, // no registry in the lightweight API
    onDataChange: id => contentChange.notify(id),
    // No registry dep: the lease lookup answers "not owned", which keeps
    // failed and stale surfaces from ever unregistering anything.
    /* eslint-enable @typescript-eslint/no-empty-function */
  });

  // Filter runtime ownership is per-map in core, independent of LayerControl:
  // the stub is a real filter API over the in-memory seam, and a later
  // controller binds its LayerDoc adapter to this same runtime.
  const filterRuntime = ensureFilterRuntime(map);
  // The stub's read facade is built from the filter runtime alone: it owns no
  // registry, so `view`/`getLayer`/`forEachFeature` keep the documented
  // empty-source fallbacks (`EMPTY_VIEW` / `null` / an empty walk), while the
  // three filter reads take the same facade path a real controller takes.
  // `getFilterValue` is mapped by hand because the runtime's method is named
  // `getFilter`: handing the runtime itself to `layerQueryOf` would read the
  // absent `getFilterValue` slot and answer `undefined` for a committed value.
  // Behind the stub there is no registry, so the store's own layer-state
  // probe is the honest existence signal: an unknown layer answers `null`.
  const query = layerQueryOf({
    getFilterValue: (layerId, source) =>
      filterRuntime.hasLayerState(layerId)
        ? filterRuntime.getFilter(layerId, source)
        : null,
    getFilterSlot: (layerId, source) => filterRuntime.getFilterSlot(layerId, source),
    getFilterModel: (layerId, source) => filterRuntime.getFilterModel(layerId, source),
  });
  contentChange.setFallbackInvalidator(id => filterRuntime.invalidateContent(id));
  mountMapApi(map, "layerApi", {
    // Same frozen object LayerController publishes, by reference: feature
    // detection must not depend on which implementation is mounted.
    capabilities: LAYER_API_CAPABILITIES,
    // The owner table is the one authority; behind the stub it is empty by
    // construction, so this answers false unless a real control registered.
    get isLayerControlMounted() {
      return hasLayerControl(map);
    },
    // No registry and no panel: there is no verdict to merge, and a fabricated
    // one would be worse than the documented null.
    getVisibility: () => null,
    layerIds: Object.freeze([]),
    unregisterLayer: () => false,
    deleteLayer: () => false,
    clearPersisted: () => false,
    // No style owner is registered in the lightweight API: a write is refused
    // and the core style funnel is never reached, so no event is fabricated.
    setStyle: () => false,
    view: () => query.view(),
    getLayer: layerId => query.getLayer(layerId),
    dispatch: command =>
      command.kind === LAYER_COMMAND.FILTER ||
      command.kind === LAYER_COMMAND.FILTER_RESET ||
      command.kind === LAYER_COMMAND.FILTER_DROP ||
      command.kind === LAYER_COMMAND.FILTER_REVALIDATE
        ? filterRuntime.dispatchFilter(command, id => filterRuntime.hasLayerState(id))
        : { ok: false, reason: LAYER_REASON.dispatch.NOT_ATTACHED },
    markLayerUpdated: () => false,
    createLayers: opts => factory.createLayers(opts),
    createCanvas: opts => factory.createCanvas(opts),
    forEachFeature: (layerId, fn) => query.forEachFeature(layerId, fn),
    getLayerPanes: () => [],
    // No registry: there is no export fact to report, and a placeholder
    // object would claim a layer that does not exist.
    getExportFacts: () => null,
    moveLayer: () => false,
    getFeatureCount: () => null,
    getStyle: () => null,
    getPaint: () => null,
    registerFilterHost: registration => filterRuntime.registerFilterHost(registration),
    setFilterDeclaration: (layerId, source, filter) =>
      filterRuntime.setFilterDeclaration(layerId, source, filter),
    getFilterValue: (layerId, source) => query.getFilterValue(layerId, source),
    getFilterSlot: (layerId, source) => query.getFilterSlot(layerId, source),
    getFilterModel: (layerId, source) => query.getFilterModel(layerId, source),
    // The panel gate answers "does this row get a filter entry". Behind the
    // stub there is no registry row, so neither the capability gate
    // (`filterProvider`/`filterSetter` on the record) nor the bounded
    // field-window probe has anything to read; the runtime's own registered
    // state is the only honest evidence. A committed generic value is the
    // user's (or the author's) declaration of a filterable field, and
    // otherwise a registered host that answers a model is exactly what the
    // panel would render. Cost is bounded by the registered sources of one
    // layer, and this read never walks the layer tree.
    canFilter: layerId =>
      filterRuntime.getFilter(layerId, FILTER_SOURCE.GENERIC) !== undefined ||
      filterRuntime
        .sources(layerId)
        .some(source => filterRuntime.getFilterModel(layerId, source) !== null),
    notifyDataChanged: layerId => {
      if (!knownContentIds.has(layerId)) return;
      contentChange.notify(layerId);
    },
  } satisfies LayerApi);
  stubApis.add(map.foliplus!.layerApi);
  return map.foliplus!.layerApi;
};

/**
 * Guard that a real LayerControl (not ensureLayerApi's lightweight stub)
 * is present.  Shows a persistent hint and throws when the dependency is
 * missing.  Used by components that hard-depend on LayerControl (Export).
 *
 * We can't just test `map.foliplus?.layerApi` — other foliplus subsystems
 * (hint/mode/interaction) install a lightweight LayerApi stub that is
 * always truthy even when LayerControl was never added.
 *
 * The owner table is the verdict: the stub never registers, so a map entry
 * means the real control.
 *
 * @param componentName - CONFIG.name, used as the hint key and log prefix.
 *                         Bound inside the function — the name is a parameter,
 *                         so a file-top `const log = createLogger(...)` is impossible.
 * @param translate - Component-scoped translator (from createScopedTranslator).
 * @param map - Leaflet map instance (per-map LayerApi namespace).
 * @returns The LayerApi instance (throws if not a real LayerControl).
 */
const requireLayerApi = (
  componentName: string,
  translate: (key: string) => string,
  map: L.Map,
): LayerApi => {
  const log = createLogger(componentName);
  const owner = layerControlOf(map);
  if (!owner) {
    const msg = translate("no_layercontrol");
    // PERSIST: the message must outlive the thrown error; a partial namespace
    // without the hint API still throws the real error below.
    map.foliplus?.hint?.set(componentName, "", msg, { duration: 0 });
    throw new Error(log.msg(msg));
  }
  return owner;
};

export {
  ensureLayerApi,
  hasLayerControl,
  layerControlOf,
  layerFilterFaceOf,
  registerLayerControl,
  requireLayerApi,
  unregisterLayerControl,
};
