// core/layer/runtime/filterStore — internal per-layer, multi-source filter host orchestration.
//
// A map hosts several filter-capable surfaces (a data-layer's feature filter,
// a measurement type filter, an aggregation include set). Each used to own its
// own storage key, its own ownership flag and its own reset path, so adding a
// surface meant re-wiring persistence by hand. This module is the single
// runtime home for that state: one host registry, one declaration table and one
// write funnel. It does NOT persist. The injected adapter reads and writes
// LayerDoc.layers[id].filter[source], so the layer document is the only persisted intent record.
//
// A surface registers the variant bits it owns — how to normalize a candidate
// into its domain, where to write the committed filter (the carrier), and the
// optional side effects (publish / dimensions / counts). It does NOT persist
// and it does NOT clear: read, write and reset all go through this store, so
// there is no per-surface key to assemble and no per-surface teardown to
// forget. That is the whole point — the persistence lifecycle is not a
// surface concern, so it is not a surface callback.
//
// No DOM, no Leaflet. The host's `apply` is the only carrier the store
// touches, and the surface decides what that means (item visibility, an
// aggregation include set, a leaf hidden-class write).
import {
  clearFilterCondition,
  clearFilterConditions,
  isFilterConditionOwned,
  writeFilterCondition,
} from "../command/filter.js";
import { deepFreezeFilter } from "../model/filterAst.js";
import {
  filterNamespaceOf,
  projectFilterSlots,
  resolveFilterIntent,
} from "../model/filterIntent.js";
import type {
  FilterSourceHost,
  FilterStore,
  FilterStoreAdapter,
} from "../model/filterSource.js";
import type { LayerFilter } from "../model/type.js";
import type {
  FilterNamespace,
  FilterRecord,
  ResolvedFilterIntent,
} from "../model/type.js";
import { filtersEqual } from "../resolve/filterEval.js";
import { createLogger } from "#platform/log.js";

const log = createLogger("filterStore");

/** A throwing host callback, wrapped so the public LayerApi can isolate it
 *  without leaking the callback exception into another plugin. Never escapes
 *  the core runtime boundary. */
class FilterHostFailure extends Error {
  constructor(
    readonly layerId: string,
    readonly source: string,
    readonly operation: string,
    readonly cause: unknown,
    /** Whether the store had already committed the new value when the host
     *  callback threw. The committed state stands (there is no rollback), so
     *  the caller still owes the change notification. */
    readonly committed = false,
  ) {
    super(log.msg(`filter host ${operation} failed for ${layerId}/${source}`));
    this.name = "FilterHostFailure";
  }
}

const invokeHost = <T>(
  layerId: string,
  source: string,
  operation: string,
  run: () => T,
  committed = false,
): T => {
  try {
    return run();
  } catch (error) {
    throw new FilterHostFailure(layerId, source, operation, error, committed);
  }
};

/** One host registration: the surface's variant bits plus its teardown. The
 *  teardown is mutable because an idempotent re-registration may be the first
 *  one to supply it. */
interface HostEntry {
  readonly host: FilterSourceHost;
  dispose?: () => void;
}

/** A plain in-memory adapter. The store is created with one, but it only seeds
 *  the standalone session: from then on the session owns the record and this
 *  adapter is neither read nor written. Never writes storage. */
const memoryAdapter = (): FilterStoreAdapter => {
  let record: FilterRecord | undefined;
  return {
    read: () => record,
    write: next => {
      record = next;
    },
  };
};

/** Overlay the records of a transient in-memory stand-in onto the adapter a
 *  controller just bound. Per-source slots are keyed by layer and namespace, so
 *  a standalone write wins over an older persisted value for the same slot
 *  while other layers/sources already stored in the LayerDoc are preserved. */
const mergeRecords = (
  base: FilterRecord | undefined,
  overlay: FilterRecord,
): FilterRecord => {
  const merged: FilterRecord = { ...(base ?? {}) };
  for (const [layerId, slots] of Object.entries(overlay)) {
    merged[layerId] = { ...(merged[layerId] ?? {}), ...slots };
  }
  return merged;
};

/** The standalone working record plus its difference from the next bound
 *  document: the slots it touched (a slot absent from the record is a delete),
 *  the layers it cleared whole, and whether it is a released controller's
 *  complete snapshot rather than a delta. One object, so a reader sees one
 *  truth and one overlay.
 *
 *  While a controller is bound this record is `undefined` and the controller's
 *  document is the working copy; binding clears it and releasing refills it. */
interface Session {
  record: FilterRecord | undefined;
  touched: Array<{ layerId: string; source: string; namespace: FilterNamespace }>;
  wholeCleared: string[];
  authoritative: boolean;
}

const newSession = (record?: FilterRecord): Session => ({
  record,
  touched: [],
  wholeCleared: [],
  authoritative: false,
});

/** What binding a controller must do with the standalone session: the record
 *  to store and whether storing it is necessary at all. */
interface Reconciliation {
  readonly record: FilterRecord | undefined;
  readonly write: boolean;
}

/** Fold a standalone session into the document of the controller about to be
 *  bound. Pure: no adapter, no store state. `carried` is the standalone
 *  record; `session` says which of its slots are deliberate (a write or a
 *  clear) and whether it replaces the document wholesale. */
const reconcileRecords = (
  base: FilterRecord | undefined,
  carried: FilterRecord | undefined,
  session: Session,
): Reconciliation => {
  const hasCarried = carried !== undefined && Object.keys(carried).length > 0;
  const overlay = hasCarried ? carried : undefined;
  if (session.authoritative) {
    // A released controller's complete document is the latest truth.
    return { record: carried, write: true };
  }
  if (
    overlay === undefined &&
    session.touched.length === 0 &&
    session.wholeCleared.length === 0
  ) {
    // Nothing changed while standalone: the controller document is already it.
    return { record: base, write: false };
  }
  let merged: FilterRecord | undefined =
    overlay !== undefined
      ? mergeRecords(base, overlay)
      : base
        ? { ...base }
        : undefined;
  // Whole-layer clears drop every old LayerDoc slot for that layer; a later
  // standalone write to the same layer (present in `overlay`) replaces the old
  // layer instead of merging with it.
  for (const layerId of session.wholeCleared) {
    const layerSlots = overlay?.[layerId];
    if (layerSlots !== undefined && Object.keys(layerSlots).length > 0) {
      // `merged` is an object here: layerSlots implies overlay, which set
      // merged to mergeRecords(...) above, and an earlier clear only deletes
      // its own layer, never the overlay's. `?? {}` is a defensive fallback,
      // not a reachable branch (s21 review).
      merged = { ...(merged ?? {}), [layerId]: { ...layerSlots } };
    } else {
      const cleared = clearFilterConditions(merged ?? {}, layerId);
      merged = Object.keys(cleared).length > 0 ? cleared : undefined;
    }
  }
  // Source-level clears remove exactly the touched namespace when the
  // standalone record no longer owns it; other layers/sources already
  // persisted in the controller's LayerDoc stay untouched.
  for (const { layerId, source, namespace } of session.touched) {
    if (overlay?.[layerId]?.[namespace] !== undefined) continue;
    if (!merged?.[layerId]?.[namespace]) continue;
    const cleared = clearFilterCondition(merged, layerId, source);
    merged = Object.keys(cleared).length > 0 ? cleared : undefined;
  }
  return { record: merged, write: true };
};

const createFilterStore = (
  map: { getContainer: () => { id: string } },
  adapter: FilterStoreAdapter,
): FilterStore => {
  // The map is part of the store's narrow host contract but the carrier is
  // now the layer record, so this factory no longer reads the public id.
  void map;
  /** layerId -> source -> registration. Nested maps, not a separator-joined
   *  string: two caller-supplied ids can never collide, and walking one
   *  layer's hosts is a lookup instead of a prefix scan. One registry serves
   *  every layer and every control; the persisted state lives in the doc. */
  const hosts = new Map<string, Map<string, HostEntry>>();
  /** layerId -> source -> declaration. In-memory only (see setDeclaration). */
  const declarations = new Map<string, Map<string, LayerFilter>>();
  /** Controller adapters in binding order, empty while standalone. The last
   *  one is current; releasing it falls back to the one below, never straight
   *  to memory, so a second controller on the same map cannot cut the first
   *  one's persistence. */
  const adapterStack: FilterStoreAdapter[] = [];
  /** The standalone record and its overlay. A bound controller's document is
   *  the working copy while bound; this is the working copy while standalone. */
  const session: Session = newSession(adapter.read());

  const currentAdapter = (): FilterStoreAdapter | undefined =>
    adapterStack[adapterStack.length - 1];
  const isStandalone = (): boolean => adapterStack.length === 0;

  /** The only writer of the binding stack: push on bind, splice on release.
   *  Keeping both here is what makes the stack's shape one auditable place. */
  const commitBinding = (
    op:
      | { kind: "bind"; adapter: FilterStoreAdapter }
      | { kind: "release"; index: number },
  ): void => {
    if (op.kind === "bind") adapterStack.push(op.adapter);
    else adapterStack.splice(op.index, 1);
  };

  const readFilters = (): FilterRecord | undefined => {
    const bound = currentAdapter();
    return bound ? bound.read() : session.record;
  };

  /** The one way to write the working record: the bound controller document,
   *  or the standalone session when nothing is bound. */
  const writeFilters = (next: FilterRecord | undefined, layerId: string): void => {
    const bound = currentAdapter();
    if (bound) bound.write(next, layerId);
    else session.record = next;
  };
  const namespaceOf = (name: string): FilterNamespace => filterNamespaceOf(name);

  const hostEntry = (layerId: string, source: string): HostEntry | undefined =>
    hosts.get(layerId)?.get(source);

  /** Remove one registration and prune the emptied layer row. The entry is
   *  returned so the caller decides whether its teardown runs. */
  const retireHostEntry = (layerId: string, source: string): HostEntry | undefined => {
    const bySource = hosts.get(layerId);
    const entry = bySource?.get(source);
    if (!bySource || entry === undefined) return undefined;
    bySource.delete(source);
    if (bySource.size === 0) hosts.delete(layerId);
    return entry;
  };

  const touchSource = (layerId: string, source: string): void => {
    if (!isStandalone()) return;
    session.touched.push({
      layerId,
      source,
      namespace: namespaceOf(source),
    });
  };
  const touchWholeLayer = (layerId: string): void => {
    if (isStandalone()) session.wholeCleared.push(layerId);
  };
  const resetOverlay = (): void => {
    session.touched.length = 0;
    session.wholeCleared.length = 0;
  };
  const clearSession = (): void => {
    session.record = undefined;
    resetOverlay();
    session.authoritative = false;
  };

  /** Coerce a tombstone to the carrier's "no filter" value. Ownership stays
   *  with the intent entry, so a declaration cannot re-seed a cleared slot. */
  const carrierValue = (
    value: LayerFilter | null | undefined,
  ): LayerFilter | undefined => (value === null ? undefined : value);

  /** Attach and persist one source entry. Unlike the read path, a write has
   *  to create the namespace here, explicitly, so persistence stays a
   *  write-side concern. */
  const commit = (
    layerId: string,
    name: string,
    next: LayerFilter | undefined,
  ): void => {
    const frozen = deepFreezeFilter(next);
    touchSource(layerId, name);
    writeFilters(writeFilterCondition(readFilters(), layerId, name, frozen), layerId);
  };

  /** Remove one source's persisted value from the record (no apply, no
   *  publish). Shared by `reset` (which then repaints the declaration) and
   *  `drop` (which does not). Returns whether an intent was removed. */
  const dropSource = (layerId: string, source: string): boolean => {
    const filters = readFilters();
    if (!isFilterConditionOwned(filters, layerId, source)) return false;
    touchSource(layerId, source);
    writeFilters(clearFilterCondition(filters, layerId, source), layerId);
    return true;
  };

  /** Release every host registration of one layer. The entry is dropped
   *  BEFORE its disposer runs, so a re-entrant disposer finds nothing and a
   *  stale disposer can never remove a replacement registered afterwards. */
  const disposeHostsOf = (layerId: string): void => {
    const entries = [...(hosts.get(layerId)?.values() ?? [])];
    hosts.delete(layerId);
    for (const entry of entries) entry.dispose?.();
  };

  const store: FilterStore = {
    hasLayerState(layerId) {
      if (hosts.has(layerId)) return true;
      if ((declarations.get(layerId)?.size ?? 0) > 0) return true;
      return readFilters()?.[layerId] !== undefined;
    },
    invalidateLayer(layerId) {
      /** First host failure of this pass. Every host still runs: one broken
       *  surface must not skip the memo drop and replay of the others. */
      let firstFailure: FilterHostFailure | undefined;
      for (const [source, { host }] of [...(hosts.get(layerId) ?? [])]) {
        try {
          invokeHost(layerId, source, "invalidate", () => host.invalidate());
          const current = store.getFilter(layerId, source);
          if (current !== undefined) {
            invokeHost(layerId, source, "apply", () => host.apply(current));
          }
        } catch (error) {
          // Only a host callback is isolated here; a persistence/record error
          // is not this loop's to swallow.
          if (!(error instanceof FilterHostFailure)) throw error;
          firstFailure ??= error;
        }
      }
      if (firstFailure) throw firstFailure;
    },
    setAdapter(next) {
      // A controller binding over a standalone in-memory session inherits that
      // session's pending writes; a second controller binding over another
      // controller keeps its own document (no cross-controller carry-over).
      if (!isStandalone()) {
        commitBinding({ kind: "bind", adapter: next });
        return;
      }
      const carried = session.record;
      // Decide and write before the stack changes: a throwing adapter read or
      // write leaves the store on its previous binding instead of half-bound.
      const decision = reconcileRecords(next.read(), carried, session);
      if (decision.write) next.write(decision.record, "");
      commitBinding({ kind: "bind", adapter: next });
      clearSession();
    },
    releaseAdapter(released) {
      // Identity, not a boolean flag: remove exactly the released binding and
      // restore the one below it. A stale release (a controller tearing down
      // after another rebound the store) leaves the current adapter alone.
      const index = adapterStack.lastIndexOf(released);
      if (index < 0) return;
      const wasCurrent = index === adapterStack.length - 1;
      const currentRecord = wasCurrent ? readFilters() : undefined;
      commitBinding({ kind: "release", index });
      // Returning from a controller to the transient in-memory seam keeps the
      // latest writes available to standalone controls on the same map. A
      // lower controller adapter keeps its own document untouched.
      if (wasCurrent && isStandalone()) {
        // The released controller's document is the latest truth for the
        // standalone fallback: copy it as-is (including a cleared record, so
        // a previous transient value cannot resurrect over a Reset/Clear).
        writeFilters(currentRecord, "");
        session.authoritative = true;
        resetOverlay();
      }
    },
    registerHost(layerId, name, host, dispose) {
      const current = hostEntry(layerId, name);
      if (current !== undefined) {
        if (current.host !== host) {
          // One layer-level channel, one active host. A second surface must
          // unregister the first (or use another source) instead of silently
          // replacing it; the stored value stays with the first host.
          log.warn(`refused second filter host for ${layerId}/${name}`);
          return undefined;
        }
        // The same host registered again: idempotent. A teardown the first
        // registration lacked is adopted; one it already owns stays.
        current.dispose ??= dispose;
        return current.dispose;
      }
      let bySource = hosts.get(layerId);
      if (!bySource) {
        bySource = new Map();
        hosts.set(layerId, bySource);
      }
      bySource.set(name, { host, dispose });
      return dispose;
    },
    unregisterHost(layerId, name, host) {
      // Teardown of a control, not of the source: keep the record and the
      // declaration so a re-add re-registers against the same saved filter.
      // A replaced host's old disposer must not remove its replacement.
      if (host !== undefined && hostEntry(layerId, name)?.host !== host) return;
      retireHostEntry(layerId, name);
    },
    hasHost(layerId, name) {
      return hostEntry(layerId, name) !== undefined;
    },
    getDeclaration(layerId, name) {
      return declarations.get(layerId)?.get(name);
    },
    sources: layerId => {
      const names: string[] = [...(hosts.get(layerId)?.keys() ?? [])];
      // A restored intent carries namespace names that were never registered
      // as hosts. Union those in so the record's sources stay visible.
      for (const source of Object.keys(projectFilterSlots(readFilters()?.[layerId]))) {
        if (!names.includes(source)) names.push(source);
      }
      // Declaration-only slots have no host or persisted record yet still
      // belong to this layer's active filter state (whole-layer drop/reset).
      for (const source of declarations.get(layerId)?.keys() ?? []) {
        if (!names.includes(source)) names.push(source);
      }
      return names;
    },
    setFilter(layerId, name, filter) {
      const host = hostEntry(layerId, name)?.host;
      const hasDeclaration = declarations.get(layerId)?.has(name) ?? false;
      if (!host && !hasDeclaration) return false;
      const current = store.getFilter(layerId, name);
      const owned = store.isOwned(layerId, name);
      // A declaration-only slot has no host to clamp the value: accept the
      // caller's pure value verbatim and persist it as user intent.
      const next = deepFreezeFilter(
        host
          ? invokeHost(layerId, name, "normalize", () => host.normalize(filter))
          : filter,
      );
      // A write that changes nothing is a no-op once the user owns the slot.
      // Clearing a slot that already holds nothing is also not a choice to
      // remember — the declaration may still seed. Every other write is the
      // user taking the slot, including re-affirming a seeded filter.
      if (filtersEqual(next, current) && (owned || next === undefined)) return false;
      commit(layerId, name, next);
      if (host) {
        invokeHost(layerId, name, "invalidate", () => host.invalidate(), true);
        invokeHost(layerId, name, "apply", () => host.apply(next), true);
      }
      return true;
    },
    getFilter(layerId, name) {
      const resolved: ResolvedFilterIntent = resolveFilterIntent(
        readFilters(),
        layerId,
        namespaceOf(name),
        declarations.get(layerId)?.get(name),
      );
      return deepFreezeFilter(carrierValue(resolved.value));
    },
    isOwned(layerId, name) {
      return isFilterConditionOwned(readFilters(), layerId, name);
    },
    restore(layerId, name, filter) {
      // Recover a persisted filter verbatim: value + ownership, no normalize,
      // no apply. The render path owns the draw; `setFilter` is the user op
      // that both normalizes and applies.
      commit(layerId, name, filter);
    },
    resolve(layerId, name, declared) {
      return carrierValue(
        resolveFilterIntent(readFilters(), layerId, namespaceOf(name), declared).value,
      );
    },
    setDeclaration(layerId, name, declared) {
      let bySource = declarations.get(layerId);
      if (declared === undefined) {
        bySource?.delete(name);
        if (bySource?.size === 0) declarations.delete(layerId);
        return;
      }
      if (!bySource) {
        bySource = new Map();
        declarations.set(layerId, bySource);
      }
      bySource.set(name, deepFreezeFilter(declared));
    },
    reset(layerId, source) {
      const filters = readFilters();
      if (source === undefined) {
        // Whole-layer reset: a layer delete. Every surface on this layer goes,
        // including declarations that never reached a persisted record, and
        // every host registration is released: a host left in the registry
        // answers probes for a layer that no longer exists, accepts a late
        // write and resurrects on a same-id re-add. Hosts are not called back:
        // the layer carrier is being torn down and the caller owns the
        // repaint/notification (see guide filterReset).
        const hadState =
          filters?.[layerId] !== undefined ||
          (declarations.get(layerId)?.size ?? 0) > 0;
        disposeHostsOf(layerId);
        declarations.delete(layerId);
        if (!filters?.[layerId]) return hadState;
        touchWholeLayer(layerId);
        writeFilters(clearFilterConditions(filters, layerId), layerId);
        return true;
      }
      if (!isFilterConditionOwned(filters, layerId, source)) return false;
      // Remove the source's intent (shared with `drop`), keeping the
      // declaration — a source reset returns to it (the reset contract).
      dropSource(layerId, source);
      const host = hostEntry(layerId, source)?.host;
      const declared = declarations.get(layerId)?.get(source);
      if (host) {
        invokeHost(layerId, source, "invalidate", () => host.invalidate(), true);
        invokeHost(layerId, source, "apply", () => host.apply(declared), true);
      }
      return true;
    },
    drop(layerId, source) {
      const filters = readFilters();
      const hadValue =
        store.isOwned(layerId, source) ||
        store.getFilter(layerId, source) !== undefined;
      // A departed source is gone: its declaration is stale and must not
      // re-seed a future re-add of the same id. The host must leave the
      // registry too, or an eager-registered surface (a layer's generic
      // filter) stays in the map forever and answers probes for a layer that
      // no longer exists. No apply, no publish (the caller owns the repaint).
      if (isFilterConditionOwned(filters, layerId, source)) {
        touchSource(layerId, source);
        writeFilters(clearFilterCondition(filters, layerId, source), layerId);
      }
      declarations.get(layerId)?.delete(source);
      // Same teardown contract as a whole-layer reset: the entry leaves the
      // registry before its disposer runs, and the registration's resources
      // (not just its map row) are released.
      retireHostEntry(layerId, source)?.dispose?.();
      return hadValue;
    },
    filterModel(layerId, name) {
      const host = hostEntry(layerId, name)?.host;
      const filter = store.getFilter(layerId, name);
      if (!host) return { dimensions: [], filter, kept: 0, total: 0 };
      const dimensions = host.dimensions
        ? invokeHost(layerId, name, "dimensions", () => host.dimensions!())
        : [];
      const counts = host.counts
        ? invokeHost(layerId, name, "counts", () => host.counts!())
        : { kept: 0, total: 0 };
      const fields = host.fields
        ? invokeHost(layerId, name, "fields", () => host.fields!())
        : undefined;
      return {
        dimensions,
        filter,
        ...counts,
        ...(fields !== undefined ? { fields } : {}),
      };
    },
    revalidate(layerId, name, transform) {
      const filters = readFilters();
      const namespace = namespaceOf(name);
      const owned = isFilterConditionOwned(filters, layerId, name);
      const declared = declarations.get(layerId)?.get(name);
      const current = carrierValue(
        resolveFilterIntent(filters, layerId, namespace, declared).value,
      );
      // Nothing to re-validate: no committed value and no declaration.
      if (current === undefined) return false;
      const host = hostEntry(layerId, name)?.host;
      const next = deepFreezeFilter(
        transform
          ? transform(current)
          : host?.revalidate
            ? invokeHost(layerId, name, "revalidate", () => host.revalidate!(current))
            : current,
      );
      if (filtersEqual(next, current)) return false;
      if (owned) {
        // An owned slot stays owned (a cleared-owned slot remains owned — the
        // user's empty choice is still theirs). The value follows the
        // transform.
        commit(layerId, name, next);
      } else if (next === undefined) {
        // A declaration the snapshot no longer supports is dropped; the next
        // seed re-establishes it against the fresh snapshot.
        declarations.get(layerId)?.delete(name);
      } else {
        declarations.get(layerId)?.set(name, next);
      }
      return true;
    },
  };
  return store;
};

/** Per-map singleton: one filter store per map. Every control shares it; the
 *  adapter is rebound to the owning controller's layer document on each
 *  construction so multi-instance pages stay isolated. Per-map ownership and
 *  the public LayerApi filter face live in filterRuntime.ts. */
export { createFilterStore, FilterHostFailure, memoryAdapter };
export type { FilterSourceHost, FilterStore };
