// core/layer/runtime/presence — registry-derived presence and per-layer runtime rows.
// One runtime module for the registry projection and its derived/transient state.
import { NODE_KEY_PREFIX } from "../model/kind.js";
import type { LayerInfo } from "../model/layer.js";
import type { LayerSnapshot } from "../query/type.js";
import type { LayerFilterFeatures } from "../resolve/filterFeature.js";
import type { Projection } from "./type.js";
import type { LabelField } from "#core/label/index.js";

/** What a registration actually did to the registry — the content-vs-placement
 *  split consumers (controller events, UI rows, the future folder tree) key
 *  on. Without folders, placement is the registry index and the kinds are
 *  insert / content-replace; a retirement announces through the settled
 *  operation instead, so no remove kind exists yet. */
type LayerMutation =
  | { kind: "insert"; entry: LayerInfo; index: number }
  | { kind: "replace-content"; previous: LayerInfo; entry: LayerInfo; index: number };

/** A registry snapshot projected once: the id set, the id-to-info map and the
 *  present predicate all come from the same registry read. The resolve tier
 *  consumes this index; it never builds a second presence map of its own. */
interface PresenceIndex {
  ids: ReadonlySet<string>;
  byId: ReadonlyMap<string, LayerInfo>;
  present: (key: string) => boolean;
}

const layerIdOf = (key: string): string | null =>
  key.startsWith(NODE_KEY_PREFIX.LAYER)
    ? key.slice(NODE_KEY_PREFIX.LAYER.length)
    : null;

/** Derive the presence index from a registry snapshot. Two walks (ids, then
 *  id-to-info) are intentional: each is a one-purpose projection and callers that
 *  need only the predicate can use {@link presentOf}. */
const derivePresenceIndex = (registry: readonly LayerInfo[]): PresenceIndex => {
  const ids = new Set(registry.map(info => info.id));
  const byId = new Map(registry.map(info => [info.id, info]));
  return {
    ids,
    byId,
    present: (key: string) => {
      const id = layerIdOf(key);
      return id !== null && ids.has(id);
    },
  };
};

/** The present predicate alone, for engine-level callers that own no id map. */
const presentOf = (registry: readonly LayerInfo[]): ((key: string) => boolean) =>
  derivePresenceIndex(registry).present;

/** The executor's projection snapshot: the pure projection plus the carrier
 *  identity the last write landed on. Recording carrier is what closes
 *  value-only diff misses writes when a carrier element is replaced (a
 *  re-registered canvas, a lazily-created label pane), because the
 *  stored numeric opacity matches but the DOM in front of it is new.
 *  The token is opaque: a canvas element, a pane-names array, or an
 *  `options` object reference. */
interface AppliedProjection extends Projection {
  carrier: unknown;
}

/** One layer's runtime row. Absent axis = never derived (or invalidated):
 *  the collector re-derives on demand instead of rescanning. */
interface LayerRuntime {
  /** The projection the executor last wrote to the map, keyed by id (not by
   *  `layerInfo` identity) so a re-register of the same id keeps its
   *  projection across the swap. */
  applied?: AppliedProjection;
  /** Per-layer label-field cache (collectFields walks every feature). */
  fields?: LabelField[];
  /** Per-layer point snapshot — geometry + normalised numeric fields, built
   *  once on first read, invalidated at the same points as `fields`. */
  snapshot?: LayerSnapshot;
  /** Per-layer generic feature snapshot — every geometry leaf + its
   *  attribute bag, built once on first read for the generic data-layer
   *  filter (filterFeature.ts), invalidated at the same points as
   *  `fields` / `snapshot`. */
  filterFeatures?: LayerFilterFeatures;
  /** The author's declared default per layer id, seeded from CONFIG
   *  `data[].show` at attach time for initial layers, or to `true` for
   *  late-registered layers (folium's convention). Python carries the fact
   *  through `item.show`; JS no longer infers it from map membership. */
  authorVisible?: boolean;
  /** Generic filter field-cache revision. Bumped whenever the layer's
   *  feature set may have changed (the same points `fields`/`snapshot`
   *  invalidate), so the Tier1 presence probe and the Tier2
   *  filterFeatures row both know their cached answer is stale. */
  dataRevision?: number;
}

/** Row store for {@link LayerRuntime} — the derived/transient twin of
 *  `LayerIntentStore` (same row shape: Map by id, O(1), absent = untouched).
 *  One instance per map, created with the coordinator and dropped with it.
 *  It shares the presence module with the registry-derived index because both
 *  are runtime observations, not user intent. */
class LayerRuntimeStore {
  private rows = new Map<string, LayerRuntime>();

  private ensure(id: string): LayerRuntime {
    let row = this.rows.get(id);
    if (!row) {
      row = {};
      this.rows.set(id, row);
    }
    return row;
  }

  /** The runtime row for a layer id, or undefined when nothing was ever
   *  derived for it. */
  get(id: string): LayerRuntime | undefined {
    return this.rows.get(id);
  }

  /** Every id that holds any runtime state. */
  ids(): string[] {
    return [...this.rows.keys()];
  }

  // ── applied (projection last-write) ────────────────────────────────

  getApplied(id: string): AppliedProjection | undefined {
    return this.rows.get(id)?.applied;
  }

  setApplied(id: string, applied: AppliedProjection): void {
    this.ensure(id).applied = applied;
  }

  deleteApplied(id: string): void {
    const row = this.rows.get(id);
    if (!row) return;
    delete row.applied;
    this.prune(id);
  }

  // ── fields (label-field cache) ─────────────────────────────────────

  getFields(id: string): LabelField[] | undefined {
    return this.rows.get(id)?.fields;
  }

  setFields(id: string, fields: LabelField[]): void {
    this.ensure(id).fields = fields;
  }

  deleteFields(id: string): void {
    const row = this.rows.get(id);
    if (!row) return;
    delete row.fields;
    this.prune(id);
  }

  // ── snapshot (point snapshot cache) ────────────────────────────────

  getSnapshot(id: string): LayerSnapshot | undefined {
    return this.rows.get(id)?.snapshot;
  }

  setSnapshot(id: string, snapshot: LayerSnapshot): void {
    this.ensure(id).snapshot = snapshot;
  }

  deleteSnapshot(id: string): void {
    const row = this.rows.get(id);
    if (!row) return;
    delete row.snapshot;
    this.prune(id);
  }

  // ── filterFeatures (generic feature snapshot cache) ────────────────

  getFilterFeatures(id: string): LayerFilterFeatures | undefined {
    return this.rows.get(id)?.filterFeatures;
  }

  setFilterFeatures(id: string, features: LayerFilterFeatures): void {
    this.ensure(id).filterFeatures = features;
  }

  deleteFilterFeatures(id: string): void {
    const row = this.rows.get(id);
    if (!row) return;
    delete row.filterFeatures;
    this.prune(id);
  }

  /** The layer's generic filter field-cache revision. Starts at 0 and
   *  moves by one on every bump, so a cache keyed on this value knows it
   *  is stale without re-reading the feature set. Absent row = 0 (never
   *  bumped) — the initial state, identical to an explicit 0. */
  getDataRevision(id: string): number {
    return this.rows.get(id)?.dataRevision ?? 0;
  }

  /** Mark the layer's generic filter field caches stale. Uses `ensure`
   *  so a bump on a layer with no runtime row still records the
   *  invalidation — a probe that reads the revision before any bump sees
   *  0, and one after sees 1, so the cache is never wrongly hit. */
  bumpDataRevision(id: string): void {
    const row = this.ensure(id);
    row.dataRevision = (row.dataRevision ?? 0) + 1;
  }

  // ── authorVisible (author-declared default snapshot) ───────────────

  /** The author-declared default, or undefined when this id was never
   *  seeded — callers supply the fallback themselves (`?? true`). Absent
   *  and a stored `false` are distinct states here, which is why the
   *  presence check below exists separately instead of being derived
   *  from this. */
  getAuthorVisible(id: string): boolean | undefined {
    return this.rows.get(id)?.authorVisible;
  }

  setAuthorVisible(id: string, visible: boolean): void {
    this.ensure(id).authorVisible = visible;
  }

  /** Whether a default was ever seeded for this id. True also for a
   *  stored `false` — {@link getAuthorVisible} cannot tell that from an id
   *  that was never seeded, both collapse to undefined. */
  hasAuthorVisible(id: string): boolean {
    return this.rows.get(id)?.authorVisible !== undefined;
  }

  deleteAuthorVisible(id: string): void {
    const row = this.rows.get(id);
    if (!row) return;
    delete row.authorVisible;
    this.prune(id);
  }

  // ── lifecycle ──────────────────────────────────────────────────────

  /** Drop a layer's whole runtime row — the delete-path hook, symmetric with
   *  `LayerIntentStore.dropRow`. Unregister deliberately keeps the row (a
   *  teardown is not a delete: a temporary component may re-register the same
   *  id and wants its projection / snapshot back), so only the delete path
   *  drops it. The intent side of that delete already runs via
   *  `dropPersistedLayerState`; the runtime-side wiring lands with the
   *  recycling work (contract point 4). */
  drop(id: string): void {
    this.rows.delete(id);
  }

  /** Wipe every row (coordinator destroy / tests). */
  clearAll(): void {
    this.rows.clear();
  }

  private prune(id: string): void {
    const row = this.rows.get(id);
    if (row && Object.keys(row).length === 0) this.rows.delete(id);
  }
}

export { LayerRuntimeStore, derivePresenceIndex, presentOf };
export type { AppliedProjection, LayerMutation };
