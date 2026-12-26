// control/LayerControl/ui/style/dimensionRegistration — style dimension registration for the panel
// control/LayerControl/ui/style/dimensionRegistration - the one registration table:
// every core style dimension's descriptor, registered in panel order.
//
// The nine dimension modules export their descriptors; this module is the
// only place that puts them in the registry. The record is total over
// StyleDimKey, so dropping a row is a compile error and an unknown row does
// not typecheck; the registration order is STYLE_DIM_TABLE's order (the panel
// order), never the ES import graph's order.
import { BORDER_DIMENSION } from "./border.js";
import { STYLE_DIM_TABLE, type StyleDimKey } from "./dimTable.js";
import { registerDimension } from "./dimensionRegistry.js";
import { FILL_DIMENSION } from "./fill.js";
import { ICON_DIMENSION } from "./icon.js";
import { ICON_COLOR_DIMENSION } from "./iconColor.js";
import { LABEL_DIMENSION } from "./labelDimension.js";
import { MARKER_COLOR_DIMENSION } from "./markerColor.js";
import { OPACITY_DIMENSION } from "./opacity.js";
import { SIZE_DIMENSION } from "./size.js";
import { ZOOM_RANGE_DIMENSION } from "./zoomRange.js";
import { DIM } from "#core/layer/index.js";
import type { LayerDimension } from "#control/LayerControl/type.js";

/** One descriptor per core style dimension. Total over StyleDimKey: the core
 *  table owns the keys, this record only says which module implements each,
 *  and a missing or extra row fails to typecheck. */
const STYLE_DESCRIPTORS = {
  [DIM.ICON]: ICON_DIMENSION,
  [DIM.ICON_COLOR]: ICON_COLOR_DIMENSION,
  [DIM.MARKER_COLOR]: MARKER_COLOR_DIMENSION,
  [DIM.FILL]: FILL_DIMENSION,
  [DIM.SIZE]: SIZE_DIMENSION,
  [DIM.BORDER]: BORDER_DIMENSION,
  [DIM.OPACITY]: OPACITY_DIMENSION,
  [DIM.ZOOM_RANGE]: ZOOM_RANGE_DIMENSION,
  [DIM.LABEL]: LABEL_DIMENSION,
} satisfies Record<StyleDimKey, LayerDimension<any>>;

// Register in the panel's order (STYLE_DIM_TABLE), not the record's: the
// record is a key set, the table is the order. The table is heterogeneous
// (each dimension has its own value type) while the registry stores the
// erased shape, so the widening cast is the one place the per-dim types meet.
for (const spec of STYLE_DIM_TABLE) {
  registerDimension(
    STYLE_DESCRIPTORS[spec.key as StyleDimKey] as LayerDimension<unknown>,
  );
}
