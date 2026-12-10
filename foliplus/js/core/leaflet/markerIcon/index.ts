// core/leaflet/markerIcon/index — the marker-icon family barrel.
//
// The family owns one concern: turning a layer's marker-icon intent into the
// Leaflet icon actually mounted on its leaves. apply/author/build/chassis split
// it by role; this barrel is the single import path for core/leaflet/index.ts,
// so moving a file inside the family never reaches a consumer.
export * from "./apply.js";
export * from "./author.js";
export * from "./build.js";
export * from "./chassis.js";
