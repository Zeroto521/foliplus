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
// Each node carries an optional placement provenance string (~8-16 B in JSON);
// at the 2000-node ceiling that is roughly 32 KB of extra localStorage, a bounded
// cost with no separate quota monitor (the platform record writer already reports
// storage failures to its caller).
import { type OrderDoc, isOrderDoc, sanitizeOrderDoc } from "./doc.js";
import {
  loadRecord,
  removeRecord,
  saveRecord,
  scopedStorageKey,
} from "#platform/storage.js";

type MapLike = { getContainer: () => { id: string } };

/** The storage-key suffix for this component's persistent record. */
const STORAGE_SUFFIX = "layer_order" as const;

/** The localStorage key for one map's order document. */
const orderKeyOf = (map: MapLike): string => scopedStorageKey(map, STORAGE_SUFFIX);

/** Load the saved order document. Returns null when absent/unreadable/invalid
 *  (the caller then uses defaultDoc()). Over-depth subtrees are dropped, not fatal. */
const loadOrderDoc = (map: MapLike): OrderDoc | null => {
  const value = loadRecord<unknown>(orderKeyOf(map), "LayerControl");
  if (value === null) return null;
  if (!isOrderDoc(value)) return null;
  return sanitizeOrderDoc(value);
};

/** Persist the order document (raw JSON, no version). Returns whether written. */
const saveOrderDoc = (map: MapLike, doc: OrderDoc): boolean =>
  saveRecord(orderKeyOf(map), doc, "LayerControl");

/** Remove the order document (reset layout). Returns whether it existed. */
const clearOrderDoc = (map: MapLike): boolean =>
  removeRecord(orderKeyOf(map), "LayerControl");

export { orderKeyOf, loadOrderDoc, saveOrderDoc, clearOrderDoc };
