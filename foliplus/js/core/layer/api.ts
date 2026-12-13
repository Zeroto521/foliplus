// core/layer/api — LayerAPI facade management.
// ensureLayerAPI creates a lightweight stub when no LayerControl exists;
// requireLayerAPI throws when LayerControl is required (Export/Heatmap).
import { layerQueryOf } from "./query/api.js";
import {
  LAYER_API_CAPABILITIES,
  LAYER_API_VERSION,
  LAYER_REASON,
} from "./query/public.js";
import type { LayerAPI } from "./query/type.js";
import { LayerFactory } from "./runtime/layerFactory.js";
import { PaneManager } from "./runtime/pane.js";
import { mountMapApi } from "#core/mapApi.js";
import { ensureHint } from "#core/overlay/index.js";
import { createLogger } from "#platform/log.js";

/**
 * Ensure that `map.foliplus.LayerAPI` is available, creating a lightweight
 * default if no LayerControl has been added. This lets consumers always
 * call `map.foliplus.LayerAPI.xxx` without null checks — the lightweight
 * version provides createLayers/createCanvas directly; the full version
 * (from LayerControl) adds registry, sorting, and panel integration.
 *
 * The lightweight defaults:
 *   createLayers / createCanvas — fully functional (via LayerFactory)
 *   layers / unregisterLayer / deleteLayer / forgetSavedOrder
 *     / dropPersistedLayerState / bringLayerToFront — no-op
 *   setVisible / setLabel / setBorder — no-op
 *   moveLayerUp / moveLayerDown — omitted (read as `undefined`, i.e. no reorder
 *     possible); consumers treat the absent optional slot as `false`
 *   extractPoints / getLayerPanes — return empty
 *   view / getLayer / dispatch — empty view (version 0), null, false
 *
 * @param map - Leaflet map instance.
 * @returns The LayerAPI instance (always a valid object).
 */
const ensureLayerAPI = (map: L.Map, force = false): LayerAPI => {
  // Ensure per-map hint system (creates map.foliplus if needed, idempotent).
  ensureHint(map);
  const current = map.foliplus!.LayerAPI;
  if (!force && current) return current;
  // force (LayerController.destroy) downgrades a live full LayerAPI to the stub;
  // an existing stub is already the target state, so keep it — idempotent.
  if (
    force &&
    current &&
    !isLayerControl(current) &&
    current.capabilities === LAYER_API_CAPABILITIES
  ) {
    return current;
  }

  // Lightweight LayerAPI — no LayerControl, no registry, no panel.
  // createLayers/createCanvas are fully functional; query methods are no-ops.
  const panes = new PaneManager(map);
  const factory = new LayerFactory({
    map,
    panes,
    registerLayer: opts => {
      if (opts.layer && !map.hasLayer(opts.layer)) map.addLayer(opts.layer);
      return null;
    },
    unregisterLayer: () => true,
    /* eslint-disable @typescript-eslint/no-empty-function -- lightweight API: no registry to reorder or invalidate */
    bringLayerToFront: () => {},
    invalidateType: () => {}, // no registry in the lightweight API
    // No registry dep: the lease lookup answers "not owned", which keeps
    // failed and stale surfaces from ever unregistering anything.
    /* eslint-enable @typescript-eslint/no-empty-function */
  });

  const query = layerQueryOf({});
  mountMapApi(map, "LayerAPI", {
    // Same frozen object LayerController publishes, by reference: feature
    // detection must not depend on which implementation is mounted.
    capabilities: LAYER_API_CAPABILITIES,
    version: LAYER_API_VERSION,
    // visibilityOf is the EFFECTIVE verdict (registry + every visibility
    // gate); with no registry there is nothing to judge, so null means
    // unregistered - never a fabricated visible layer. This is not
    // intentVisible(id): that is the stored panel intent, whose own fallback
    // is true for an id this stub does not know.
    visibilityOf: () => null,
    layers: Object.freeze([]),
    unregisterLayer: () => false,
    deleteLayer: () => false,
    forgetSavedOrder: () => false,
    dropPersistedLayerState: () => false,
    // eslint-disable-next-line @typescript-eslint/no-empty-function -- lightweight API: no registry to reorder
    bringLayerToFront: () => {},
    setVisible: () => false,
    setLabel: () => false,
    setBorder: () => false,
    view: () => query.view(),
    getLayer: id => query.getLayer(id),
    dispatch: () => ({ ok: false, reason: LAYER_REASON.dispatch.NOT_ATTACHED }),
    reveal: () => false,
    touchLayer: () => false,
    createLayers: opts => factory.createLayers(opts),
    createCanvas: opts => factory.createCanvas(opts),
    extractPoints: id => query.extractPoints(id),
    getLayerPanes: () => [],
    exportSnapshot: () => null,
    exportLayerIds: () => [],
    registerHost: () => null,
    setFilterDeclaration: () => undefined,
    forEachPoint: (id, fn) => query.forEachPoint(id, fn),
    // eslint-disable-next-line @typescript-eslint/no-empty-function -- lightweight API: no derived caches to invalidate
    dataChanged: () => {},
  } satisfies LayerAPI);
  return map.foliplus!.LayerAPI;
};

/**
 * True when the LayerAPI is LayerController (the real LayerControl), false
 * when it is ensureLayerAPI's lightweight stub.
 *
 * @internal not a LayerAPI member; first-party probe for a mounted
 * LayerController vs the stub.
 *
 * We use a capability assertion rather than trusting the isLayerControl
 * self-report flag: LayerController exposes `layers` as a getter that
 * delegates to its layerRegistry, while the lightweight stub sets `layers`
 * as a plain frozen empty array (a data property with no getter).
 * Object.getOwnPropertyDescriptor distinguishes the two reliably even if
 * isLayerControl were manually tampered with.
 */
const isLayerControl = (api: LayerAPI | undefined): boolean => {
  if (!api) return false;
  // LayerController defines `layers` as a class getter (prototype property),
  // while the lightweight stub sets it as a plain data property (own).
  // Check both the instance and the prototype chain for the getter.
  const own =
    Object.getOwnPropertyDescriptor(api, "layers") ??
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(api), "layers");
  return Boolean(own?.get);
};

/**
 * Guard that a real LayerControl (not ensureLayerAPI's lightweight stub)
 * is present.  Shows a persistent hint and throws when the dependency is
 * missing.  Used by components that hard-depend on LayerControl (Export).
 *
 * We can't just test `map.foliplus?.LayerAPI` — other foliplus subsystems
 * (hint/mode/interaction) install a lightweight LayerAPI stub that is
 * always truthy even when LayerControl was never added.  isLayerControl
 * asserts the registry-delegating `layers` getter that only LayerController
 * has, so the guard only accepts a real LayerControl.
 *
 * @param componentName - CONFIG.name, used as the hint key and log prefix.
 *                         Bound inside the function — the name is a parameter,
 *                         so a file-top `const log = createLogger(...)` is impossible.
 * @param T - Component-scoped translator (from createScopedTranslator).
 * @param map - Leaflet map instance (per-map LayerAPI namespace).
 * @returns The LayerAPI instance (throws if not a real LayerControl).
 */
const requireLayerAPI = (
  componentName: string,
  T: (key: string) => string,
  map: L.Map,
): LayerAPI => {
  const log = createLogger(componentName);
  const api = map.foliplus?.LayerAPI;
  if (!isLayerControl(api)) {
    const msg = T("no_layercontrol");
    // PERSIST: the message must outlive the thrown error; a partial namespace
    // without the hint API still throws the real error below.
    map.foliplus?.hint?.set(componentName, "", msg, { duration: 0 });
    throw new Error(log.msg(msg));
  }
  // isLayerControl returned true, so `api` is non-null (a real
  // LayerController).  Use the narrowed local to satisfy TS control-flow.
  return api!;
};

export { ensureLayerAPI, isLayerControl, requireLayerAPI };
