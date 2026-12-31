// ui/className/dropdown — single source for the shared dropdown class names.
//
// The dropdown primitive's vocabulary was an inline object in dropdown.ts; the
// class-owner guard could not see it (dropdown.ts is not a *ClassName.ts owner
// file), so every token sat in the baseline as scanner-blind. Moving it here
// gives each token a declared owner the guard scans, and every consumer reads
// the one spelling.
//
// Pure data — no runtime import, no map, no DOM — so any layer may import it.
import { STATE } from "./state.js";

const DROPDOWN_CLASS = {
  WRAPPER: "foliplus-dropdown",
  TRIGGER: "foliplus-dropdown-trigger",
  LABEL: "foliplus-dropdown-label",
  PLACEHOLDER: "foliplus-dropdown-placeholder",
  LIST: "foliplus-dropdown-list",
  OPTION: "foliplus-dropdown-option",
  OPTION_LABEL: "foliplus-dropdown-option-label",
  OPEN: "foliplus-dropdown-open",
  UP: "foliplus-dropdown-up",
  PORTAL: "foliplus-dropdown-portal",
  SELECTED: STATE.SELECTED,
  NATIVE_HOST: "foliplus-dropdown-native-host",
} as const;

type DropdownClass = (typeof DROPDOWN_CLASS)[keyof typeof DROPDOWN_CLASS];

export { DROPDOWN_CLASS };
export type { DropdownClass };
