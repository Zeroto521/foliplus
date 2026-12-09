// control/LayerControl/declared/trim — the one trim every declared string value
// uses.
import { trimSharedWhitespace } from "#platform/whitespace.js";

/** Trim a declared string value of the shared whitespace set only. Every
 *  declared-string reader that accepts a padded spelling (the hex readers
 *  border / fill / icon / marker_color, the glyph reader) uses this; a reader
 *  must never call String.prototype.trim() itself, because the host default
 *  disagrees with Python's str.strip() on U+001C-U+001F / U+0085 and U+FEFF.
 *  The set itself is owned by platform/whitespace.ts (the two hosts' union). */
const trimDeclaredString = (value: string): string => trimSharedWhitespace(value);

export { trimDeclaredString };
