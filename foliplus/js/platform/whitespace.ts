// platform/whitespace — the one whitespace set shared by the Python and JS hosts.
import { SHARED_WHITESPACE_CODEPOINTS } from "./whitespaceTable.js";

/** The whitespace set both stacks normalize with, as explicit code points.
 *
 *  This is the UNION of the two hosts' whitespace sets, not either host's
 *  default: Python's str.isspace() includes U+001C-U+001F / U+0085 that
 *  JavaScript keeps, JavaScript's WhiteSpace/LineTerminator set includes
 *  U+FEFF (a BOM pasted from a CSV) that Python keeps, and an author pasting
 *  from rich text or CJK input brings U+2000-U+200A, U+2028/U+2029, U+202F,
 *  U+205F or U+3000. A value that crosses the Python-to-JS boundary (a
 *  declared string, a folder identity key) must be read identically on both
 *  stacks, so both sides normalize with this union rather than their host
 *  default.
 *
 *  The table is data: foliplus/_whitespace.json is the single source and
 *  whitespaceTable.ts is generated from it (script/build/emit-whitespace.mjs);
 *  foliplus/_whitespace.py reads the same JSON. Do not hand-edit the table. */
const SHARED_WHITESPACE_CLASS = SHARED_WHITESPACE_CODEPOINTS.map(
  codepoint => `\\u{${codepoint.toString(16)}}`,
).join("");
const SHARED_WHITESPACE_RUN_RE = new RegExp(
  `[${SHARED_WHITESPACE_CLASS}]+`,
  "gu",
);
const SHARED_WHITESPACE_EDGES_RE = new RegExp(
  `^[${SHARED_WHITESPACE_CLASS}]+|[${SHARED_WHITESPACE_CLASS}]+$`,
  "gu",
);

/** Collapse each run of shared whitespace to one ASCII space. */
const foldSharedWhitespace = (value: string): string =>
  value.replace(SHARED_WHITESPACE_RUN_RE, " ");

/** Strip the shared whitespace set from both ends only; internal runs stay. */
const trimSharedWhitespace = (value: string): string =>
  value.replace(SHARED_WHITESPACE_EDGES_RE, "");

export { foldSharedWhitespace, trimSharedWhitespace };
