// core/layer/runtime/presence — registry-derived presence and per-layer runtime rows.
// One runtime module for the registry projection and its derived/transient state.
import { layerIdOf } from "../model/kind.js";
import type { LayerRecord } from "../model/layer.js";

/** What a registration actually did to the registry — the content-vs-placement
 *  split consumers (controller events, UI rows, the future folder tree) key
 *  on. Without folders, placement is the registry index and the kinds are
 *  insert / content-replace; a retirement announces through the settled
 *  operation instead, so no remove kind exists yet. */
type LayerMutation =
  | { kind: "insert"; entry: LayerRecord; index: number }
  | {
      kind: "replace-content";
      previous: LayerRecord;
      entry: LayerRecord;
      index: number;
    };

/** A registry snapshot projected once: the id set, the id-to-info map and the
 *  present predicate all come from the same registry read. The resolve tier
 *  consumes this index; it never builds a second presence map of its own. */
interface PresenceIndex {
  ids: ReadonlySet<string>;
  byId: ReadonlyMap<string, LayerRecord>;
  present: (key: string) => boolean;
}

/** Derive the presence index from a registry snapshot. Two walks (ids, then
 *  id-to-info) are intentional: each is a one-purpose projection, and the
 *  returned index carries the id set, the id-to-info map and the present
 *  predicate together. */
const derivePresenceIndex = (registry: readonly LayerRecord[]): PresenceIndex => {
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

export { derivePresenceIndex };
export type { LayerMutation };
