// core/geo — coordinate systems & geodesic geometry (pure logic, no CONFIG/DOM).
//
// One deliberate exception: `locationMarker` (DOM-bound Leaflet marker helper)
// is re-exported below. scan-registry resolves a `#core/geo/<file>.js` component
// import through this barrel, so the generated shared registry needs the name
// here even though consumers import the owner module directly.
export { fromWgs84, getMapCrsType, isCoordInBounds, toWgs84 } from "./coord.js";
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
