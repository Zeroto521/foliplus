// ui/className/state — single source for the shared state-class tokens.
//
// A state class is a class a control toggles to reflect runtime state (the
// panel is pinned, the slider is dragging, the locate button is locating, the
// measure shell is measuring). One spelling here; every consumer reads through
// it and the state-class guard asserts single source. Keys carry no IS_
// redundancy (DRAGGING, not IS_DRAGGING); the value is always
// `foliplus-is-<state>`. This module is pure data — no runtime import, no map,
// no DOM — so any layer may import it.
const STATE = {
  DRAGGING: "foliplus-is-dragging",
  PANNING: "foliplus-is-panning",
  ON: "foliplus-is-on",
  VALUE_EDGE: "foliplus-is-edge",
  CAN_PAN: "foliplus-is-can-pan",
  DISABLED: "foliplus-is-disabled",
  EDITING: "foliplus-is-editing",
  ACTIVE: "foliplus-is-active",
  COLLAPSED: "foliplus-is-collapsed",
  EXPANDED: "foliplus-is-expanded",
  PINNED: "foliplus-is-pinned",
  SELECTED: "foliplus-is-selected",
  LOCATING: "foliplus-is-locating",
  MEASURING: "foliplus-is-measuring",
  LOCKED: "foliplus-is-locked",
} as const;

export { STATE };
