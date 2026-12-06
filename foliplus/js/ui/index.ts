// ui/ — panel appearance composition layer.
//
// Single export surface for the panel UI primitives. Consumers and tests
// import from "./index.js" — never from a specific ui module directly —
// so the panel shell owns the namespace shape and a module rename here does
// not ripple through call sites. The index *is* the directory's export point;
// a re-export layer beyond it (an alias module forwarding another file, or a
// second barrel) is what the layering keeps out.
export { buttonRow, closeButton, panelButton, sectionDivider } from "./panelChrome.js";
export { createPanelControl } from "./panelHost.js";
export {
  adjustPanelZIndex,
  bindFoldOverlay,
  bindFoldToggle,
  bindOutsideCollapse,
  bindPanelToggle,
  createFoldControl,
  createPanelHeader,
} from "./panelFold.js";
export {
  ROW_PANEL_EDGE,
  ROW_PANEL_MIN_HEIGHT,
  ROW_PANEL_TOP_INSET,
  createRowPanel,
  pinRowPanel,
  unpinRowPanel,
} from "./rowPanel.js";
export {
  drawCanvasLabel,
  prepareCanvasLabel,
  resolveCanvasLabelStyle,
  withLabelPaint,
} from "./canvasLabel.js";
export { applyExpandedA11y, ariaBool } from "./aria.js";
export {
  applyTriggerA11y,
  nextOptionId,
  paintOptionRowContract,
  paintOptionRowSelected,
} from "./listbox/optionRow.js";
export { PANEL_CLASS } from "./panelClassName.js";
export { BUTTON_CLASS } from "./buttonClassName.js";
export {
  createPanelResetOutcome,
  finishPanelReset,
  firstUsableControl,
  runResetSteps,
  syncPanelAction,
} from "./panelReset.js";
export { SCALE_CLASS } from "./scaleClassName.js";
export { FORM_CLASS } from "./form/formClassName.js";
export { GLYPH_CLASS } from "./glyphClassName.js";
export {
  POPUP_ESCAPE_DELTA,
  POPUP_HOST_RANK,
  POPUP_OVERLAY_RANK,
  applyOptionRowA11y,
  createDropdown,
  dropdownOf,
  dropdownOverlay,
} from "./listbox/dropdown.js";
export type { DropdownOverlay } from "./listbox/dropdown.js";
export { writeSelectValue } from "./listbox/selectSync.js";
export { createListbox } from "./listbox/listbox.js";
export { ListCursor } from "./listCursor.js";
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
} from "./form/form.js";
export { computePlacement, isDegenerate } from "./placement/index.js";
export { applyPlacement, placeSurface, viewportBounds } from "./placement/adapter.js";
export { SCHEME_PICKER_CLASS } from "./form/schemePickerClassName.js";
export { createSchemePicker } from "./form/schemePicker.js";
export { Slider, finishSlidersIn, sliderOf } from "./slider/index.js";
export { SLIDER_CLASS } from "./sliderClassName.js";
export { CHECKBOX_CLASS } from "./checkboxClassName.js";
export { createCheckbox, setCheckboxState, triStateOf } from "./checkbox.js";
export type { TriState } from "./checkbox.js";
export { LABEL_CLASS } from "./labelClassName.js";
export { numberFormatOptions, renderLabelControls } from "./labelControl.js";
export type { LabelStyleValues } from "./labelControl.js";
export { buildClassesRow, buildFieldRow, buildSchemeRow } from "./form/rampForm.js";
export { ensureActiveVisible } from "./listbox/scrollIntoView.js";
export { measureScrollbarLane, publishScrollbarLane } from "./listbox/scrollbarLane.js";
export type {
  CanvasLabelStyle,
  Dropdown,
  DropdownSurface,
  Placement,
  PlacementOpts,
  PlacementBox,
  SurfaceSize,
  SchemePicker,
  SliderOptions,
} from "./type.js";
