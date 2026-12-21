// core/layer/model/layerDoc/type — the payload types of the one LayerDoc record.
//
// The record is one envelope with three domain slices: order and intent are
// core-owned, ui is a component preference registered by LayerControl. This
// module declares the slice payloads and the map the core-owned rows are typed
// against; it holds no runtime code. The domain names themselves live with the
// registry in ./record.
import type { OrderDoc } from "../doc.js";
import type { LayerFilterState } from "../filterIntent.js";

/** One layer entry: the filter slice is parsed; every other dimension stays
 *  opaque to core and is owned by the component that wrote it. */
type LayerIntentEntry = { filter?: LayerFilterState } & Record<string, unknown>;

/** The intent domain payload. It carries no version of its own: the layer_doc
 *  record version is the one shape gate. */
type LayerIntentDoc = {
  renamedNames?: Record<string, string>;
  layers?: Record<string, LayerIntentEntry>;
};

/** The core-owned domain payloads, keyed by domain name. A new core-owned
 *  slice is added here and nowhere else in the type layer. */
type LayerDocDomainMap = {
  order: OrderDoc;
  intent: LayerIntentDoc;
};

export type { LayerDocDomainMap, LayerIntentDoc, LayerIntentEntry };
