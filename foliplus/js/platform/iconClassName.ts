// platform/iconClassName — icon class vocabulary for template-embedded tokens.
//
// Both tokens are embedded in SVG/div template strings inside platform/icon.ts
// (a scanner-blind module), so they live in a *ClassName.ts owner file that
// class-owner can see.
const ICON_CLASS = {
  /** The loading spinner's animation/rotation class. */
  SPIN: "foliplus-spin",
  /** The measure pin's shell (the `.foliplus-pin` div). The literal lives
   *  here because platform/icon.ts embeds it in a template string (scanner
   *  blind); its style is owned by css/common/menu.css. This is the reviewed
   *  exception pinned by import-boundary's platform-chrome-token rule. */
  PIN: "foliplus-pin",
} as const;

type IconClass = (typeof ICON_CLASS)[keyof typeof ICON_CLASS];

export { ICON_CLASS };
export type { IconClass };
