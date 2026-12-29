// core/layer/model/layerDoc/order — load/save the `order` domain of the layer_doc record.
// Transient home; no new logic here.
//
// The key is map-scoped through layerDocKeyOf and the domain has NO version field
// and NO migrator of its own: the layer_doc record version is the one shape gate,
// and an unknown/incomplete domain fails sanitizeOrderDoc so the caller falls back
// to defaultDoc() (design note: an unknown/incomplete shape is discarded, not
// migrated). Older records are treated as nonexistent: not read, migrated or
// deleted anywhere.
// Each node carries an optional placement provenance string (~8-16 B in JSON);
// at the 2000-node ceiling that is roughly 32 KB of extra localStorage, a bounded
// cost with no separate quota monitor (the platform record writer already reports
// storage failures to its caller).
import { sanitizeOrderDoc } from "../doc.js";
import type { OrderDoc } from "../type.js";
import { LAYER_DOC_DOMAIN, layerDocDomainOf } from "./record.js";
import type { DomainCodec, DomainHandle } from "#core/persistence/index.js";
import type { MapLike } from "#platform/type.js";

/** The order document has one logical writer (the order apply funnel), so its
 *  tag is module-level: every caller joins the same owner and whole-domain
 *  writes stay legal.
 */
const ORDER_WRITER: object = {};

/** The order domain codec: the parse is the one structural repair/refusal
 *  (`sanitizeOrderDoc`), the serialize is identity (an order doc is already
 *  plain JSON). One module-level identity: every order owner shares it. */
const ORDER_CODEC: DomainCodec<OrderDoc> = {
  parse: raw => sanitizeOrderDoc(raw) ?? undefined,
  serialize: doc => doc,
};

/** The order domain's one owner capability for this map. */
const orderDomainOf = (map: MapLike): DomainHandle<OrderDoc> =>
  layerDocDomainOf(map, LAYER_DOC_DOMAIN.ORDER, ORDER_CODEC, ORDER_WRITER);

/** Load the saved order document. Returns null when absent/unreadable/invalid
 *  (the caller then uses defaultDoc()). Over-depth subtrees are dropped, not fatal. */
const loadOrderDoc = (map: MapLike): OrderDoc | null =>
  orderDomainOf(map).read() ?? null;

/** Persist the order document (raw JSON, no version). Returns whether written.
 *  Synchronous: the order apply funnel must finish the write before it returns. */
const saveOrderDoc = (map: MapLike, doc: OrderDoc): boolean =>
  orderDomainOf(map).submitSync(() => doc);

export { ORDER_CODEC, orderDomainOf, loadOrderDoc, saveOrderDoc };
