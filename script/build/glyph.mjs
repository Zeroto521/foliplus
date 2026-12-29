// script/build/glyph — plain-width status glyphs, so CLI tables stay column-aligned in any terminal
/**
 * Shared status markers for `script/` CLI output.
 *
 * Plain Unicode text symbols (no emoji variation selectors) so console tables
 * stay column-aligned — emoji have ambiguous/variable width — and render in
 * narrow or legacy terminals. Shared by bundle-size-check and build.
 */

/** Bundle size status markers (over/trivial/low/up/down/same/new/missing). */
const STATUS_GLYPH = {
  over: "✗",
  trivial: "≈",
  low: "⚠",
  up: "↑",
  down: "↓",
  same: "·",
  new: "✚",
  missing: "?",
};

/** Warning (U+26A0 without the emoji variation selector) — the one glyph for
 *  the low-margin warning, shared with the status table above. */
const WARN = STATUS_GLYPH.low;
/** Success / all-good. */
const OK = "✓";
/** Failure — the one glyph for the over-threshold marker. */
const FAIL = STATUS_GLYPH.over;

export { FAIL, OK, STATUS_GLYPH, WARN };
