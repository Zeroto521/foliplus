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
export { PANEL_CLASS } from "./className/panelClassName.js";
export { BUTTON_CLASS } from "./className/buttonClassName.js";
export {
  finishPanelReset,
  firstUsableControl,
  syncPanelAction,
} from "./panel/reset.js";
export { SCALE_CLASS } from "./className/scaleClassName.js";
export { FORM_CLASS } from "./className/formClassName.js";
export { GLYPH_CLASS } from "./className/glyphClassName.js";
export {
  POPUP_OVERLAY_RANK,
  applyOptionRowA11y,
  createDropdown,
  dropdownOf,
  dropdownOverlay,
} from "./listbox/dropdown.js";
export type { DropdownOverlay } from "./listbox/dropdown.js";
export { writeSelectValue } from "./listbox/selectSync.js";
export { createListbox } from "./listbox/listbox.js";
export { ListCursor } from "./listbox/listCursor.js";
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
export { SCHEME_PICKER_CLASS } from "./className/schemePickerClassName.js";
export { createSchemePicker } from "./scheme/schemePicker.js";
export { Slider, finishSlidersIn, sliderOf } from "./slider/index.js";
export { SLIDER_CLASS } from "./className/sliderClassName.js";
export { CHECKBOX_CLASS } from "./className/checkboxClassName.js";
export { createCheckbox, setCheckboxState, triStateOf } from "./checkbox.js";
export { LABEL_CLASS } from "./className/labelClassName.js";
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
  PlacementOpts,
  PlacementBox,
  SurfaceSize,
  SchemePicker,
  SliderOptions,
} from "./type.js";
