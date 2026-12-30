// control/MeasureControl/store — measurement store
// MeasureControl store — single entry point for measurement data lifecycle.
//
// Encapsulates the measurements array, id counter, persistence (localStorage),
// and the public content-change report. Call sites (modes, ui, export) go
// through this store, mirroring LayerControl's persistence.ts convention: one store
// class, keys in const.ts STORAGE, no direct Storage access outside.
import * as CONST from "./const.js";
import { type MeasureRecord, openMeasureRecord } from "./record.js";
import type { ControlEnv } from "#core/lifecycle/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import type { ConfigMeasure } from "#foliplus/config-schema.js";

/** Central store for all measurements. Owns the array, the id counter, the
 * persist-failure notification, and the content-change report. Callers
 * use the typed API (add/remove/update/all/clear) — no direct Storage access. */
class MeasureStore {
  private list: MeasureData[] = [];
  private counter = 0;
  private readonly map: L.Map;
  private readonly config: ConfigMeasure;
  private readonly translate: (key: string) => string;
  private readonly onContentChanged: () => void;
  private hasWarned = false;
  private readonly record: MeasureRecord;

  constructor(map: L.Map, env: ControlEnv, onContentChanged: () => void) {
    this.map = map;
    this.config = env.config as ConfigMeasure;
    this.translate = env.translate;
    this.onContentChanged = onContentChanged;
    // The component codec joins the generic record: the kernel owns the
    // authority, the queue and the one write; this store owns the list.
    this.record = openMeasureRecord(map, this.config.name);
  }

  /** Current measurements (live reference — mutating it without a store method
   *  will NOT persist; use add/remove/update/clear). */
  all(): MeasureData[] {
    return this.list;
  }

  /** Live count, used by LayerControl's featureCountProvider. */
  count(): number {
    return this.list.length;
  }

  // ── Persistence ────────────────────────────────────────────────────

  /** Load measurements from the record's in-memory authority (read once at
   *  registration). A missing or refused record reads as an empty list. */
  load(): MeasureData[] {
    return this.record.read();
  }

  /** Replace the in-memory list without persisting (used by restore, which
   *  rebuilds UI then emits count separately). Mutates the backing array in
   *  place so callers holding an `all()` reference stay on the same object. */
  hydrate(data: MeasureData[]): void {
    this.list.splice(0, this.list.length, ...data);
  }

  /** Persist current list to localStorage and report the content change so
   *  LayerControl refreshes its count column.
   *
   *  A rejected write is surfaced, because this list is unbounded — unlike the
   *  other persistence callers (bounded id arrays, a single bounds pair), a long
   *  chain here can fill the quota. It is reported once per store: the state is
   *  environmental (third-party cookies off, the origin's quota taken by other
   *  tabs) so it cannot be fixed from the page, and persist() runs on every
   *  measurement change — repeating the hint on each click is only noise. The
   *  data stays live in memory and on the map; only the reload-restorable copy
   *  is lost, which is what the message says. Count emission still runs, so the
   *  LayerControl count column keeps tracking the live list. */
  persist(): void {
    // submitSync returns the one write's outcome. The list is unbounded, so a
    // rejected write is surfaced once per store: the state is environmental
    // (quota taken by other tabs, third-party storage off) and cannot be fixed
    // from the page. The data stays live in memory and on the map; only the
    // reload-restorable copy is lost.
    if (!this.record.write(this.list) && !this.hasWarned) {
      this.hasWarned = true;
      this.map.foliplus?.hint.set(
        this.config.name,
        "",
        this.translate("err_not_saved"),
        {
          duration: HINT_DURATION.PERSIST,
        },
      );
    }
    this.emitCount();
  }

  /** Teardown: flush and release this instance's capability. The last handle on
   *  the map unregisters the record; storage content stays. */
  dispose(): void {
    this.record.dispose();
  }

  /** Report the content change so LayerControl refreshes the count column
   *  without a write (e.g. after restore). */
  emitCount(): void {
    this.onContentChanged();
  }

  // ── Id generation ──────────────────────────────────────────────────

  /** Generate a unique measurement id, e.g. "foliplus_measure_marker_..._1".
   *  Persisted with the measurement and exported (CSV / GeoJSON). */
  nextId(type: string): string {
    this.counter += 1;
    return `${CONST.IDENTITY.idPrefix}_${type}_${Date.now()}_${this.counter}`;
  }

  // ── Mutations (each persists + emits) ───────────────────────────────

  /** Add a measurement and persist. */
  add(data: MeasureData): void {
    this.list.push(data);
    this.persist();
  }

  /** Remove every measurement matching the id and persist. */
  remove(id: string): void {
    for (let i = this.list.length - 1; i >= 0; i--) {
      if (this.list[i].id === id) this.list.splice(i, 1);
    }
    this.persist();
  }

  /** Merge a patch into a measurement by id and persist. No-op if not found
   *  (callers already guard the drag binding that triggers updates). */
  update(id: string, patch: Partial<MeasureData>): void {
    const measurement = this.list.find(x => x.id === id);
    if (!measurement) return;
    Object.assign(measurement, patch);
    this.persist();
  }

  /** Apply an arbitrary mutation to a measurement by id WITHOUT persisting.
   *  No-op if not found (defensive: a stale id from a torn-down handle must
   *  not crash — the caller already unbound the drag that would have called
   *  this, so a not-found is a no-op that costs one Map lookup).
   *
   *  Used by drag handlers that persist on a throttle: the mutation runs
   *  synchronously, the caller decides when to persist (onEnd, cancel, etc.).
   */
  mutate(id: string, fn: (measurement: MeasureData) => void): void {
    const measurement = this.list.find(x => x.id === id);
    if (!measurement) return;
    fn(measurement);
  }

  /** Apply a mutation AND persist. Equivalent to `mutate` + `persist`, but
   *  as one call site so the caller cannot forget the persist. No-op if
   *  not found (same reason as `mutate`). */
  mutateAndPersist(id: string, fn: (measurement: MeasureData) => void): void {
    const measurement = this.list.find(x => x.id === id);
    if (!measurement) return;
    fn(measurement);
    this.persist();
  }

  /** Remove all measurements and persist. */
  clear(): void {
    this.list.splice(0, this.list.length);
    this.persist();
  }
}

export { MeasureStore };
