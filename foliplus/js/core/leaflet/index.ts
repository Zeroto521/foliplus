// Leaflet-touching shared modules — the Leaflet-facing side of the shared
// layer. Kept out of platform/ so the platform layer stays DOM/map-pure.
export {
  DEL_ICON_MARKER_ANCHOR,
  DEL_ICON_SELECTOR,
  attachDelClick,
  bindDelIconToPopup,
  hideDelIcons,
  buildDelIcon,
  toggleDelIcon,
} from "./delicon.js";
export { mountDelIcon } from "./deliconMount.js";
export {
  composeColorAlpha,
  isHexColor,
  normalizeHexColor,
  parseColorAlpha,
} from "#platform/color.js";
export { cancelMapPaneTranslate } from "./domAdapter.js";
export { bindMapEvents, unbindMapEvents } from "./mapEvent.js";
export type { MapEventHandlers } from "./type.js";
// Kept as a core-barrel alias: main moved this symbol here in #1499; its
// implementation now lives in ui/panel/host.ts (core may read the ui tier).
export { adjustPanelZIndex } from "#ui/index.js";
export { bindMapSync } from "./mapSync.js";
export { ensureTileSnap } from "./tileSnap.js";
export { isolatePanelElement } from "./panelIsolation.js";
export { panelOverlayFor } from "./panelOverlay.js";
export {
  applyIconColorToLeaves,
  applyIconToLeaves,
  applyMarkerColorToLeaves,
  planIconPaint,
  registerIconReplay,
  resetIconLeaves,
  unregisterIconReplay,
} from "./markerIcon/index.js";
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
} from "./markerIcon/index.js";
export type { AuthorGlyph, IconPaintPlan } from "./markerIcon/index.js";
export { buildMarkerIcon } from "./markerIcon/index.js";

export {
  MARKER_COLOR_PRESET_HEX,
  markerColorHexOf,
  presetNameOfHex,
} from "./markerColorPreset.js";
export {
  PICKER_GLYPHS,
  DEFAULT_GLYPH,
  DEFAULT_GLYPH_PREFIX,
  coerceGlyphPrefix,
  isGlyphAvailable,
  glyphHtml,
  isGlyphSyntax,
  resolveGlyph,
} from "./glyphSource.js";
export type { GlyphPrefix } from "./glyphSource.js";
export type { PickerGlyph } from "./glyphSource.js";
export { divIconClassNameOf, isAllowedIconUrl } from "./iconSource.js";
export {
  bindControlZoomRange,
  intersectsMapZoom,
  isZoomRange,
  unreachableZoomRange,
  unusableZoomRange,
} from "./zoomRange.js";
export { createLocationMarker, isLiveMarker } from "./locationMarker.js";
