// core/geo — coordinate systems & geodesic geometry (pure logic, no CONFIG/DOM).
export {
  fromWgs84,
  getMapCrsType,
  isCoordInBounds,
  toWgs84,
} from "./coord.js";
export {
  area,
  areaCentroid,
  bearing,
  boundsToRect,
  distance,
  midpoint,
  vertexMean,
} from "./geodesic.js";
export type { GeoBounds, LatLngPoint, Rect } from "./type.js";
export { createLocationMarker, isLiveMarker } from "./locationMarker.js";
