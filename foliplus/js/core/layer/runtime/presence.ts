// core/layer/runtime/presence — registry-derived presence and per-layer runtime rows.
// One runtime module for the registry projection and its derived/transient state.
import { layerIdOf } from "../model/kind.js";
import type { LayerInfo } from "../model/layer.js";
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

/** Derive the presence index from a registry snapshot. Two walks (ids, then
 *  id-to-info) are intentional: each is a one-purpose projection, and the
 *  returned index carries the id set, the id-to-info map and the present
 *  predicate together. */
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
  /** Per-layer generic feature snapshot — every geometry leaf + its
   *  attribute bag, built once on first read for the generic data-layer
   *  filter (filterFeature.ts), invalidated at the same points as
   *  `fields`. */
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

export { derivePresenceIndex };
export type { AppliedProjection, LayerMutation };
