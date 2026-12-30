// core/layer/runtime/contentChange — the one LAYER_CONTENT_CHANGED emitter.
//
// A content change is one fact with three ordered effects: invalidate the
// filter-derived snapshot, bump the per-map content revision, and publish the
// terminal event. The revision owner is the map, not the LayerControl registry,
// so the standalone LayerApi and a mounted LayerController share one row.
//
// Reentrant calls are queued: a subscriber may report another content change
// while the current one is dispatching. A report for an id already in flight
// or queued is dropped (one delivery per id per drain), different ids stay in
// FIFO order, and the queue drains after the current notification instead of
// nesting a second dispatch.
import { layerKeyOf } from "../model/default.js";
import { revisionStore } from "./revisionStore.js";
import {
  EVENTS,
  ORIGIN_KIND,
  PROGRAMMATIC_VIA,
  ensureEvents,
  publish,
} from "#core/event/index.js";
import { perMap } from "#core/perMap.js";

type Invalidator = (id: string) => void;

/** One content-change channel per map. The factory closure runs on first
 *  `get`, so the ContentChangeChannel class below is only touched at runtime,
 *  never at module init. */
const channels = perMap((map: L.Map) => new ContentChangeChannel(map));

class ContentChangeChannel {
  private readonly map: L.Map;
  private fallbackInvalidator: Invalidator | null = null;
  private activeInvalidator: Invalidator | null = null;
  private readonly queue: string[] = [];
  private readonly queued = new Set<string>();
  private isDraining = false;

  constructor(map: L.Map) {
    this.map = map;
  }

  /** The standalone invalidation strategy, used until a mounted owner
   *  registers its own. */
  setFallbackInvalidator(handler: Invalidator): void {
    this.fallbackInvalidator = handler;
  }

  /** Register the active filter invalidation hook. There is one active hook
   *  per map: a later registration replaces the earlier one silently. The
   *  returned function unbinds only its own hook, restoring the fallback if it
   *  is still the active one. */
  onInvalidate(handler: Invalidator): () => void {
    this.activeInvalidator = handler;
    return () => {
      if (this.activeInvalidator === handler) this.activeInvalidator = null;
    };
  }

  /** The current content revision of one layer scope on this map. */
  revisionOf(id: string): number {
    return revisionStore.get(layerKeyOf(id), this.map);
  }

  /** Report one content change. Empty ids are ignored by the public adapters;
   *  this channel itself is the single ordered funnel. */
  notify(id: string): void {
    if (this.queued.has(id)) return;
    this.queue.push(id);
    this.queued.add(id);
    if (this.isDraining) return;
    this.isDraining = true;
    let firstError: unknown;
    try {
      while (this.queue.length > 0) {
        const next = this.queue.shift()!;
        try {
          this.process(next);
        } catch (error) {
          firstError ??= error;
        } finally {
          this.queued.delete(next);
        }
      }
    } finally {
      this.isDraining = false;
    }
    if (firstError !== undefined) throw firstError;
  }

  private process(id: string): void {
    (this.activeInvalidator ?? this.fallbackInvalidator)?.(id);
    revisionStore.bump(layerKeyOf(id), this.map);
    publish(
      ensureEvents(this.map),
      EVENTS.LAYER_CONTENT_CHANGED,
      { id },
      { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.SELF },
    );
  }
}

/** The map's one content-change channel. */
const contentChangeOf = (map: L.Map): ContentChangeChannel => channels.get(map);

export { contentChangeOf };
