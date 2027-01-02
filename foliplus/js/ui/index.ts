// ui/ — panel appearance composition layer.
//
// Single export surface for the panel UI primitives. Consumers and tests
// import from "./index.js" — never from a specific ui module directly —
// so the panel shell owns the namespace shape and a module rename here does
// not ripple through call sites. The index *is* the directory's export point;
// a re-export layer beyond it (an alias module forwarding another file, or a
// second barrel) is what the layering keeps out.
export { buttonRow, closeButton, panelButton, sectionDivider } from "./panel/chrome.js";
export { createPanelControl } from "./panel/host.js";
export {
  adjustPanelZIndex,
  bindFoldOverlay,
  bindFoldToggle,
  bindOutsideCollapse,
  bindPanelToggle,
  createFoldControl,
  createPanelHeader,
  setPanelExpanded,
} from "./panel/fold.js";
export { createRowPanel, pinRowPanel, unpinRowPanel } from "./panel/rowPanel.js";
export {
  drawCanvasLabel,
  prepareCanvasLabel,
  resolveCanvasLabelStyle,
  withLabelPaint,
} from "./label/canvasLabel.js";
export { applyExpandedA11y, ariaBool } from "./aria.js";
export {
  applyTriggerA11y,
  nextOptionId,
  paintOptionRowContract,
  paintOptionRowSelected,
} from "./listbox/optionRow.js";
export { PANEL_CLASS } from "./className/panel.js";
export { BUTTON_CLASS, DOT_KIND } from "./className/button.js";
export type { ButtonClass, DotKind } from "./className/button.js";
export {
  finishPanelReset,
  firstUsableControl,
  syncPanelAction,
} from "./panel/reset.js";
export { SCALE_CLASS } from "./className/scale.js";
export type { ScaleClass } from "./className/scale.js";
export { FORM_CLASS } from "./className/form.js";
export { GLYPH_CLASS } from "./className/glyph.js";
export type { GlyphClass } from "./className/glyph.js";
export {
  POPUP_OVERLAY_RANK,
  applyOptionRowA11y,
  createDropdown,
  dropdownOf,
  dropdownOverlay,
} from "./listbox/dropdown.js";
export type { DropdownOverlay } from "./listbox/dropdown.js";
export { writeSelectValue } from "./listbox/selectSync.js";
export {
  ACTIVE_DESCENDANT,
  createListbox,
  FOCUS_ON_OPEN,
  TRIGGER_KEYS,
} from "./listbox/listbox.js";
export { CURSOR_MODE, ListCursor } from "./listbox/listCursor.js";
export { KEY } from "./key.js";
export type { Key } from "./key.js";
export {
  bindLiveColor,
  bindLiveNumber,
  BORDER_WEIGHT,
  clampBorderWeight,
  clampLabelSize,
  colorInput,
  formRow,
  inlineControls,
  DEFAULT_LABEL_COLOR,
  LABEL_SIZE,
  numberInput,
  selectInput,
  unitOf,
} from "./form/form.js";
export { computePlacement } from "./placement/index.js";
export { applyPlacement, placeSurface, viewportBounds } from "./placement/adapter.js";
export { PLACEMENT_ALIGN, PLACEMENT_ORIGIN, SIDE } from "./type.js";
export { SCHEME_PICKER_CLASS } from "./className/schemePicker.js";
export { createSchemePicker } from "./scheme/schemePicker.js";
export { Slider, finishSlidersIn, sliderOf } from "./slider/index.js";
export { SLIDER_CLASS } from "./className/slider.js";
export { STATE } from "./className/state.js";
export { CHECKBOX_CLASS } from "./className/checkbox.js";
export { createCheckbox, setCheckboxState, triStateOf } from "./checkbox.js";
export { LABEL_CLASS } from "./className/label.js";
export type { LabelClass } from "./className/label.js";
export { numberFormatOptions, renderLabelControls } from "./label/labelControl.js";
export type { LabelStyleValues } from "./label/labelControl.js";
export { buildClassesRow, buildFieldRow, buildSchemeRow } from "./form/rampForm.js";
export { ensureActiveVisible } from "./listbox/scrollIntoView.js";
export { publishScrollbarLane } from "./listbox/scrollbarLane.js";
export type {
  CanvasLabelStyle,
  Dropdown,
  DropdownSurface,
  Placement,
  PlacementOptions,
  PlacementBox,
  SurfaceSize,
  SchemePicker,
  SliderOptions,
} from "./type.js";
