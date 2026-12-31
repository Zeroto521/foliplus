// ui/className/form — single source for the shared form-input class names.
//
// These names are the skin/select chrome shared by every control panel row
// (HeatmapControl template, LayerControl style rows, core/label, and the ui
// primitives themselves). A class name is a contract, and two copies have
// already drifted once (SearchControl's close button); one spelling here,
// every consumer reads through it. The keys mirror the DOM vocabulary:
// input-skin (the shared input chrome), form-select (the select chrome),
// color-input and number-input (the color/number input chrome).
//
// This module is pure data — no runtime import, no map, no DOM — so any
// layer may import it.
import { STATE } from "./state.js";

const FORM_CLASS = {
  INPUT_SKIN: "foliplus-input-skin",
  INPUT: "foliplus-input",
  FORM_SELECT: "foliplus-form-select",
  CLASSES_SELECT: "foliplus-classes-select",
  COLOR_INPUT: "foliplus-form-color-input",
  NUMBER_INPUT: "foliplus-form-number-input",
  NUMBER_GROUP: "foliplus-form-number-group",
  NUMBER_SUFFIX: "foliplus-form-number-suffix",
  /** Wrapper state while the number field is being edited: hides the suffix so
   *  the user sees only the digits. Toggled by numberInput's focus/blur. */
  /** The shared state class for a focused number field: the slider family uses
   *  the same is-* vocabulary (is-dragging / is-panning / is-disabled), so the
   *  editing state is one token a stylesheet contract can assert. */
  NUMBER_EDITING: STATE.EDITING,
} as const;

type FormClass = (typeof FORM_CLASS)[keyof typeof FORM_CLASS];

export { FORM_CLASS };
export type { FormClass };
