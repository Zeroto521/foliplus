// core/layer/runtime/filterRuntime — per-map owner of the internal filter store
// and the LayerAPI filter slot implementation.
//
// One runtime per map (WeakMap). The internal FilterStore still owns host
// registration, declarations, persistence through the injected adapter and the
// normalize -> compare -> commit -> apply -> publish funnel. This module is the
// ONLY public-facing boundary over it: every plugin (first-party included)
// reaches filters through LayerAPI's registerFilterHost / setFilterDeclaration /
// getFilterValue / getFilterSlot / getFilterModel / dispatch(filter*) members
// (the internal store keeps its own getFilter read).
// Host callbacks are isolated here: a throwing callback is reported to
// map.foliplus.onError and answered as `filter.hostError`, never rethrown into
// another plugin.
import {
  FILTER_KIND,
  FILTER_OP,
  type LayerFilter,
  type LayerFilterModel,
  deepFreezeFilter,
} from "../model/filterAst.js";
import type { FilterStoreAdapter } from "../model/filterSource.js";
import {
  FILTER_HOST_CONTRACT_VERSION,
  LAYER_COMMAND,
  LAYER_REASON,
} from "../query/public.js";
import type {
  FilterHostRegistration,
  LayerDispatchResult,
  LayerFilterCommandUnion,
  LayerFilterSlot,
} from "../query/type.js";
import {
  FilterHostFailure,
  type FilterStore,
  createFilterStore,
  memoryAdapter,
} from "./filterStore.js";
import {
  EVENTS,
  ORIGIN_KIND,
  PROGRAMMATIC_VIA,
  ensureEvents,
  publish,
} from "#core/event/index.js";
import { isFiniteNumber } from "#core/value/index.js";
import { createLogger } from "#platform/log.js";

const log = createLogger("filterRuntime");

const FAIL = LAYER_REASON.filter;

/** One of the published `filter.*` failure reasons. */
type FilterFailureReason =
  (typeof LAYER_REASON.filter)[keyof typeof LAYER_REASON.filter];

const fail = (reason: FilterFailureReason): LayerDispatchResult => ({
  ok: false,
  reason,
});

/** Structural validation of a caller-supplied filter value (JS callers are
 *  outside the type system). `undefined` is the legal "no filter". */
const isFilterInput = (value: unknown, depth = 0): boolean => {
  if (value === undefined) return true;
  if (depth > 64 || typeof value !== "object" || value === null) return false;
  const node = value as Record<string, unknown>;
  const kind = node.kind;
  if (kind === FILTER_KIND.ATOM) {
    if (typeof node.field !== "string" || node.field.length === 0) return false;
    const op = node.op;
    if (op === FILTER_OP.BETWEEN) {
      const range = node.range;
      return (
        Array.isArray(range) &&
        range.length === 2 &&
        range.every(bound => isFiniteNumber(bound))
      );
    }
    if (op === FILTER_OP.EQ || op === FILTER_OP.NE) {
      return isFiniteNumber(node.value);
    }
    if (op === FILTER_OP.IN) {
      return Array.isArray(node.values) && node.values.every(v => isFiniteNumber(v));
    }
    return false;
  }
  if (kind === FILTER_KIND.ENUM) {
    return (
      typeof node.field === "string" &&
      node.field.length > 0 &&
      Array.isArray(node.values) &&
      node.values.every(v => typeof v === "string")
    );
  }
  if (kind === "and" || kind === "or") {
    return (
      Array.isArray(node.children) &&
      node.children.every(child => isFilterInput(child, depth + 1))
    );
  }
  return false;
};

/** The public LayerAPI filter face over one map's internal store. */
interface FilterRuntime {
  bindAdapter(adapter: FilterStoreAdapter): void;
  releaseAdapter(adapter: FilterStoreAdapter): void;
  registerFilterHost(registration: FilterHostRegistration): () => void;
  setDeclaration(layerId: string, source: string, declared: LayerFilter): void;
  getFilter(layerId: string, source: string): LayerFilter | undefined;
  getFilterSlot(layerId: string, source: string): LayerFilterSlot | null;
  getFilterModel(layerId: string, source: string): LayerFilterModel | null;
  /** Internal layer-existence probe for the lightweight LayerAPI runtime. */
  hasLayerState(layerId: string): boolean;
  /** Content changed: drop each host's memo and replay its committed filter.
   *  No-op for an unknown layer or source; host failures stay isolated. */
  invalidateContent(layerId: string): void;
  /** Whether the layer owns or declares any actual filter value (a bare
   *  registered host with no value/declaration is not droppable state). */
  hasFilterState(layerId: string): boolean;
  /** Internal fixture seam: registered source names for one layer. */
  sources(layerId: string): readonly string[];
  /** Internal fixture seam: seed an owned persisted value without callbacks. */
  restore(layerId: string, source: string, filter: LayerFilter): void;
  dispatchFilter(
    command: LayerFilterCommandUnion,
    layerExists: (id: string) => boolean,
  ): LayerDispatchResult;
}

const nonEmpty = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

/** Detach a host-provided pure-data value (dimension/field options) into a
 *  deeply frozen copy. The host keeps its own arrays/objects; a consumer can
 *  never mutate the owner's cache through the read model. */
const freezePlainData = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return Object.freeze(value.map(item => freezePlainData(item)));
  }
  if (value !== null && typeof value === "object") {
    const copy: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) copy[key] = freezePlainData(item);
    return Object.freeze(copy);
  }
  return value;
};

/** The public model is a deeply frozen pure-data snapshot: the filter AST is
 *  the stored frozen reference, while dimensions/fields are detached frozen
 *  copies of what the host returned. */
const freezeFilterModel = (model: LayerFilterModel): LayerFilterModel =>
  Object.freeze({
    ...model,
    dimensions: freezePlainData(model.dimensions) as LayerFilterModel["dimensions"],
    filter: deepFreezeFilter(model.filter),
    ...(model.fields !== undefined
      ? { fields: freezePlainData(model.fields) as LayerFilterModel["fields"] }
      : {}),
  });

const createRuntime = (map: L.Map): FilterRuntime => {
  const store: FilterStore = createFilterStore(map, memoryAdapter());
  const events = ensureEvents(map);
  /** Layer ids whose filter state changed in the current dispatch, emitted
   *  once when the outermost dispatch unwinds. A host's apply can dispatch a
   *  nested filter command (the Heatmap render revalidates inside its own
   *  apply), so emitting per arm would announce the same user operation twice.
   *  A Set keeps the first-change order and collapses repeats. */
  const pendingChanges = new Set<string>();
  let dispatchDepth = 0;
  const flushChanges = (): void => {
    if (dispatchDepth > 0) return;
    const ids = [...pendingChanges];
    pendingChanges.clear();
    for (const id of ids) {
      publish(
        events,
        EVENTS.LAYER_FILTER_CHANGED,
        { id },
        { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.SELF },
      );
    }
  };
  /** Run one store write and record its layer for the outer dispatch's single
   *  notification. A host failure after the commit still records: the value
   *  stands (no rollback) and subscribers must see the committed state. */
  const runNotified = (layerId: string, run: () => boolean): boolean => {
    dispatchDepth += 1;
    try {
      try {
        const changed = run();
        if (changed) pendingChanges.add(layerId);
        return changed;
      } catch (error) {
        if (error instanceof FilterHostFailure && error.committed) {
          pendingChanges.add(layerId);
        }
        throw error;
      }
    } finally {
      dispatchDepth -= 1;
      flushChanges();
    }
  };

  /** The only place a filter diagnostic reaches the map's error hook. The hook
   *  is foreign code too: a broken one is worse than none, so it never escapes
   *  back into the plugin that reported the failure. */
  const reportError = (reason: FilterFailureReason, error: unknown): void => {
    try {
      map.foliplus?.onError?.(reason, error);
    } catch {
      // A broken diagnostic hook is worse than none.
    }
  };

  const reportHostFailure = (failure: FilterHostFailure): void => {
    log.warn(
      `filter host ${failure.operation} failed for ${failure.layerId}/${failure.source} — isolated`,
      failure.cause,
    );
    reportError(FAIL.HOST_ERROR, failure.cause);
  };

  const guarded = <T>(run: () => T, fallback: T): T => {
    try {
      return run();
    } catch (error) {
      if (error instanceof FilterHostFailure) {
        reportHostFailure(error);
        return fallback;
      }
      throw error;
    }
  };

  const registerFilterHost = (registration: FilterHostRegistration): (() => void) => {
    const host = registration?.host;
    if (
      registration?.contractVersion !== FILTER_HOST_CONTRACT_VERSION ||
      !nonEmpty(registration?.layerId) ||
      !nonEmpty(registration?.source) ||
      !host ||
      typeof host.normalize !== "function" ||
      typeof host.apply !== "function" ||
      typeof host.invalidate !== "function"
    ) {
      log.warn(
        `ignored invalid filter host registration for ${String(registration?.layerId)}/${String(registration?.source)}`,
      );
      return () => undefined;
    }
    const { layerId, source } = registration;
    let disposed = false;
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      // Identity-checked: an old disposer never removes a replacement host.
      store.unregisterHost(layerId, source, host);
    };
    const accepted = store.registerHost(layerId, source, host, dispose);
    if (accepted === undefined) {
      log.warn(
        `refused filter host for ${layerId}/${source}: the source is already owned by another host`,
      );
      reportError(
        FAIL.HOST_CONFLICT,
        new Error(
          log.msg(
            `filter host conflict for ${layerId}/${source}: unregister the current host first`,
          ),
        ),
      );
      return () => undefined;
    }
    return accepted;
  };

  const dispatchFilter = (
    command: LayerFilterCommandUnion,
    layerExists: (id: string) => boolean,
  ): LayerDispatchResult => {
    const { id } = command;
    switch (command.kind) {
      case LAYER_COMMAND.FILTER: {
        if (!nonEmpty(command.source)) return fail(FAIL.UNKNOWN_SOURCE);
        if (!isFilterInput(command.value)) return fail(FAIL.INVALID_VALUE);
        const sourceKnown =
          store.hasHost(id, command.source) ||
          store.getDeclaration(id, command.source) !== undefined;
        if (!layerExists(id) && !sourceKnown) return fail(FAIL.UNKNOWN_LAYER);
        if (!sourceKnown) return fail(FAIL.UNKNOWN_SOURCE);
        return guarded(() => {
          const changed = runNotified(id, () =>
            store.setFilter(id, command.source, command.value),
          );
          return { ok: true as const, changed };
        }, fail(FAIL.HOST_ERROR));
      }
      case LAYER_COMMAND.FILTER_RESET: {
        if (command.source === undefined) {
          if (!layerExists(id)) return fail(FAIL.UNKNOWN_LAYER);
          return guarded<LayerDispatchResult>(() => {
            runNotified(id, () => store.reset(id));
            return { ok: true as const };
          }, fail(FAIL.HOST_ERROR));
        }
        const source = command.source;
        if (!nonEmpty(source)) return fail(FAIL.UNKNOWN_SOURCE);
        const known =
          store.hasHost(id, source) ||
          store.isOwned(id, source) ||
          store.getDeclaration(id, source) !== undefined ||
          store.sources(id).includes(source);
        if (!layerExists(id) && !known) return fail(FAIL.UNKNOWN_LAYER);
        if (!known) return fail(FAIL.UNKNOWN_SOURCE);
        return guarded<LayerDispatchResult>(() => {
          runNotified(id, () => store.reset(id, source));
          return { ok: true as const };
        }, fail(FAIL.HOST_ERROR));
      }
      case LAYER_COMMAND.FILTER_DROP: {
        if (!nonEmpty(command.source)) return fail(FAIL.UNKNOWN_SOURCE);
        const hasState =
          store.hasHost(id, command.source) ||
          store.isOwned(id, command.source) ||
          store.getDeclaration(id, command.source) !== undefined ||
          store.sources(id).includes(command.source);
        if (!hasState) {
          return layerExists(id) ? fail(FAIL.NOT_HOST_OWNER) : fail(FAIL.UNKNOWN_LAYER);
        }
        runNotified(id, () => store.drop(id, command.source));
        return { ok: true };
      }
      case LAYER_COMMAND.FILTER_REVALIDATE: {
        if (!nonEmpty(command.source)) return fail(FAIL.UNKNOWN_SOURCE);
        if (!store.hasHost(id, command.source)) {
          return layerExists(id) ? fail(FAIL.NOT_HOST_OWNER) : fail(FAIL.UNKNOWN_LAYER);
        }
        return guarded<LayerDispatchResult>(() => {
          const changed = runNotified(id, () => store.revalidate(id, command.source));
          return { ok: true as const, changed };
        }, fail(FAIL.HOST_ERROR));
      }
      default:
        return { ok: false, reason: LAYER_REASON.dispatch.UNSUPPORTED };
    }
  };

  const runtime: FilterRuntime = {
    bindAdapter(adapter) {
      store.setAdapter(adapter);
    },
    releaseAdapter(adapter) {
      store.releaseAdapter(adapter);
    },
    registerFilterHost,
    setDeclaration(layerId, source, declared) {
      if (!nonEmpty(layerId) || !nonEmpty(source)) return;
      if (declared !== undefined && !isFilterInput(declared)) {
        log.warn(`ignored invalid filter declaration for ${layerId}/${source}`);
        return;
      }
      store.setDeclaration(layerId, source, declared);
    },
    getFilter(layerId, source) {
      if (!nonEmpty(layerId) || !nonEmpty(source)) return undefined;
      return deepFreezeFilter(store.getFilter(layerId, source));
    },
    getFilterSlot(layerId, source) {
      if (!nonEmpty(layerId) || !nonEmpty(source)) return null;
      const declared = deepFreezeFilter(store.getDeclaration(layerId, source));
      const owned = store.isOwned(layerId, source);
      if (!store.hasHost(layerId, source) && !owned && declared === undefined) {
        return null;
      }
      const value = deepFreezeFilter(store.getFilter(layerId, source));
      return Object.freeze({
        layerId,
        source,
        declared,
        owned,
        value,
        resolved: value,
      });
    },
    getFilterModel(layerId, source) {
      if (!nonEmpty(layerId) || !nonEmpty(source)) return null;
      if (!store.hasHost(layerId, source)) return null;
      return guarded(() => freezeFilterModel(store.filterModel(layerId, source)), null);
    },
    sources(layerId) {
      return store.sources(layerId);
    },
    hasLayerState(layerId) {
      return store.hasLayerState(layerId);
    },
    invalidateContent(layerId) {
      if (!nonEmpty(layerId)) return;
      // The store runs every host of the layer before it surfaces the first
      // failure; this boundary reports that failure and absorbs it, so a
      // content change in one plugin never throws into the caller and never
      // skips another host's replay.
      guarded<void>(() => store.invalidateLayer(layerId), undefined);
    },
    hasFilterState(layerId) {
      if (!nonEmpty(layerId)) return false;
      return store
        .sources(layerId)
        .some(
          source =>
            store.isOwned(layerId, source) ||
            store.getDeclaration(layerId, source) !== undefined,
        );
    },
    restore(layerId, source, filter) {
      store.restore(layerId, source, filter);
    },
    dispatchFilter,
  };
  return runtime;
};

const runtimes = new WeakMap<L.Map, FilterRuntime>();
const filterFaces = new WeakMap<L.Map, LayerFilterFace>();

/** The map's single filter runtime; created on first use (in-memory seam). */
const ensureFilterRuntime = (map: L.Map): FilterRuntime => {
  const existing = runtimes.get(map);
  if (existing) return existing;
  const runtime = createRuntime(map);
  runtimes.set(map, runtime);
  return runtime;
};

/** Bind one persistence adapter (the LayerDoc filter segment) and return the
 *  runtime. Core-internal: `core/layer/api` binds it when a real LayerControl
 *  mounts and releases it when that control leaves. */
const bindFilterPersistence = (
  map: L.Map,
  adapter: FilterStoreAdapter,
): FilterRuntime => {
  const runtime = ensureFilterRuntime(map);
  runtime.bindAdapter(adapter);
  return runtime;
};

/** The filter slot implementation the LayerAPI owner delegates to. The
 *  persistence binding, the fixture seams and the raw store stay behind it: a
 *  consumer never names the runtime. */
type LayerFilterFace = Pick<
  FilterRuntime,
  | "registerFilterHost"
  | "setDeclaration"
  | "getFilter"
  | "getFilterSlot"
  | "getFilterModel"
  | "dispatchFilter"
  | "hasFilterState"
> & {
  /** Whole-layer reset: release every host registration and clear the
   *  declarations and stored intents of one layer. Returns whether owned or
   *  declared state existed (a bare host is not state). */
  resetLayer(layerId: string): boolean;
};

const createFilterFace = (runtime: FilterRuntime): LayerFilterFace => ({
  registerFilterHost: runtime.registerFilterHost,
  setDeclaration: runtime.setDeclaration,
  getFilter: runtime.getFilter,
  getFilterSlot: runtime.getFilterSlot,
  getFilterModel: runtime.getFilterModel,
  dispatchFilter: runtime.dispatchFilter,
  hasFilterState: runtime.hasFilterState,
  resetLayer(layerId) {
    const had = runtime.hasFilterState(layerId);
    runtime.dispatchFilter(
      { kind: LAYER_COMMAND.FILTER_RESET, id: layerId },
      () => true,
    );
    return had;
  },
});

/** The map's filter slot implementation: the one filter face the mounted
 *  LayerAPI owner delegates to. Created with the runtime, so it is available
 *  before the control registers. */
const layerFilterFaceOf = (map: L.Map): LayerFilterFace => {
  const existing = filterFaces.get(map);
  if (existing) return existing;
  const face = createFilterFace(ensureFilterRuntime(map));
  filterFaces.set(map, face);
  return face;
};

export { bindFilterPersistence, ensureFilterRuntime, layerFilterFaceOf };
