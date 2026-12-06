// Leaflet-touching shared modules — the Leaflet-facing side of the shared
// layer. Kept out of platform/ so the platform layer stays DOM/map-pure.
export {
  DEL_ICON_CHAR,
  DEL_ICON_MARKER_ANCHOR,
  DEL_ICON_SELECTOR,
  DEL_ICON_Z_OFFSET,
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
// implementation now lives in ui/panelHost.ts (core may read the ui tier).
export { adjustPanelZIndex } from "#ui/index.js";
export { bindMapSync } from "./mapSync.js";
export { isolatePanelElement } from "./panelIsolation.js";
export { panelOverlayFor } from "./panelOverlay.js";
export {
  applyIconColorToLeaves,
  applyIconToLeaves,
  applyMarkerColorToLeaves,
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
export type { AuthorGlyph } from "./markerIcon/index.js";
export { buildMarkerIcon } from "./markerIcon/index.js";

export {
  MARKER_COLOR_PRESET_HEX,
  markerColorHexOf,
  presetNameOfHex,
} from "./markerColorPreset.js";
export {
  PICKER_GLYPHS,
  GLYPH_PREFIXES,
  DEFAULT_GLYPH_PREFIX,
  coerceGlyphPrefix,
  glyphAvailable,
  glyphHtml,
  isGlyphSyntax,
  resolveGlyph,
} from "./glyphSource.js";
export type { GlyphPrefix } from "./glyphSource.js";
export {
  DIVICON_CLASS_NAMES,
  DIVICON_SHAPES,
  divIconClassNameOf,
  isAllowedIconUrl,
  isDivIconGlyph,
} from "./iconSource.js";
export {
  bindControlZoomRange,
  intersectsMapZoom,
  isZoomRange,
  readZoomRange,
  unreachableZoomRange,
  unusableZoomRange,
} from "./zoomRange.js";
export { publishDevicePixel } from "./devicePixel.js";
