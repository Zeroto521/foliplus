// core/layer/model/folderName — the single source for folder-name validation (cap, normalisation, display).
//
// The cap and the normalisation are shared by every entry a folder name can
// reach the panel through: the author's declaration (Python + the JS reader)
// and the panel's own create / rename paths. One invariant, one decision point.
//
// Pure functions, no DOM / CONFIG / persistence dependency. The name vocabulary
// lives here so the folder view (folderView) can own folder naming
// without also owning the name rules.
import { foldSharedWhitespace, trimSharedWhitespace } from "#platform/whitespace.js";

/** The longest folder name a declaration may carry, in Unicode code points.
 *  Mirrors FOLDER_NAME_MAX in Python's foliplus/_declaration/key.py: a folder
 *  name is a short label read on a list row, not a data field, and the cap
 *  must match across stacks so Python and JS cannot disagree about which
 *  names reach the panel. */
const FOLDER_NAME_MAX = 64;

/** Identity/merge/sort key for a folder name.
 *
 *  NFC → fold internal whitespace runs to one space → trim → lowercase. The
 *  lowercasing is the JS layer #905 deliberately left to this card: Python
 *  emits the author's display spelling (NFC + trim + whitespace fold only), and
 *  the JS side folds case so `Roads` / `roads` / `  roads ` are one folder.
 *
 *  Whitespace is the union of the two hosts' sets, not either host's `\s`
 *  (see platform/whitespace.ts): Python's `\s` folds U+001C-U+001F / U+0085
 *  and keeps U+FEFF, JS's folds U+FEFF and keeps the rest. The folder key is a
 *  cross-stack identity, so both sides normalise with the union.
 *
 *  Locale-independent by construction: `toLowerCase()` uses the Unicode
 *  Default Case Conversion, not a locale table, and no `localeCompare` is
 *  used anywhere in the ordering (invariant 2). */
const normalizeFolderName = (name: string): string =>
  trimSharedWhitespace(foldSharedWhitespace(name.normalize("NFC"))).toLowerCase();

/** The display spelling for a folder: shared-whitespace trim only, no NFC /
 *  casefold. The first-seen raw spelling wins and is never normalised for
 *  display. */
const folderDisplayName = (name: string): string => trimSharedWhitespace(name);

/** The length a folder name is judged by, in Unicode code points.
 *
 *  Measured on the normalised name - the same NFC / whitespace-fold / trim
 *  the panel shows, so padding cannot disguise a long name, and counted in
 *  code points rather than UTF-8 bytes, so a name heavy in non-BMP
 *  characters is judged by what the author reads. Mirrors the Python
 *  reader, which measures the identical normalisation. */
const folderNameLength = (name: string): number =>
  [...trimSharedWhitespace(foldSharedWhitespace(name.normalize("NFC")))].length;

/** Whether a folder name exceeds {@link FOLDER_NAME_MAX}.
 *
 *  The single decision point for the cap, so one invariant cannot be
 *  guarded at one entry and not another: the author's declaration (Python
 *  and the JS reader) and the panel's own create / rename paths all ask
 *  this. */
const folderNameTooLong = (name: string): boolean =>
  folderNameLength(name) > FOLDER_NAME_MAX;

export {
  FOLDER_NAME_MAX,
  normalizeFolderName,
  folderDisplayName,
  folderNameLength,
  folderNameTooLong,
};
