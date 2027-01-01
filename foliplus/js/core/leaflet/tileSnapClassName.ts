// core/leaflet/tileSnapClassName — tile-snap class vocabulary.
//
// The token is written/read inside tileSnap.ts, so it lives in a *ClassName.ts
// owner file that class-owner --include-core can see. It marks the map
// container whose tiles get the device-grid snap, so the reset.css blend
// override can be scoped to maps that have the snap.
const TILE_SNAP_CLASS = "foliplus-tile-snap";

export { TILE_SNAP_CLASS };
