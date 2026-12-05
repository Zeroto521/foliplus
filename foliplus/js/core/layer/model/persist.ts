// core/layer/model/persist — load/save the raw layer_order document.
// Transient home; no new logic here.
//
// The key is map-scoped (same helper as layer_state) and the record has NO version
// field and NO migrator: an unknown/incomplete shape fails isOrderDoc and the caller
// falls back to defaultDoc() (design note: an unknown/incomplete shape is discarded, not migrated). The pre-order-doc records (the v2 folder-layout key,
// the old arrangement key and the layer_state order/removed fields) are not read, migrated or deleted here.
// Each node carries an optional placement provenance string (~8-16 B in JSON);
// at the 2000-node ceiling that is roughly 32 KB of extra localStorage, a bounded
// cost with no separate quota monitor (the platform record writer already reports
// storage failures to its caller).
import { type OrderDoc, sanitizeOrderDoc } from "./doc.js";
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
const loadOrderDoc = (map: MapLike): OrderDoc | null => {
  const value = readLayerDoc(map)?.order;
  if (value === undefined) return null;
  // Repairable fields (today: unknown placement provenance) must be
  // normalized BEFORE the strict structural check; an early isOrderDoc here
  // would make every repair path in sanitizeOrderDoc unreachable.
  return sanitizeOrderDoc(value);
};

/** Persist the order document (raw JSON, no version). Returns whether written. */
const saveOrderDoc = (map: MapLike, doc: OrderDoc): boolean =>
  saveLayerDoc(map, { order: doc });

/** Remove the order document (reset layout). Returns whether it existed. */
const clearOrderDoc = (map: MapLike): boolean => clearLayerDocDomain(map, "order");

export { orderKeyOf, loadOrderDoc, saveOrderDoc, clearOrderDoc };
