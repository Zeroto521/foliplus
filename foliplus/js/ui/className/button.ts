// ui/className/button — single source for the shared button-look dot tokens.
//
// The dot look (`.foliplus-dot` / `-hollow` / `-solid`) lives in
// css/common/button.css and is shared by the measure nodes and the export
// crop-box anchors. Each token is declared once here; consumers join them
// with their local positioning hook at the call site, so the class-owner
// guard sees every token with exactly one owner.
//
// This module is pure data — no runtime import, no map, no DOM — so any
// layer may import it.
const BUTTON_CLASS = {
  DOT: "foliplus-dot",
  DOT_HOLLOW: "foliplus-dot-hollow",
  DOT_SOLID: "foliplus-dot-solid",
} as const;

type ButtonClass = (typeof BUTTON_CLASS)[keyof typeof BUTTON_CLASS];

/** The dot look's fill variant. The table is the only source of the strings:
 *  the union indexes it and every construction / compare uses its members. */
const DOT_KIND = {
  HOLLOW: "hollow",
  SOLID: "solid",
} as const;

type DotKind = (typeof DOT_KIND)[keyof typeof DOT_KIND];

export { BUTTON_CLASS, DOT_KIND };
export type { ButtonClass, DotKind };
