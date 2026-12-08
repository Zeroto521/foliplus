// core/layer/model/persist — load/save the `order` domain of the layer_doc record.
// Transient home; no new logic here.
//
// The key is map-scoped through layerDocKeyOf and the domain has NO version field
// and NO migrator of its own: the layer_doc record version is the one shape gate,
// and an unknown/incomplete domain fails sanitizeOrderDoc so the caller falls back
// to defaultDoc() (design note: an unknown/incomplete shape is discarded, not
// migrated). The pre-aggregation records (layer_order, layer_state, control_state)
// are not read, migrated or deleted here.
// Each node carries an optional placement provenance string (~8-16 B in JSON);
// at the 2000-node ceiling that is roughly 32 KB of extra localStorage, a bounded
// cost with no separate quota monitor (the platform record writer already reports
// storage failures to its caller).
import { type OrderDoc, sanitizeOrderDoc } from "./doc.js";
import type { ParseFilter } from "./filterIntent.js";
import {
  clearLayerDocDomain,
  layerDocKeyOf,
  readLayerDoc,
  saveLayerDoc,
} from "./layerDoc.js";

type MapLike = { getContainer: () => { id: string } };

/** The localStorage key for one map's aggregated layer document. */
const orderKeyOf = (map: MapLike): string => layerDocKeyOf(map);

/** Load the saved order document. Returns null when absent/unreadable/invalid
 *  (the caller then uses defaultDoc()). Over-depth subtrees are dropped, not fatal. */
const loadOrderDoc = (map: MapLike, parseFilter: ParseFilter): OrderDoc | null => {
  const value = readLayerDoc(map)?.order;
  if (value === undefined) return null;
  // Repairable fields (today: unknown placement provenance) must be
  // normalized BEFORE the strict structural check; an early isOrderDoc here
  // would make every repair path in sanitizeOrderDoc unreachable.
  return sanitizeOrderDoc(value, parseFilter);
};

/** Persist the order document (raw JSON, no version). Returns whether written. */
const saveOrderDoc = (map: MapLike, doc: OrderDoc): boolean =>
  saveLayerDoc(map, { order: doc });

/** Remove the order document (reset layout). Returns whether it existed. */
const clearOrderDoc = (map: MapLike): boolean => clearLayerDocDomain(map, "order");

export { orderKeyOf, loadOrderDoc, saveOrderDoc, clearOrderDoc };
