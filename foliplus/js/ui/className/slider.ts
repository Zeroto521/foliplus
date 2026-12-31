// ui/className/slider — single source for slider class names.
//
// Kept free of any foliplus runtime import: the primitive is usable without a
// map, so its vocabulary cannot live in LayerControl/const.ts (that module
// reads the map's container at import time). The primitive and its tests
// import this module directly.
import { STATE } from "./state.js";

const SLIDER_CLASS = {
  ROOT: "foliplus-slider",
  TRACK: "foliplus-slider-track",
  RAIL: "foliplus-slider-rail",
  FILL: "foliplus-slider-fill",
  MARKS: "foliplus-slider-marks",
  DOT: "foliplus-slider-dot",
  DOT_CURRENT: "foliplus-slider-dot-current",
  DOT_COVERED: "foliplus-slider-dot-covered",
  THUMB: "foliplus-slider-thumb",
  VALUES: "foliplus-slider-values",
  VALUE_MIN: "foliplus-slider-value-min",
  VALUE_MAX: "foliplus-slider-value-max",
  VALUE_CURRENT: "foliplus-slider-value-current",
  VALUE_EDGE: STATE.VALUE_EDGE,
  BUBBLE: "foliplus-slider-bubble",
  ON: STATE.ON,
  LABEL_HIDDEN: "foliplus-slider-label-hidden",
  DRAGGING: STATE.DRAGGING,
  CAN_PAN: STATE.CAN_PAN,
  IS_PANNING: STATE.PANNING,
  DISABLED: STATE.DISABLED,
} as const;

type SliderClass = (typeof SLIDER_CLASS)[keyof typeof SLIDER_CLASS];

export { SLIDER_CLASS };
export type { SliderClass };
