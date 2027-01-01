// control/LayerControl/domain/filterHost — one generic filter host: registration, committed writes and hidden-class projection.
//
// The value domain and the snapshot-to-dimension mapping are core facts
// (isFilterableValue / featuresToDimensions); everything stateful here is a
// single injected owner from the controller: the public LayerApi filter slot, the hidden
// index, the leaf element cache, the frame batch and the two per-id caches.
// No second cache, no second write point, no chrome vocabulary in core.
import type { LayerUI } from "../ui/index.js";
import type { FilterCache } from "./filterCache.js";
import type { EventBus } from "#core/event/index.js";
import {
  FILTER_HOST_CONTRACT_VERSION,
  FILTER_SOURCE,
  type FilterDimension,
  type FilterSourceHost,
  LAYER_COMMAND,
  type LabelAwareLayer,
  type LayerApi,
  type LayerFilter,
  type LayerFilterFeatures,
  type LayerRegistry,
  RECURSION,
  builtinFilterHostRegistration,
  type createLeafElementCache,
  type createLeafHiddenIndex,
  featuresToDimensions,
  filterLeafSet,
  invalidateFilterLeafSet,
  isFilterableValue,
  safeRead,
} from "#core/layer/index.js";
import { internalLayers, isGroupLike } from "#core/leafletAdapter.js";
import { leafProperties } from "#core/value/index.js";
import type { FrameBatch } from "#platform/frameBatch.js";

type ProbeCache = Map<string, { revision: number; has: boolean }>;

/** Mutable runtime objects the host owns and writes: the filter store
 *  binding, the hidden-element index, the leaf class cache, the probe cache
 *  and the frame batch. State never leaves the host as a whole. */
type FilterHostState = {
  readonly hiddenIndex: ReturnType<typeof createLeafHiddenIndex>;
  readonly leafClassCache: ReturnType<typeof createLeafElementCache>;
  readonly probeCache: ProbeCache;
  readonly frame: Pick<FrameBatch<string, LayerFilter | undefined>, "flushNow">;
};

/** Cross-domain read-only services injected by the composition root; the host
 *  does not own their lifecycle. */
type FilterHostPorts = {
  readonly layerRegistry: LayerRegistry;
  readonly events: EventBus;
  /** The UI is attached after construction; never captured as a stale value. */
  readonly getUI: () => LayerUI | undefined;
  readonly getLayer: (id: string) => L.Layer | undefined;
  readonly getFeatures: (id: string) => LayerFilterFeatures | null;
  /** The per-layer derived snapshot cache and its content revision. */
  readonly cache: FilterCache;
  /** The public LayerApi face this host registers/writes through. */
  readonly layerApiOf: () => LayerApi;
  /** Panel class token, injected: core never learns chrome vocabulary. */
  readonly filterClass: string;
  readonly probeK: number;
  readonly enumOptionLimit: number;
};

/** The composition root's full injection is exactly the two halves: every
 *  field has one home and no third list has to be kept in sync. */
type FilterHostDeps = FilterHostState & FilterHostPorts;

type FilterHost = {
  ensureHost(id: string): void;
  disposeHost(id: string): void;
  /** Dispose of every generic host this control registered (teardown). */
  disposeHosts(): void;
  hasFields(id: string): boolean;
  dimensions(id: string): FilterDimension[];
  counts(id: string): { kept: number; total: number };
  commit(id: string, filter: LayerFilter | undefined): void;
  applyClass(id: string, filter: LayerFilter | undefined, forceAll?: boolean): void;
  replay(id: string): void;
  contentChanged(id: string): void;
};

/** One layer's cached generic host: the stable object the store compares on
 *  idempotent re-registration, plus the latest disposer the store returned. */
type HostRegistration = {
  readonly host: FilterSourceHost;
  dispose: () => void;
};

const createFilterHost = (deps: FilterHostDeps): FilterHost => {
  /** Bounded presence scan over a layer's geometry leaves. A private recursion
   *  (not walkLeaf / someLeaf): the probe must keep scanning up to probeK
   *  leaves even after a non-matching leaf, so a 50k layer is never walked in
   *  full for a menu row render. */
  const scanGenericFields = (layer: L.Layer): boolean => {
    let seen = 0;
    let has = false;
    const walk = (node: L.Layer, depth: number): boolean => {
      if (depth > RECURSION.LAYER_DEPTH) return false;
      if (isGroupLike(node as Parameters<typeof isGroupLike>[0])) {
        const kids: L.Layer[] =
          safeRead(() => {
            const tn = node as Parameters<typeof internalLayers>[0];
            const found: L.Layer[] = [];
            if (typeof tn.eachLayer === "function") tn.eachLayer(k => found.push(k));
            else found.push(...Object.values(internalLayers(tn)!));
            return found;
          }) ?? [];
        for (const kid of kids) {
          if (walk(kid, depth + 1)) return true;
          if (seen >= deps.probeK) return false;
        }
        return false;
      }
      seen++;
      if ((node as LabelAwareLayer).isLabel) return false;
      const props = leafProperties(node);
      if (!props) return false;
      for (const raw of Object.values(props)) {
        if (isFilterableValue(raw)) {
          has = true;
          return true;
        }
      }
      return false;
    };
    walk(layer, 0);
    return has;
  };

  /** Tier1 presence probe: a cached filterFeatures row is authoritative at
   *  its revision, otherwise the bounded scan decides. */
  const hasFields = (id: string): boolean => {
    const layer = deps.getLayer(id);
    if (!layer) return false;
    const revision = deps.cache.getRevision(id);
    const cached = deps.probeCache.get(id);
    if (cached?.revision === revision) return cached.has;
    const features = deps.cache.getFeatures(id);
    if (
      features &&
      (features.numericFields.length > 0 || features.enumFields.length > 0)
    ) {
      deps.probeCache.set(id, { revision, has: true });
      return true;
    }
    const has = scanGenericFields(layer);
    deps.probeCache.set(id, { revision, has });
    return has;
  };

  /** Tier2 dimensions: the shared cached snapshot, never a second walk. */
  const dimensions = (id: string): FilterDimension[] => {
    const features = deps.getFeatures(id);
    return features
      ? featuresToDimensions(features, { enumOptionLimit: deps.enumOptionLimit })
      : [];
  };

  /** Field-picker options from the same cached snapshot. */
  const fields = (
    id: string,
  ): readonly { value: string; label: string; isNumeric: boolean }[] => {
    const features = deps.getFeatures(id);
    if (!features) return [];
    return [
      ...features.numericFields.map(field => ({
        value: field,
        label: field,
        isNumeric: true,
      })),
      ...features.enumFields.map(field => ({
        value: field,
        label: field,
        isNumeric: false,
      })),
    ];
  };

  /** Tier2 kept/total from the same snapshot and the same leaf-set memo. */
  const counts = (id: string): { kept: number; total: number } => {
    const features = deps.getFeatures(id);
    if (!features) return { kept: 0, total: 0 };
    const filter =
      deps.layerApiOf().getFilterValue(id, FILTER_SOURCE.GENERIC) ?? undefined;
    const hidden = filterLeafSet(features.features, filter, {
      revision: deps.cache.getRevision(id),
    });
    let kept = features.total;
    for (const feature of features.features) {
      if (hidden.has(feature.leaf)) kept--;
    }
    return { kept, total: features.total };
  };

  const clearClass = (id: string): void => {
    deps.hiddenIndex.clearFilter(id);
    deps.hiddenIndex.project(id, [], deps.filterClass, deps.leafClassCache);
  };

  /** Replace only the Filter bit, preserving Fold/Visibility/Marker facts;
   *  the class diff stays O(changed leaves). */
  const applyClass = (
    id: string,
    filter: LayerFilter | undefined,
    forceAll = false,
  ): void => {
    // Before attach there is no snapshot and no builder: the constructor's
    // declared-filter replay is intentionally a no-op until layeradd.
    if (!deps.getUI()) {
      clearClass(id);
      return;
    }
    const features = deps.getFeatures(id);
    if (!features) {
      clearClass(id);
      return;
    }
    const hidden = filterLeafSet(features.features, filter, {
      revision: deps.cache.getRevision(id),
    });
    deps.hiddenIndex.replaceFilter(id, features.features, hidden);
    deps.hiddenIndex.project(
      id,
      features.features,
      deps.filterClass,
      deps.leafClassCache,
      forceAll,
    );
  };

  /** One stable host object per layer id plus its latest disposer. The store
   *  owns whether a host is registered (its `hasHost` is the only authority);
   *  this map never answers that question. It exists so an idempotent
   *  re-registration hands back the same host object the store compares on,
   *  and so a whole-layer reset in the store is followed by a fresh
   *  registration on the next ensure. */
  const hostRegistrations = new Map<string, HostRegistration>();

  /** The generic host callbacks for one layer id. Stable for the lifetime of
   *  the cache entry: the store's idempotent re-registration compares host
   *  identity, so a new object after a reset would be refused as a conflict. */
  const createGenericHost = (id: string): FilterSourceHost => ({
    normalize: (filter: LayerFilter) => filter,
    apply: (filter: LayerFilter) => applyClass(id, filter),
    invalidate: () => invalidateFilterLeafSet(deps.cache.getFeatures(id)?.features),
    dimensions: () => dimensions(id),
    counts: () => counts(id),
    fields: () => fields(id),
  });

  /** Ensure the layer's generic host is registered in the store. The store
   *  answers an idempotent registration with its existing disposer; after a
   *  whole-layer reset disposed of it, the same host object registers again and
   *  a fresh disposer comes back. Never short-circuit on a local flag: that
   *  flag would be a second authority that the reset does not update. */
  const ensureHost = (id: string): void => {
    let cached = hostRegistrations.get(id);
    if (cached === undefined) {
      cached = { host: createGenericHost(id), dispose: () => undefined };
      hostRegistrations.set(id, cached);
    }
    cached.dispose = deps.layerApiOf().registerFilterHost(
      // This control is the first-party owner of the reserved generic slot.
      builtinFilterHostRegistration({
        layerId: id,
        source: FILTER_SOURCE.GENERIC,
        contractVersion: FILTER_HOST_CONTRACT_VERSION,
        host: cached.host,
      }),
    );
  };

  /** Dispose of one layer's generic host. A deleted layer's id may be registered
   *  again (component-owned ids stay registerable), and a leftover host would
   *  make `registerFilterHost` refuse the fresh registration. */
  const disposeHost = (id: string): void => {
    const cached = hostRegistrations.get(id);
    if (cached === undefined) return;
    hostRegistrations.delete(id);
    cached.dispose();
  };

  /** The store outlives the control: drop the generic hosts so a recreated
   *  control (or another one) is not refused a slot this control no longer
   *  serves. */
  const disposeHosts = (): void => {
    const cached = [...hostRegistrations.values()];
    hostRegistrations.clear();
    for (const entry of cached) entry.dispose();
  };

  /** The committed write funnel: the store owns normalize/persist/invalidate/
   *  apply/publish, and reset deletes intent. The registry row is deliberately
   *  not written: the committed value lives in the store (which falls back to
   *  the declared channel), never as a second copy on LayerInfo. */
  const commit = function commit(id: string, filter: LayerFilter | undefined): void {
    ensureHost(id);
    // A filter is a count input: the row's kept count and the aggregate table
    // read it, so the one version writer must run exactly once per landed
    // write. An unchanged value does not bump (the store reports the no-op).
    const api = deps.layerApiOf();
    if (filter === undefined) {
      if (
        api.dispatch({
          kind: LAYER_COMMAND.FILTER_RESET,
          id,
          source: FILTER_SOURCE.GENERIC,
        }).ok
      ) {
        deps.getUI()?.bumpPanelVersion();
      }
    } else {
      const result = api.dispatch({
        kind: LAYER_COMMAND.FILTER,
        id,
        source: FILTER_SOURCE.GENERIC,
        value: filter,
      });
      if (result.ok && result.isChanged === true) {
        deps.getUI()?.bumpPanelVersion();
      }
    }
  };

  /** Re-apply after DOM elements were recreated; an unfiltered layer is
   *  skipped, a cleared filter re-applies no-hidden. */
  const replay = (id: string): void => {
    deps.frame.flushNow();
    const filter = deps.layerApiOf().getFilterValue(id, FILTER_SOURCE.GENERIC);
    if (filter == null) return;
    applyClass(id, filter, true);
  };

  /** The content funnel's cascade: one content change moves the feature
   *  snapshot, the leaf-set memo and the applied filter classes together. */
  const contentChanged = (id: string): void => {
    invalidateFilterLeafSet(deps.cache.invalidate(id));
    replay(id);
  };

  return {
    ensureHost,
    disposeHost,
    disposeHosts,
    hasFields,
    dimensions,
    counts,
    commit,
    applyClass,
    replay,
    contentChanged,
  };
};

export { createFilterHost };
