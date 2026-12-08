// platform/whitespace — the one whitespace set shared by the Python and JS hosts.

/** The whitespace set both stacks normalise with, as explicit code points.
 *
 *  This is the UNION of the two hosts' whitespace sets, not either host's
 *  default: Python's str.isspace() includes U+001C-U+001F / U+0085 that
 *  JavaScript keeps, JavaScript's WhiteSpace/LineTerminator set includes
 *  U+FEFF (a BOM pasted from a CSV) that Python keeps, and an author pasting
 *  from rich text or CJK input brings U+2000-U+200A, U+2028/U+2029, U+202F,
 *  U+205F or U+3000. A value that crosses the Python-to-JS boundary (a
 *  declared string, a folder identity key) must be read identically on both
 *  stacks, so both sides normalise with this union rather than their host
 *  default.
 *
 *  KEEP IN STEP with SHARED_WHITESPACE_CODEPOINTS in foliplus/_whitespace.py:
 *  the cross-stack guard (test/python/guard/test_face_vocabulary.py) compares
 *  both literals. */
const SHARED_WHITESPACE_CODEPOINTS: readonly number[] = [
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x85, 0xa0, 0x1680,
  0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009,
  0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
];
const SHARED_WHITESPACE_CLASS = SHARED_WHITESPACE_CODEPOINTS.map(
  codepoint => `\\u{${codepoint.toString(16)}}`,
).join("");
const SHARED_WHITESPACE_RUN = new RegExp(`[${SHARED_WHITESPACE_CLASS}]+`, "gu");
const SHARED_WHITESPACE_EDGES = new RegExp(
  `^[${SHARED_WHITESPACE_CLASS}]+|[${SHARED_WHITESPACE_CLASS}]+$`,
  "gu",
);

/** Collapse each run of shared whitespace to one ASCII space. */
const foldSharedWhitespace = (value: string): string =>
  value.replace(SHARED_WHITESPACE_RUN, " ");

/** Strip the shared whitespace set from both ends only; internal runs stay. */
const trimSharedWhitespace = (value: string): string =>
  value.replace(SHARED_WHITESPACE_EDGES, "");

export { SHARED_WHITESPACE_CODEPOINTS, foldSharedWhitespace, trimSharedWhitespace };
