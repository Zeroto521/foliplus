// core/layer/model/layerDoc/index — the one map-scoped LayerDoc record (order + intent + ui).
//
// Design: one storage key holds one record; the domain sub-objects are owned
// by their modules (order by ./order, intent by ./intent, ui by the LayerControl
// persistence class), so a corrupt domain falls back alone instead of taking
// the record down. ./record owns the record identity and the per-map domain
// registry; this module is the only door into them and the one declaration of
// which domains core owns. The generic persistence kernel owns the in-memory
// authority, the ordered queue, the one debounce timer and the one storage
// write: a caller supplies only the domains it touched, and a domain it never
// supplies keeps its current value.
//
// Migration and cleanup are deliberately absent: an old record is treated as
// nonexistent and left in place. The record carries one version marker and no
// reader dispatches on it: a record with any other version is discarded whole,
// which is the one shape gate (the domain payloads carry no version of their
// own). User ruling: no compatibility branches, one release note.
import type { OrderDoc } from "../type.js";
import {
  INTENT_CODEC,
  layerIntentDomainDispose,
  layerIntentDomainOf,
} from "./intent.js";
import { ORDER_CODEC, orderDomainOf } from "./order.js";
import { LAYER_DOC_DOMAIN } from "./record.js";
import type { LayerIntentDoc } from "./type.js";
import type { DomainCodec, DomainHandle } from "#core/persistence/index.js";
import type { MapLike } from "#platform/type.js";

/** The core-owned domain payloads, keyed by domain name. A new core-owned
 *  slice is added here and nowhere else in the type layer. */
type LayerDocDomainMap = {
  order: OrderDoc;
  intent: LayerIntentDoc;
};

/** One core-owned domain row: the domain name, its codec identity and the one
 *  accessor that registers it. Keeping the three in one row is what makes the
 *  pairing unique; the kit itself never leaves this module. */
const domainKit = <N extends keyof LayerDocDomainMap, D>(
  name: N,
  codec: DomainCodec<D>,
  of: (map: MapLike, writerTag: object) => DomainHandle<D>,
) => ({ name, codec, of }) as const;

/** The core-owned slices of the envelope. `ui` is deliberately absent: it is a
 *  component preference registered by LayerControl with its own codec through
 *  the generic record door, so the kernel never learns a UI field. */
const LAYER_DOC_DOMAINS = {
  order: domainKit(LAYER_DOC_DOMAIN.ORDER, ORDER_CODEC, orderDomainOf),
  intent: domainKit(LAYER_DOC_DOMAIN.INTENT, INTENT_CODEC, layerIntentDomainOf),
} as const;

export {
  LAYER_DOC_DOMAIN,
  SAVE_DEBOUNCE_MS,
  flushLayerDoc,
  layerDocDomainDispose,
  layerDocDomainOf,
  layerDocKeyOf,
} from "./record.js";
export { loadOrderDoc, saveOrderDoc } from "./order.js";
export { INTENT_FIELD } from "./intent.js";
export type { IntentField } from "./intent.js";
export type { LayerIntentDoc, LayerIntentEntry } from "./type.js";
export { LAYER_DOC_DOMAINS, layerIntentDomainDispose, layerIntentDomainOf };
