// core/leaflet/markerIcon — the public surface of the marker icon dimension:
// one layer, one icon, applied to every marker leaf of the layer.
//
// The implementation is split by concern next to this barrel:
//   • markerIconAuthor  — capture/read the author's own icon, glyph and chassis
//   • markerIconChassis — the awesome-markers sprite, box geometry and scale
//   • markerIconBuild   — build the derived icon (URL / divIcon class / glyph)
//   • markerIconApply   — the single setLeafIcon site, in-place paints, Reset
//
// The write is a direct Leaflet call rather than a `setStyle` face: a marker's
// icon is `options.icon`, not a style slice. This family holds the
// Leaflet-specific logic only — no DOM chrome, no panel, no intent store. The
// control layer's icon.ts reads/writes the intent and FACE scheduling, then
// delegates the actual Leaflet walk here.
export type { AuthorGlyph } from "./markerIconAuthor.js";
export {
  applyIconColorToLeaves,
  applyIconToLeaves,
  applyMarkerColorToLeaves,
  registerIconReplay,
  resetIconLeaves,
  unregisterIconReplay,
} from "./markerIconApply.js";
export {
  authorGlyphColorOf,
  authorGlyphName,
  authorGlyphPrefix,
  authorIconOf,
  authorMarkerColor,
  authorMarkerColorHex,
  captureAuthorIcon,
  isIconLeaf,
  resolveChassisPaint,
} from "./markerIconAuthor.js";
export { buildMarkerIcon } from "./markerIconBuild.js";
