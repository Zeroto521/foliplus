// ui/key — the shared keyboard-key vocabulary.
//
// `event.key` values cross the DOM boundary as raw host strings ("ArrowDown",
// "Enter", "Escape", …). A bare literal repeated across listbox/listCursor/slider
// and the control layers is a second spelling of the same key and drifts; this
// table is the single source, and `Key` is derived from it so a consumer that
// compares `event.key` against a key uses the vocabulary type. The values are
// the host protocol (case-sensitive KeyboardEvent.key), not foliplus chrome, so
// the table is an A-class vocabulary per the string-literal adjudication.
const KEY = {
  ARROW_DOWN: "ArrowDown",
  ARROW_UP: "ArrowUp",
  ARROW_LEFT: "ArrowLeft",
  ARROW_RIGHT: "ArrowRight",
  ENTER: "Enter",
  ESCAPE: "Escape",
  TAB: "Tab",
  PAGE_UP: "PageUp",
  PAGE_DOWN: "PageDown",
  HOME: "Home",
  END: "End",
  DELETE: "Delete",
  BACKSPACE: "Backspace",
  SPACE: " ",
} as const;

type Key = (typeof KEY)[keyof typeof KEY];

export { KEY };
export type { Key };
