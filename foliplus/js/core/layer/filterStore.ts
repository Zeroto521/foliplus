// core/layer/filterStore — per-layer, multi-source filter host orchestration.
//
// A map hosts several filter-capable surfaces (a data-layer's feature filter,
// a measurement type filter, an aggregation include set). Each used to own its
// own storage key, its own ownership flag and its own reset path, so adding a
// surface meant re-wiring persistence by hand. This module is the single
// runtime home for that state: one host registry, one declaration table and one
// write funnel. It does NOT persist. The injected adapter reads and writes
// OrderDoc.filters, so the order document is the only persisted intent record.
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
  type FilterDimension,
  type LayerFilter,
  type LayerFilterModel,
  filtersEqual,
} from "./filter.js";
// The barrel is the live-root seam: the build registry folds deep #core/layer
// imports back into the barrel, so importing the helpers from there is what
// keeps their re-exports alive.
// eslint-disable-next-line import-x/no-cycle
import {
  FILTER_SOURCE,
  type FilterIntent,
  type FilterNamespace,
  type FilterRecord,
  type FilterValue,
  HEATMAP_NAMESPACE_PREFIX,
  filterNamespaceOf,
  readFilterIntent,
  resetFilterIntent,
  resolveFilterIntent,
  setFilterIntent,
} from "./index.js";
import { ensureMapFoliplus, mountMapApi } from "#core/mapApi.js";
import { createLogger } from "#platform/log.js";

const log = createLogger("filterStore");

/** Composite host key. Two heatmap controls on the same map can each register
 *  a source named "points" against different layer ids; NUL cannot appear in
 *  either half, so this is collision-free. */
const keyOf = (layerId: string, name: string): string => `${layerId}\u0000${name}`;

/** The single persistence seam. The controller owns OrderDoc.filters and
 *  hands the store a pair of closures: `read` is a pure lookup, `write`
 *  creates a new doc and funnels it through applyDoc (persist + dataChanged).
 *  No other filter module may call localStorage. */
interface FilterStoreAdapter {
  read(): FilterRecord | undefined;
  write(next: FilterRecord | undefined, layerId: string): void;
}

/** The variant bits a surface supplies. The store owns the orchestration
 *  (normalize -> compare -> store -> apply -> publish); the surface owns its
 *  domain. None of these callbacks may read or write storage or perform a
 *  reset — that is the adapter's job alone, and letting a callback do it is
 *  how the per-surface teardown channel this module removes would grow back. */
interface FilterSourceHost {
  /** Clamp a candidate into the surface's domain. `undefined` means "no
   *  filter" — never a partially-applied condition. */
  normalize(filter: LayerFilter): LayerFilter;
  /** Write the committed filter to the surface's carrier. */
  apply(filter: LayerFilter): void;
  /** Announce the change. Absent = no notification. */
  publish?(filter: LayerFilter): void;
  /** The surface's filterable dimensions, in display order. */
  dimensions?(): ReadonlyArray<FilterDimension>;
  /** kept / total in the surface's own unit — a feature leaf, a hex cell or a
   *  measurement item are all valid, so the unit is never inferred here. */
  counts?(): { kept: number; total: number };
  /** Cheap presence probe: does this surface expose at least one filterable
   *  field? O(K) constant (bounded leaf scan), never builds the full model.
   *  Absent = the surface is assumed filterable when it reports a dimension
   *  (Heatmap/Measure keep their existing dimension-driven semantics). */
  hasFields?(): boolean;
}

/** A filter store bound to one map. Register a surface, then read and write
 *  its filter through the store; reset clears one source or the whole layer. */
interface FilterStore {
  /** Swap the persistence adapter. A second controller instance on the same
   *  map gets the cached store but owns a different order doc — rebinding is
   *  what keeps multi-instance pages from reading the first controller's doc. */
  setAdapter(adapter: FilterStoreAdapter): void;
  /** Register (or re-register) a surface's variant bits for one layer. Keyed
   *  by (layerId, name), so two surfaces sharing a name on different layers
   *  never collide; re-registering the same (layerId, name) replaces the host
   *  idempotently (a control rebuild) and keeps the stored value. */
  registerHost(layerId: string, name: string, host: FilterSourceHost): void;
  /** Remove a control's host entry without touching the stored value or
   *  declaration. The map-level store outlives a control; leaving the host in
   *  place would retain the destroyed manager (and its scan caches) and let a
   *  stale closure answer probes for a reused layer id. Pairs with
   *  `registerHost` on control teardown; a later re-register sees the same
   *  saved filter. No-op when the host is absent (idempotent teardown). */
  unregisterHost(layerId: string, name: string): void;
  /** The registered source names for one layer, in registration order,
   *  followed by record-only names (a restored intent before host setup). */
  sources(layerId: string): readonly string[];
  /** Panel write path: normalize -> compare -> store -> apply -> publish.
   *  Returns whether the write was applied (false = a no-op the caller may
   *  skip its own side effects for). */
  setFilter(layerId: string, name: string, filter: LayerFilter | undefined): boolean;
  /** The committed filter for one source (`undefined` = none). A value
   *  query, not an existence query: an explicit tombstone reads as undefined
   *  while ownership stays true. */
  getFilter(layerId: string, name: string): LayerFilter | undefined;
  /** Whether the user owns the slot (the declaration may not re-seed). */
  isOwned(layerId: string, name: string): boolean;
  /** Recover a persisted filter without normalising or applying it — the draw
   *  is the render path's job. Distinct from `setFilter` (a user operation:
   *  normalize + apply + ownership); `restore` writes value + owned and
   *  nothing else. */
  restore(layerId: string, name: string, filter: LayerFilter): void;
  /** Read one source: the user's committed value when they took the slot,
   *  else `declared`. Read-only — never writes, never touches the record. */
  resolve(layerId: string, name: string, declared: LayerFilter): LayerFilter;
  /** Capture a surface's Python-declared starting filter. Not persisted — a
   *  declaration is a construction-time constant, and persisting it would let
   *  a stale one win over a newer control config. `reset(layerId, name)`
   *  returns the surface to this value. */
  setDeclaration(layerId: string, name: string, declared: LayerFilter): void;
  /** Factory reset. With `source`: drop that one namespace (an explicit
   *  Reset), leaving every other surface on the layer intact. Without
   *  `source`: drop the whole layer's intents (a layer delete, not a panel
   *  Reset — never call this from a Reset button). Repaint-free for a whole
   *  layer; the caller owns carrier teardown via its own `apply`. */
  reset(layerId: string, source?: string): void;
  /** Drop one source's persisted value AND its declaration without applying
   *  or publishing — the source (a data layer) is gone, and the caller owns
   *  the repaint (it clears the canvas itself). Distinct from `reset(layerId,
   *  source)`, which repaints the declaration; a departed source must not
   *  re-render the heatmap. No-op when the source has no record. */
  drop(layerId: string, source: string): void;
  /** The model a filter panel renders for one source. */
  filterModel(layerId: string, name: string): LayerFilterModel;
  /** Re-validate a source's filter against a snapshot-derived transform.
   *  Reads the current committed-or-declared value, applies `transform`, and
   *  if the result differs, updates the source (an owned slot keeps its
   *  ownership — a cleared-owned slot stays owned; a declaration-only slot
   *  follows the declaration, and a transform that empties it drops the
   *  declaration so the next seed re-establishes it). Returns whether the
   *  value changed. Never applies or publishes — the render path owns the
   *  repaint and the notification. */
  revalidate(
    layerId: string,
    name: string,
    transform: (current: LayerFilter | undefined) => LayerFilter | undefined,
  ): boolean;
}

/** Namespace -> source name. Built-in slots keep their name; a dynamic source
 *  is stored as `heatmap:<id>` and loses the single shared prefix here. */
const sourceOfNamespace = (namespace: string): string =>
  namespace.startsWith(`${HEATMAP_NAMESPACE_PREFIX}:`)
    ? namespace.slice(HEATMAP_NAMESPACE_PREFIX.length + 1)
    : namespace;

const createFilterStore = (
  map: { getContainer: () => { id: string } },
  adapter: FilterStoreAdapter,
): FilterStore => {
  // The map is part of the store's narrow host contract but the carrier is
  // now the order document, so this factory no longer reads the public id.
  void map;
  /** (layerId, name) -> host, per registration order. One registry serves
   *  every layer and every control; the persisted state lives in the doc. */
  const hosts = new Map<string, FilterSourceHost>();
  /** layerId -> source -> declaration. In-memory only (see setDeclaration). */
  const declarations = new Map<string, Map<string, LayerFilter>>();
  let persistence = adapter;

  const readFilters = (): FilterRecord | undefined => persistence.read();
  const namespaceOf = (name: string): FilterNamespace => filterNamespaceOf(name);

  /** Coerce a tombstone to the carrier's "no filter" value. Ownership stays
   *  with the intent entry, so a declaration cannot re-seed a cleared slot. */
  const carrierValue = (value: LayerFilter | null | undefined): LayerFilter =>
    value === null ? undefined : value;

  /** Attach and persist one source entry. Unlike the read path, a write has
   *  to create the namespace here, explicitly, so persistence stays a
   *  write-side concern. */
  const commit = (layerId: string, name: string, next: LayerFilter): void => {
    const value: FilterValue = next === undefined ? null : next;
    persistence.write(
      setFilterIntent(readFilters(), layerId, namespaceOf(name), value),
      layerId,
    );
  };

  /** Remove one source's persisted value from the record (no apply, no
   *  publish). Shared by `reset` (which then repaints the declaration) and
   *  `drop` (which does not). Returns whether an intent was removed. */
  const dropSource = (layerId: string, source: string): boolean => {
    const filters = readFilters();
    const entry: FilterIntent | undefined = readFilterIntent(
      filters,
      layerId,
      namespaceOf(source),
    );
    if (entry === undefined) return false;
    persistence.write(
      resetFilterIntent(filters, layerId, namespaceOf(source)),
      layerId,
    );
    return true;
  };

  const store: FilterStore = {
    setAdapter(next) {
      persistence = next;
    },
    registerHost(layerId, name, host) {
      const hostKey = keyOf(layerId, name);
      if (hosts.has(hostKey)) {
        // A control rebuild re-registers the same (layerId, name); the host
        // object is fresh but the stored value must survive.
        log.debug(`re-register host ${layerId}/${name}`);
      }
      hosts.set(hostKey, host);
    },
    unregisterHost(layerId, name) {
      // Teardown of a control, not of the source: keep the record and the
      // declaration so a re-add re-registers against the same saved filter.
      hosts.delete(keyOf(layerId, name));
    },
    sources: layerId => {
      const names: string[] = [];
      const prefix = `${layerId}\u0000`;
      for (const hostKey of hosts.keys()) {
        if (hostKey.startsWith(prefix)) names.push(hostKey.slice(prefix.length));
      }
      // A restored intent carries namespace names that were never registered
      // as hosts. Union those in so the record's sources stay visible.
      for (const namespace of Object.keys(readFilters()?.[layerId] ?? {})) {
        const source = sourceOfNamespace(namespace);
        if (!names.includes(source)) names.push(source);
      }
      return names;
    },
    setFilter(layerId, name, filter) {
      const host = hosts.get(keyOf(layerId, name));
      if (!host) return false;
      const current = store.getFilter(layerId, name);
      const owned = store.isOwned(layerId, name);
      const next = host.normalize(filter);
      // A write that changes nothing is a no-op once the user owns the slot.
      // Clearing a slot that already holds nothing is also not a choice to
      // remember — the declaration may still seed. Every other write is the
      // user taking the slot, including re-affirming a seeded filter.
      if (filtersEqual(next, current) && (owned || next === undefined)) return false;
      commit(layerId, name, next);
      host.apply(next);
      host.publish?.(next);
      return true;
    },
    getFilter(layerId, name) {
      return carrierValue(
        resolveFilterIntent(
          readFilters(),
          layerId,
          namespaceOf(name),
          declarations.get(layerId)?.get(name),
        ),
      );
    },
    isOwned(layerId, name) {
      return readFilterIntent(readFilters(), layerId, namespaceOf(name)) !== undefined;
    },
    restore(layerId, name, filter) {
      // Recover a persisted filter verbatim: value + ownership, no normalize,
      // no apply. The render path owns the draw; `setFilter` is the user op
      // that both normalizes and applies.
      commit(layerId, name, filter);
    },
    resolve(layerId, name, declared) {
      return carrierValue(
        resolveFilterIntent(readFilters(), layerId, namespaceOf(name), declared),
      ) as LayerFilter;
    },
    setDeclaration(layerId, name, declared) {
      let bySource = declarations.get(layerId);
      if (!bySource) {
        bySource = new Map();
        declarations.set(layerId, bySource);
      }
      bySource.set(name, declared);
    },
    reset(layerId, source) {
      const filters = readFilters();
      if (source === undefined) {
        // Whole-layer reset: a layer delete. Every surface on this layer goes.
        if (!filters?.[layerId]) return;
        const next = { ...filters };
        delete next[layerId];
        persistence.write(next, layerId);
        declarations.delete(layerId);
        return;
      }
      const entry = readFilterIntent(filters, layerId, namespaceOf(source));
      if (entry === undefined) return;
      // Remove the source's intent (shared with `drop`), keeping the
      // declaration — a source reset returns to it (the reset contract).
      dropSource(layerId, source);
      const host = hosts.get(keyOf(layerId, source));
      const declared = declarations.get(layerId)?.get(source);
      host?.apply(declared);
      host?.publish?.(declared);
    },
    drop(layerId, source) {
      const filters = readFilters();
      // A departed source is gone: its declaration is stale and must not
      // re-seed a future re-add of the same id. The host must leave the
      // registry too, or an eager-registered surface (a layer's generic
      // filter) stays in the map forever and answers probes for a layer that
      // no longer exists. No apply, no publish (the caller owns the repaint).
      if (readFilterIntent(filters, layerId, namespaceOf(source)) !== undefined) {
        persistence.write(
          resetFilterIntent(filters, layerId, namespaceOf(source)),
          layerId,
        );
      }
      declarations.get(layerId)?.delete(source);
      hosts.delete(keyOf(layerId, source));
    },
    filterModel(layerId, name) {
      const host = hosts.get(keyOf(layerId, name));
      const filter = store.getFilter(layerId, name);
      const dimensions = host?.dimensions?.() ?? [];
      const counts = host?.counts?.() ?? { kept: 0, total: 0 };
      return { dimensions, filter, ...counts };
    },
    revalidate(layerId, name, transform) {
      const filters = readFilters();
      const namespace = namespaceOf(name);
      const entry = readFilterIntent(filters, layerId, namespace);
      const declared = declarations.get(layerId)?.get(name);
      const current = carrierValue(
        resolveFilterIntent(filters, layerId, namespace, declared),
      );
      // Nothing to re-validate: no committed value and no declaration.
      if (current === undefined) return false;
      const next = transform(current);
      if (filtersEqual(next, current)) return false;
      if (entry !== undefined) {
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

/** Per-map singleton: one filter store per map, cached on the per-map
 *  namespace (mirrors ensureModes / ensureEvents). Every control on a map
 *  shares this instance; the adapter is rebound to the owning controller's
 *  order document on each construction so multi-instance pages stay isolated,
 *  and surface registrations/declarations stay single-sourced. */
const ensureFilterStore = (map: L.Map, adapter?: FilterStoreAdapter): FilterStore => {
  const current = ensureMapFoliplus(map).filterStore;
  if (current) {
    // A second controller instance on the same map owns a different doc.
    if (adapter) current.setAdapter(adapter);
    return current;
  }
  // Standalone control fixtures construct a manager without LayerControl.
  // Until the owning control supplies its order-doc adapter, this in-memory
  // seam is not persistence and never writes storage.
  let standalone: FilterRecord | undefined;
  return mountMapApi(
    map,
    "filterStore",
    createFilterStore(
      map,
      adapter ?? {
        read: () => standalone,
        write: next => {
          standalone = next;
        },
      },
    ),
  );
};

export { createFilterStore, ensureFilterStore, FILTER_SOURCE };
export type { FilterSourceHost, FilterStore };
