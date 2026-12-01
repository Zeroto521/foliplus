// ui/visuallyHiddenClassName — single source for the shared screen-reader-only class token.
//
// This token lives in css/common/reset.css. An aria-live region can be announced
// without taking layout space by joining this class with its component class;
// one owner keeps the spelling from drifting into a second sr-only vocabulary.
const VISUALLY_HIDDEN_CLASS = {
  ROOT: "foliplus-visually-hidden",
} as const;

export { VISUALLY_HIDDEN_CLASS };
