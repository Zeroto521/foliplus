// ui/className/panel — single source for panel class names.
//
// These names are shared across the platform/ui/core layers (form rows are used
// by ui/rampForm and ui/label/labelControl, affordances by the layer control panels and
// the heatmap panel template), so they live here in ui/ — a class name is a
// contract, and two copies have already drifted once (SearchControl's close
// button). One spelling here; every consumer reads through it.
//
// The keys mirror the DOM vocabulary: form-row/label/control/inline,
// toggle switch/slider, section divider, button row, panel button, the shared
// control button skin, read-only, hidden, and the panel header/close/title/icon
// chrome.
import { STATE } from "./state.js";

const PANEL_CLASS = {
  FORM_ROW: "foliplus-form-row",
  FORM_LABEL: "foliplus-form-label",
  FORM_CONTROL: "foliplus-form-control",
  FORM_INLINE: "foliplus-form-inline",
  TOGGLE_SWITCH: "foliplus-toggle-switch",
  TOGGLE_SLIDER: "foliplus-toggle-slider",
  TOGGLE_BTN: "foliplus-toggle-btn",
  TOOL_BAR: "foliplus-tool-bar",
  SECTION_DIVIDER: "foliplus-section-divider",
  BTN_ROW: "foliplus-btn-row",
  PANEL_BTN: "foliplus-panel-btn",
  TOOL_BTN: "foliplus-tool-btn",
  READONLY: "foliplus-readonly",
  HIDDEN: "foliplus-hidden",
  HEADER: "foliplus-panel-header",
  CLOSE_BTN: "foliplus-close-btn",
  TITLE: "foliplus-header-title",
  ICON: "foliplus-header-icon",
  // Panel shell chrome -- the fold panel / row panel / wrap / content /
  // pinned / align-right / control-button vocabulary shared by the panel
  // shell builder and its consumers. Some were module-local consts in
  // ui/panel/host.ts; one spelling here.
  PANEL: "foliplus-panel",
  ROW_PANEL: "foliplus-row-panel",
  CONTENT: "foliplus-panel-content",
  WRAP: "foliplus-panel-wrap",
  PINNED: STATE.PINNED,
  ROW_PANEL_UP: "foliplus-row-panel-up",
  CTRL_BTN: "foliplus-ctrl-btn",
  FOLD: "foliplus-ctrl-fold",
  ALIGN_RIGHT: "foliplus-align-right",
  // Panel shell state — a panel is expanded or collapsed, a list item or
  // button row carries the active marker. Shared by ui/panel/host.ts and
  // the four component const maps that used to spell each one themselves.
  COLLAPSED: STATE.COLLAPSED,
  EXPANDED: STATE.EXPANDED,
  ACTIVE: STATE.ACTIVE,
} as const;

type PanelClass = (typeof PANEL_CLASS)[keyof typeof PANEL_CLASS];

export { PANEL_CLASS };
export type { PanelClass };
