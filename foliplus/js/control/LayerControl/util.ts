// control/LayerControl/util — UI-only icon helpers: geometry type → SVG icon.
// Layer traversal/detection logic lives in core/layer; this module only keeps
// UI concerns (SVG icons).
import * as SVGs from "./icon.js";
import { GEOM_TYPE } from "#core/layer/index.js";

/** Geometry-family SVG icon (UI concern; family detection lives in core/layer).
 *  POINT means every geometry leaf belongs to the point family (including a
 *  bare Marker/CircleMarker with no `.feature`); LINE / POLYGON likewise for
 *  their single family. UNKNOWN covers any mix or an unclassifiable leaf —
 *  there is no MIXED value and no per-combination icon.
 *  @param {string|null} type - Geometry type from GEOM_TYPE, resolved by the
 *    layer's surface. */
const getTypeSVG = (type: string | null): string => {
  if (type === GEOM_TYPE.POINT) return SVGs.ICON_POINT;
  else if (type === GEOM_TYPE.LINE) return SVGs.ICON_LINE;
  else if (type === GEOM_TYPE.POLYGON) return SVGs.ICON_POLYGON;
  else if (type === GEOM_TYPE.EMPTY) return SVGs.ICON_EMPTY;
  return SVGs.ICON_UNKNOWN;
};

export { getTypeSVG };
