// core/layer/model/filterSource — filter port contracts (types only).
//
// One declaration seam (host variant bits), one persistence seam (the layer
// document's filter record via injected closures) and the internal store
// facade. The public host contract is `FilterSourceHost`: a third-party
// surface implements it and registers through LayerApi's filter slot
// (query/type.ts). The `FilterStore` / `FilterStoreAdapter` facades beside it
// are internal plumbing between the runtime and the LayerDoc persistence
// adapter, not a plugin-facing API. No runtime state lives here:
// filterStore.ts owns the per-map registry.
import type { FilterDimension, LayerFilter, LayerFilterModel } from "./filterAst.js";
import type { FilterRecord } from "./filterIntent.js";

/** The single persistence seam. The controller owns LayerDoc.layers[id].filter[source] and
 *  hands the store a pair of closures: `read` is a pure lookup, `write`
 *  creates a new doc and funnels it through applyOrder (persist + notifyDataChanged).
 *  No other filter module may call localStorage. */
interface FilterStoreAdapter {
  read(): FilterRecord | undefined;
  write(next: FilterRecord | undefined, layerId: string): void;
}

/** The variant bits a surface supplies (the public host contract). The store
 *  owns the orchestration
 *  (normalize -> compare -> store -> apply -> publish); the surface owns its
 *  domain. None of these callbacks may read or write storage or perform a
 *  reset — that is the adapter's job alone, and letting a callback do it is
 *  how the per-surface teardown channel this module removes would grow back. */
interface FilterSourceHost {
  /** Clamp a candidate into the surface's domain. `undefined` means "no
   *  filter" — never a partially-applied condition. */
  normalize(filter: LayerFilter | undefined): LayerFilter | undefined;
  /** Write the committed filter to the surface's carrier. `undefined` = clear. */
  apply(filter: LayerFilter | undefined): void;
  /** Drop any memoised leaf-set for this surface before `apply` consumes the
   *  new filter. Called by the store inside its one commit, so a surface that
   *  keeps such a cache never needs a second invalidation path. Every surface
   *  answers: one with no cache says so with a one-line reason. */
  invalidate(): void;
  /** Kept for the host contract until its cleanup is scheduled; the store no
   *  longer invokes it. LAYER_FILTER_CHANGED is owned by the core filter
   *  runtime, so a host callback here would be a second emitter. */
  publish?(filter: LayerFilter): void;
  /** The surface's filterable dimensions, in display order. */
  dimensions?(): ReadonlyArray<FilterDimension>;
  /** kept / total in the surface's own unit — a feature leaf, a hex cell or a
   *  measurement item are all valid, so the unit is never inferred here. */
  counts?(): { kept: number; total: number };
  /** Field-picker options for the model (`LayerFilterModel.fields`). */
  fields?(): readonly {
    readonly value: string;
    readonly label: string;
    readonly numeric: boolean;
  }[];
  /** Re-validation transform owned by the surface: given the current
   *  committed-or-declared value, return the value aligned with the fresh
   *  snapshot. The store keeps the ownership/declaration commit rules;
   *  `filterRevalidate` is the public trigger. */
  revalidate?(current: LayerFilter | undefined): LayerFilter | undefined;
}

/** Internal per-map filter store. Not exported from the tier barrel and never
 *  mounted on `map.foliplus`: LayerApi is its only public face. */
interface FilterStore {
  /** Whether this layer has any host, declaration or persisted record. The
   *  lightweight LayerApi uses it as the layer-existence predicate for filter
   *  commands when no LayerController registry is mounted. */
  hasLayerState(layerId: string): boolean;
  /** Drop each host's memo and replay the committed filter for one layer.
   *  Content changes invalidate the feature snapshot behind every source;
   *  the store owns the host callbacks, so the caller does not need to know
   *  which surfaces are registered. */
  invalidateLayer(layerId: string): void;
  /** The registered source names for one layer, in registration order,
   *  followed by record-only names (a restored intent before host setup). */
  sources(layerId: string): readonly string[];
  /** The committed filter for one source (`undefined` = none). */
  getFilter(layerId: string, name: string): LayerFilter | undefined;
  /** Whether the user owns the slot (the declaration may not re-seed). */
  isOwned(layerId: string, name: string): boolean;
  /** Whether a host is registered for the slot. */
  hasHost(layerId: string, name: string): boolean;
  /** The author declaration captured for the slot (`undefined` = none). */
  getDeclaration(layerId: string, name: string): LayerFilter | undefined;
  /** Read one source: the user's committed value when they took the slot,
   *  else `declared`. Read-only — never writes, never touches the record. */
  resolve(
    layerId: string,
    name: string,
    declared: LayerFilter | undefined,
  ): LayerFilter | undefined;
  /** The model a filter panel renders for one source. */
  filterModel(layerId: string, name: string): LayerFilterModel;
  /** Swap the persistence adapter. A re-mounted controller on the same map
   *  gets the cached store but owns a different order doc — rebinding keeps a
   *  remount from reading the previous controller's doc. */
  setAdapter(adapter: FilterStoreAdapter): void;
  /** Release an adapter bound by `setAdapter`: when it is still the current
   *  one, the store falls back to its in-memory seam (no persistence). A later
   *  mount that has since rebound the store keeps its own adapter, so tearing
   *  down the previous control cannot cut the new one off. Control teardown
   *  calls this; the store itself has no lifecycle. */
  releaseAdapter(adapter: FilterStoreAdapter): void;
  /** Register a surface's variant bits for one layer. Keyed by (layerId,
   *  name), so two surfaces sharing a name on different layers never collide.
   *  A name is one layer-level channel: a second, different host for the same
   *  (layerId, name) is refused and the first stays active. Re-registering the
   *  exact same host is idempotent and returns the existing teardown. The
   *  returned disposer is the registration's own teardown, owned by the store:
   *  a whole-layer reset runs it so the registration's resources (and its map
   *  entry) cannot outlive the layer. `undefined` means refused. */
  registerHost(
    layerId: string,
    name: string,
    host: FilterSourceHost,
    dispose?: () => void,
  ): (() => void) | undefined;
  /** Remove a control's host entry without touching the stored value or
   *  declaration. The map-level store outlives a control; leaving the host in
   *  place would retain the destroyed manager (and its scan caches) and let a
   *  stale closure answer probes for a reused layer id. Pairs with
   *  `registerHost` on control teardown; a later re-register sees the same
   *  saved filter. No-op when the host is absent (idempotent teardown). */
  unregisterHost(layerId: string, name: string, host?: FilterSourceHost): void;
  /** Panel write path: normalize -> compare -> store -> apply. Returns
   *  whether the write was applied (false = a no-op the caller may skip its
   *  own side effects for). The change notification is the caller's
   *  (filterRuntime), never the store's. */
  setFilter(layerId: string, name: string, filter: LayerFilter | undefined): boolean;
  /** Recover a persisted filter without normalizing or applying it — the draw
   *  is the render path's job. Distinct from `setFilter` (a user operation:
   *  normalize + apply + ownership); `restore` writes value + owned and
   *  nothing else. */
  restore(layerId: string, name: string, filter: LayerFilter | undefined): void;
  /** Capture a surface's Python-declared starting filter. Not persisted — a
   *  declaration is a construction-time constant, and persisting it would let
   *  a stale one win over a newer control config. `reset(layerId, name)`
   *  returns the surface to this value. */
  setDeclaration(
    layerId: string,
    name: string,
    declared: LayerFilter | undefined,
  ): void;
  /** Factory reset. With `source`: drop that one namespace (an explicit
   *  Reset), leaving every other surface on the layer intact. Without
   *  `source`: drop the whole layer's intents (a layer delete, not a panel
   *  Reset — never call this from a Reset button). Repaint-free for a whole
   *  layer; the caller owns carrier teardown via its own `apply`. */
  reset(layerId: string, source?: string): boolean;
  /** Drop one source's persisted value AND its declaration without applying
   *  or publishing — the source (a data layer) is gone, and the caller owns
   *  the repaint (it clears the canvas itself). Distinct from `reset(layerId,
   *  source)`, which repaints the declaration; a departed source must not
   *  re-render the heatmap. No-op when the source has no record. */
  drop(layerId: string, source: string): boolean;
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
    transform?: (current: LayerFilter | undefined) => LayerFilter | undefined,
  ): boolean;
}

export type { FilterSourceHost, FilterStore, FilterStoreAdapter };
