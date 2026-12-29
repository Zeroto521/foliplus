// core/layer/model/layerDoc/type — the payload types of the one LayerDoc record.
//
// The record is one envelope with three domain slices: order and intent are
// core-owned, ui is a component preference registered by LayerControl. This
// module declares the slice payloads; the map the core-owned rows are typed
// against lives with the domain kit in ./index. It holds no runtime code. The
// domain names themselves live with the registry in ./record.
import type { LayerFilterState } from "../type.js";

/** One layer entry: the filter slice is parsed; every other dimension stays
 *  opaque to core and is owned by the component that wrote it. */
type LayerIntentEntry = { filter?: LayerFilterState } & Record<string, unknown>;

/** The intent domain payload. It carries no version of its own: the layer_doc
 *  record version is the one shape gate. */
type LayerIntentDoc = {
  renamedNames?: Record<string, string>;
  layers?: Record<string, LayerIntentEntry>;
};

export type { LayerIntentDoc, LayerIntentEntry };
