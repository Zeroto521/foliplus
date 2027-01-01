// control/LayerControl/domain/filterCache — per-layer derived caches for the generic filter.
//
// The Tier2 feature snapshot and its content revision are derived from a
// layer's feature tree, never authoritative: every entry can be rebuilt on
// demand and dropped at any time. One instance per LayerControl, owned by the
// controller and shared by the filter host, the label cache and the panel
// model, so a menu probe and a model build reuse one walk.
//
// This is a memo, not a store: nothing reads authority back out of it. The
// revision only says "the cached answer predates this number", it never
// decides what the answer is.
import type { LayerFilterFeatures } from "#core/layer/index.js";

/** One layer's cached snapshot plus the revision it was built at. */
interface FilterCacheRow {
  features?: LayerFilterFeatures;
  /** The content revision this row's `features` were built at. Absent while
   *  the row holds no snapshot. */
  builtRevision?: number;
  /** The layer's content revision. Starts at 0 and moves by one on every
   *  invalidation, so a cache keyed on it knows it is stale without
   *  re-reading the feature set. */
  revision: number;
}

class FilterCache {
  private readonly rows = new Map<string, FilterCacheRow>();

  private row(id: string): FilterCacheRow {
    let row = this.rows.get(id);
    if (!row) {
      row = { revision: 0 };
      this.rows.set(id, row);
    }
    return row;
  }

  /** The layer's generic filter field-cache revision (0 = never bumped). */
  getRevision(id: string): number {
    return this.rows.get(id)?.revision ?? 0;
  }

  /** The cached snapshot, stale or not. Callers that need a snapshot
   *  guaranteed fresh read {@link getFresh} instead. */
  getFeatures(id: string): LayerFilterFeatures | undefined {
    return this.rows.get(id)?.features;
  }

  /** The cached snapshot only when it was built at the current revision: a
   *  stale row answers undefined and the caller rebuilds. */
  getFresh(id: string): LayerFilterFeatures | undefined {
    const row = this.rows.get(id);
    if (row?.features === undefined) return undefined;
    return row.builtRevision === row.revision ? row.features : undefined;
  }

  /** Record a snapshot as built at the row's current revision. */
  setFeatures(id: string, features: LayerFilterFeatures): void {
    const row = this.row(id);
    row.features = features;
    row.builtRevision = row.revision;
  }

  deleteFeatures(id: string): void {
    const row = this.rows.get(id);
    if (!row) return;
    delete row.features;
    delete row.builtRevision;
    if (row.revision === 0) this.rows.delete(id);
  }

  /** The one content-change write channel: move the revision and hand back
   *  the stale feature array so its leaf-set memo can be dropped. A layer
   *  with no row still records the bump (revision 0 -> 1), so a probe that
   *  read 0 before can never wrongly hit after. */
  invalidate(id: string): LayerFilterFeatures["features"] | undefined {
    const row = this.row(id);
    row.revision += 1;
    return row.features?.features;
  }

  /** Dispose one layer's whole row (delete / unregister path). */
  dispose(id: string): void {
    this.rows.delete(id);
  }

  /** Wipe every row (teardown / tests). */
  clear(): void {
    this.rows.clear();
  }
}

export { FilterCache };
