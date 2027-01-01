"""Tests for ``script/check/style_check.py`` — the code-style rules.

The script is a check-only gate: it reports ``file:line: message`` and exits 1
when any rule fires. It cannot auto-fix — the fix is a refactor in the editor.

Five rules are checked:

  1. one value export block at file end, optionally followed by a single
     ``export type { ... }`` block; inline ``type X`` in a value export must be
     split; re-exports are barrel-only;
  2. singular file names for TS and Python modules (``pelias``, ``focus``,
     ``canvas`` are whitelisted). A leading ``test_`` is the Python mirror
     marker, not part of the noun, so it is stripped before the check —
     ``test_arg_alias.py`` is judged as ``arg_alias``;
  3. American spelling in identifiers and string literals — comments are
     exempt because they carry English prose;
  4. CSS custom properties must carry the ``--foliplus-`` prefix (declarations,
     ``var()`` references and JS string literals alike);
  5. a file's basename must not share a name with a sibling directory (the
     B-type stutter that made ``./focus.js`` and ``./focus/index.js`` point at
     different modules).

The two ``strip_*`` helpers are the load-bearing part: rule 1 needs strings
*blanled* so ``// export { }`` and ``"{"`` cannot fake a brace, while rule 3
needs strings *kept* so a British word in a user-facing string is still seen.
Rule 3 additionally needs a line-spanning block-comment state machine: a
per-line stripper treats each continuation line of a ``/* ... */`` block as
plain code, which is how English prose would otherwise be reported as a
spelling violation.

Coverage target: full branch coverage of every helper plus the CLI entry
point. ``check_export_blocks`` / ``check_spelling`` are called with line
lists directly so they do not touch the filesystem; ``check_file`` and
``main`` use ``tmp_path`` files because they open paths.
"""

from __future__ import annotations

import re
import runpy
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parents[3]
SCRIPT = REPO_ROOT / "script" / "check" / "style_check.py"


class _ModuleView:
    """Attribute access over runpy globals for concise test calls."""

    def __init__(self, namespace: dict):
        self._ns = namespace

    def __getattr__(self, name: str):
        try:
            return self._ns[name]
        except KeyError as exc:
            raise AttributeError(name) from exc

    def __getitem__(self, name: str):
        return self._ns[name]


mod = _ModuleView(runpy.run_path(str(SCRIPT)))


def _whitelist_literal() -> str:
    """The ``PLURAL_WHITELIST = { ... }`` source text.

    ``runpy`` returns a copy of the executed globals, so the set itself cannot
    report source order — the guards below read the literal to keep the
    "Sorted; add new entries alphabetically" contract mechanical.
    """
    source = SCRIPT.read_text(encoding="utf-8")
    return source.split("PLURAL_WHITELIST = {", 1)[1].split("}", 1)[0]


def _run(argv: list[str], *, capsys, monkeypatch) -> int:
    """Invoke ``main()`` with ``argv`` as ``sys.argv[1:]``.

    ``main`` indexes ``sys.argv[1:]``, so the list it sees must start with a
    program name. The tests pass only the file paths here.
    """
    monkeypatch.setattr(sys, "argv", ["style_check.py", *argv])
    return mod.main()


class TestStripCommentsAndStrings:
    """Rule 1's helper: comments and string contents become spaces.

    It is only used for brace/export matching, so strings may be blanked —
    the point is that ``export {`` inside a comment or a string cannot be
    mistaken for a real export block.
    """

    def test_line_comment_is_truncated(self):
        assert mod.strip_comments_and_strings("a // export { x }") == "a "

    def test_line_comment_at_start(self):
        assert mod.strip_comments_and_strings("// export { x }") == ""

    def test_double_quoted_string_is_blanked(self):
        assert mod.strip_comments_and_strings('export { "a" }') == "export {     }"

    def test_single_quoted_string_is_blanked(self):
        assert mod.strip_comments_and_strings("export { 'a' }") == "export {     }"

    def test_template_string_is_blanked(self):
        assert mod.strip_comments_and_strings("export { `a` }") == "export {     }"

    def test_escaped_quote_inside_string(self):
        """A backslash inside a string must not terminate the string."""
        assert mod.strip_comments_and_strings('export { "a\\"b" }') == "export {      }"

    def test_escaped_backslash_at_string_end(self):
        """``"a\\"`` — the escape swallows the closing quote."""
        assert mod.strip_comments_and_strings('export { "a\\" }') == "export {     "

    def test_unterminated_string_is_blanked_to_eol(self):
        assert mod.strip_comments_and_strings('export { "a }') == "export {     "

    def test_multiple_strings_and_comment(self):
        out = mod.strip_comments_and_strings("a \"x\" b'y' c `z` // tail")
        assert out == "a     b    c     "

    def test_empty_string_is_clean(self):
        assert mod.strip_comments_and_strings("") == ""

    def test_slash_alone_is_kept(self):
        assert mod.strip_comments_and_strings("a / b") == "a / b"

    def test_single_slash_before_end_is_kept(self):
        assert mod.strip_comments_and_strings("a /") == "a /"


class TestStripCommentsLine:
    """Rule 3's helper: comments go, strings stay, block state carries over.

    Returns ``(code, in_block_after_line)``. Strings are copied verbatim so a
    British word in a user-facing string is still checked; comments are dropped
    because they hold English prose.
    """

    def test_line_comment_is_truncated(self):
        out, in_block = mod.strip_comments_line("a // colour", False)
        assert out == "a "
        assert in_block is False

    def test_block_comment_open_closes_state(self):
        out, in_block = mod.strip_comments_line("a /* colour */ b", False)
        assert out == "a  b"
        assert in_block is False

    def test_block_comment_open_carries_across_lines(self):
        """The middle line of a multi-line ``/* */`` is dropped entirely."""
        out, in_block = mod.strip_comments_line("/* colour", False)
        assert out == ""
        assert in_block is True
        out, in_block = mod.strip_comments_line("colour still inside", in_block)
        assert out == ""
        assert in_block is True
        out, in_block = mod.strip_comments_line("colour */", in_block)
        assert out == ""
        assert in_block is False

    def test_text_after_closing_block_survives(self):
        out, in_block = mod.strip_comments_line("/* c */ colour", False)
        assert out == " colour"
        assert in_block is False

    def test_open_with_text_after_is_carried(self):
        out, in_block = mod.strip_comments_line("/* open colour /* inner", False)
        assert out == ""
        assert in_block is True

    def test_double_star_without_slash_does_not_close(self):
        out, in_block = mod.strip_comments_line("colour ** colour", True)
        assert out == ""
        assert in_block is True

    def test_star_only_does_not_close(self):
        out, in_block = mod.strip_comments_line("colour *", True)
        assert out == ""
        assert in_block is True

    def test_closing_at_last_two_chars(self):
        out, in_block = mod.strip_comments_line("colour */", True)
        assert out == ""
        assert in_block is False

    def test_double_star_at_end_without_slash_stays_open(self):
        out, in_block = mod.strip_comments_line("colour **", True)
        assert out == ""
        assert in_block is True

    def test_string_is_kept_verbatim(self):
        out, in_block = mod.strip_comments_line('const x = "colour"', False)
        assert out == 'const x = "colour"'
        assert in_block is False

    def test_slash_slash_inside_string_is_not_a_comment(self):
        out, in_block = mod.strip_comments_line('export "a // b" colour', False)
        assert out == 'export "a // b" colour'
        assert in_block is False

    def test_slash_star_inside_string_is_not_a_comment(self):
        out, in_block = mod.strip_comments_line('export "a /* b" colour', False)
        assert out == 'export "a /* b" colour'
        assert in_block is False

    def test_escaped_quote_inside_string(self):
        out, in_block = mod.strip_comments_line('export "a\\"b" colour', False)
        assert out == 'export "a\\"b" colour'
        assert in_block is False

    def test_escaped_backslash_at_string_end(self):
        """The escape swallows the closing quote, so the string runs to EOL."""
        out, in_block = mod.strip_comments_line('export "a\\" colour', False)
        assert out == 'export "a\\" colour'
        assert in_block is False

    def test_escaped_char_is_copied_two_chars_at_a_time(self):
        """``\\n`` inside a string is copied verbatim as two characters."""
        out, in_block = mod.strip_comments_line(r"export \"a\nb\" colour", False)
        assert out == r"export \"a\nb\" colour"
        assert in_block is False

    def test_unterminated_string_closes_state(self):
        out, in_block = mod.strip_comments_line('export "colour', False)
        assert out == 'export "colour'
        assert in_block is False

    def test_single_quote_string_is_kept(self):
        out, in_block = mod.strip_comments_line("export 'colour'", False)
        assert out == "export 'colour'"
        assert in_block is False

    def test_template_string_is_kept(self):
        out, in_block = mod.strip_comments_line("export `colour`", False)
        assert out == "export `colour`"
        assert in_block is False

    def test_block_comment_open_at_end_of_line(self):
        """``/*`` as the last two characters opens state with nothing after."""
        out, in_block = mod.strip_comments_line("a /*", False)
        assert out == "a "
        assert in_block is True

    def test_single_slash_at_end_is_kept(self):
        out, in_block = mod.strip_comments_line("a /", False)
        assert out == "a /"
        assert in_block is False

    def test_slash_slash_inside_block_is_ignored(self):
        """Inside a block comment, ``//`` is prose, not a line comment."""
        out, in_block = mod.strip_comments_line("colour // colour", True)
        assert out == ""
        assert in_block is True

    def test_slash_star_inside_block_is_ignored(self):
        """A nested ``/*`` does not extend the comment."""
        out, in_block = mod.strip_comments_line("colour /* colour", True)
        assert out == ""
        assert in_block is True

    def test_empty_line_outside_block(self):
        out, in_block = mod.strip_comments_line("", False)
        assert out == ""
        assert in_block is False

    def test_empty_line_inside_block(self):
        out, in_block = mod.strip_comments_line("", True)
        assert out == ""
        assert in_block is True


class TestCheckSpelling:
    """Rule 3: British spellings in identifiers and string literals."""

    def test_clean_lines_have_no_violations(self):
        assert mod.check_spelling(["const color = 'red'\n"]) == []

    def test_british_identifier_is_reported(self):
        v = mod.check_spelling(["const colour = 'red'\n"])
        assert len(v) == 1
        assert v[0][0] == 1
        assert "British spelling `colour`" in v[0][1]
        assert "use `color`" in v[0][1]

    def test_british_word_in_string_is_reported(self):
        v = mod.check_spelling(['const msg = "pick a colour"\n'])
        assert len(v) == 1
        assert v[0][0] == 1

    def test_british_word_in_line_comment_is_exempt(self):
        """Comments carry English prose — they must stay unflagged."""
        assert mod.check_spelling(["// pick a colour\n"]) == []

    def test_british_word_in_multiline_block_comment_is_exempt(self):
        """The per-line fallback that motivated the state machine."""
        lines = ["/* pick a", "colour", "for the chart */\n"]
        assert mod.check_spelling(lines) == []

    def test_british_word_after_closing_block_is_reported(self):
        lines = ["/* prose */ const colour = 1\n"]
        v = mod.check_spelling(lines)
        assert len(v) == 1
        assert v[0][0] == 1

    def test_line_numbering_counts_from_one(self):
        v = mod.check_spelling(["clean\n", "clean\n", "const colour = 1\n"])
        assert len(v) == 1
        assert v[0][0] == 3

    def test_multiple_words_on_one_line_each_reported(self):
        v = mod.check_spelling(["const colour = neighbour\n"])
        assert len(v) == 2
        assert "colour" in v[0][1]
        assert "neighbour" in v[1][1]

    def test_case_insensitive_match(self):
        v = mod.check_spelling(["const Colour = 1\n"])
        assert len(v) == 1
        assert "`Colour`" in v[0][1]

    def test_all_caps_match_is_reported(self):
        v = mod.check_spelling(["const COLOUR = 1\n"])
        assert len(v) == 1
        assert "use `color`" in v[0][1]

    def test_word_guarded_by_underscore_is_reported(self):
        """``colour_foo`` is one identifier whose first segment is British.

        Renamed from the old "not reported" pin: the segment check exists
        precisely to catch compound identifiers the word-boundary regex
        missed, so ``colour_foo`` must now fire.
        """
        v = mod.check_spelling(["const colour_foo = 1\n"])
        assert len(v) == 1
        assert "`colour`" in v[0][1]

    def test_word_guarded_by_digit_is_not_reported(self):
        assert mod.check_spelling(["const colour2 = 1\n"]) == []

    def test_word_inside_camel_case_is_reported(self):
        """``myColour`` splits to ``my``/``Colour`` — the segment must fire."""
        v = mod.check_spelling(["const myColour = 1\n"])
        assert len(v) == 1
        assert "use `color`" in v[0][1]

    def test_word_prefixing_longer_identifier_is_reported(self):
        v = mod.check_spelling(["const colourValue = 1\n"])
        assert len(v) == 1
        assert "`colour`" in v[0][1]

    def test_dollar_guard_blocks_match(self):
        """``$`` is a segment separator like ``_`` — ``colour$`` fires as ``colour``."""
        v = mod.check_spelling(["const colour$ = 1\n"])
        assert len(v) == 1
        assert "`colour`" in v[0][1]

    def test_longest_match_wins_over_prefix(self):
        """``colours`` must map to ``colors``, not to ``colour`` + leftover ``s``."""
        v = mod.check_spelling(["const colours = 1\n"])
        assert len(v) == 1
        assert "`colours`" in v[0][1]
        assert "use `colors`" in v[0][1]

    @pytest.mark.parametrize(
        ("word", "fix"),
        [
            ("normalise", "normalize"),
            ("normalised", "normalized"),
            ("normalises", "normalizes"),
            ("normalising", "normalizing"),
            ("normaliser", "normalizer"),
            ("normalisers", "normalizers"),
            ("behaviour", "behavior"),
            ("behaviours", "behaviors"),
            ("centre", "center"),
            ("centres", "centers"),
            ("centred", "centered"),
            ("centring", "centering"),
            ("honoured", "honored"),
            ("honouring", "honoring"),
            ("recognise", "recognize"),
            ("recognised", "recognized"),
            ("recognises", "recognizes"),
            ("neighbour", "neighbor"),
            ("neighbours", "neighbors"),
            ("recolour", "recolor"),
            ("recoloured", "recolored"),
            ("colouring", "coloring"),
            ("colourful", "colorful"),
        ],
    )
    def test_each_dictionary_entry_resolves(self, word: str, fix: str):
        v = mod.check_spelling([f"const x = '{word}'\n"])
        assert len(v) == 1
        assert f"use `{fix}`" in v[0][1]

    def test_american_spelling_is_clean(self):
        assert mod.check_spelling(["const color = normalize(c, 'centered')\n"]) == []

    def test_word_in_template_string_is_reported(self):
        v = mod.check_spelling(["const s = `pick a colour`\n"])
        assert len(v) == 1
        assert v[0][0] == 1

    def test_comment_after_string_is_still_exempt(self):
        """String content is checked; the trailing comment is not."""
        v = mod.check_spelling(['const s = "colour" // colour\n'])
        assert len(v) == 1
        assert "colour" in v[0][1]

    def test_escaped_slash_in_string_does_not_open_comment(self):
        """``"a\\"`` swallows the quote, so the rest stays string content."""
        v = mod.check_spelling(['const s = "a\\" colour\n'])
        assert len(v) == 1


class TestCheckExportBlocks:
    """Rule 1: one value export block, optional single type block."""

    def test_barrel_file_is_exempt(self):
        path = "index.ts"
        lines = [
            "export * from './a.js'\n",
            "export { b } from './b.js'\n",
            "export { c, type D } from './c.js'\n",
        ]
        assert mod.check_export_blocks(lines, path) == []

    def test_type_file_is_exempt(self):
        path = "type.ts"
        lines = [
            "export { type A, type B } from './a.js'\n",
            "export { type C, type D } from './b.js'\n",
        ]
        assert mod.check_export_blocks(lines, path) == []

    def test_multiple_type_files_are_excluded(self):
        path = "types.ts"
        lines = [
            "export { type A, type B } from './a.js'\n",
            "export { type C, type D } from './b.js'\n",
        ]
        assert mod.check_export_blocks(lines, path) == []

    def test_single_value_export_block_is_clean(self):
        path = "a.ts"
        lines = [
            "const x = 1\n",
            "const y = 2\n",
            "export { x, y }\n",
        ]
        assert mod.check_export_blocks(lines, path) == []

    def test_single_value_then_single_type_block_is_clean(self):
        path = "a.ts"
        lines = [
            "const x = 1\n",
            "export { x }\n",
            "export type { A }\n",
        ]
        assert mod.check_export_blocks(lines, path) == []

    def test_inline_type_in_value_export_is_reported(self):
        path = "a.ts"
        lines = ["export { x, type B, y }\n"]
        v = mod.check_export_blocks(lines, path)
        assert len(v) == 1
        assert v[0][0] == 1
        assert "inline `type X`" in v[0][1]

    def test_multiple_value_blocks_are_reported_at_first_line(self):
        path = "a.ts"
        lines = [
            "export { x }\n",
            "export { y }\n",
            "export { z }\n",
        ]
        v = mod.check_export_blocks(lines, path)
        assert len(v) == 1
        assert v[0][0] == 1
        assert "3 value export blocks" in v[0][1]

    def test_multiple_type_blocks_are_reported_at_first_line(self):
        path = "a.ts"
        lines = [
            "export type { A }\n",
            "export type { B }\n",
            "export type { C }\n",
        ]
        v = mod.check_export_blocks(lines, path)
        assert len(v) == 1
        assert v[0][0] == 1
        assert "3 type export blocks" in v[0][1]

    def test_star_export_in_non_barrel_is_reported(self):
        path = "a.ts"
        lines = ["export * from './b.js'\n"]
        v = mod.check_export_blocks(lines, path)
        assert len(v) == 1
        assert v[0][0] == 1
        assert "export * from" in v[0][1]

    def test_value_reexport_in_non_barrel_is_reported(self):
        path = "a.ts"
        lines = ["export { X } from './b.js'\n"]
        v = mod.check_export_blocks(lines, path)
        assert len(v) == 1
        assert v[0][0] == 1
        assert "value re-export" in v[0][1]

    def test_type_reexport_in_non_barrel_is_allowed(self):
        path = "a.ts"
        lines = [
            "export type { X } from './b.js'\n",
            "export { y }\n",
        ]
        assert mod.check_export_blocks(lines, path) == []

    def test_multiple_type_reexports_are_reported_at_first_line(self):
        path = "a.ts"
        lines = [
            "export type { X } from './a.js'\n",
            "export type { Y } from './b.js'\n",
        ]
        v = mod.check_export_blocks(lines, path)
        assert len(v) == 1
        assert v[0][0] == 1
        assert "2 type export blocks" in v[0][1]

    def test_comment_export_is_ignored(self):
        path = "a.ts"
        lines = [
            "// export { x }\n",
            "// export { y }\n",
            "export { z }\n",
        ]
        assert mod.check_export_blocks(lines, path) == []


class TestCheckPluralNames:
    """Rule 2: singular file names only."""

    def test_plural_name_is_reported(self):
        v = mod.check_plural_names("files.ts")
        assert len(v) == 1
        assert "name `files` looks plural" in v[0][1]

    def test_ses_suffix_is_reported(self):
        v = mod.check_plural_names("cases.ts")
        assert len(v) == 1

    def test_ies_suffix_is_reported(self):
        v = mod.check_plural_names("series.ts")
        assert len(v) == 1

    def test_words_ending_in_s_are_plural(self):
        for name in ["axis.ts", "basis.ts", "thesis.ts", "crisis.ts"]:
            assert mod.check_plural_names(name) != []

    def test_whitelisted_names_are_allowed(self):
        for name in ["pelias.ts", "focus.ts", "canvas.ts", "chassis.ts"]:
            assert mod.check_plural_names(name) == []
        assert mod.check_plural_names("aliases.ts") != []

    def test_abbreviation_suffixes_are_whitelisted(self):
        for name in [
            "merge-css.mjs",
            "arg-parser.mjs",
            "bundle-size.ts",
            "compress.mjs",  # verb, not a plural noun
        ]:
            assert mod.check_plural_names(name) == []

    def test_mjs_plural_module_names_are_reported(self):
        assert mod.check_plural_names("script/build-paths.mjs") != []
        assert mod.check_plural_names("script/css-layers.mjs") != []

    def test_mjs_singular_module_names_are_allowed(self):
        for name in [
            "script/build/build-path.mjs",
            "script/css-layer.mjs",
            "script/build/esbuild-config.mjs",
            "script/build/merge-css.mjs",
        ]:
            assert mod.check_plural_names(name) == []

    def test_python_module_names_are_checked(self):
        # Rule 2 covers Python modules too: `_assets.py`, `keys.py` and
        # `warnings.py` shipped past the TS/mjs-only scope and had to be
        # renamed by hand (#1335) before this rule widened.
        assert mod.check_plural_names("foliplus/_declaration/keys.py") != []
        assert mod.check_plural_names("foliplus/_declaration/warnings.py") != []
        for name in (
            "foliplus/_asset.py",
            "foliplus/_config_schema/arg_alias.py",
            "foliplus/_config_schema/__main__.py",
            "test/python/_config_schema/test_arg_alias.py",
            "script/check/style_check.py",
        ):
            assert mod.check_plural_names(name) == []
        assert mod.check_plural_names("foliplus/_config_schema/arg_aliases.py") != []
        assert (
            mod.check_plural_names("test/python/_config_schema/test_arg_aliases.py")
            != []
        )

    def test_python_mirror_test_reuses_subject_whitelist_entry(self):
        """``test_<stem>.py`` is judged as ``<stem>`` — one entry, not two."""
        for name in [
            "foliplus/_config_schema/arg_alias.py",
            "test/python/_config_schema/test_arg_alias.py",
            "test_focus.py",
            "test_pelias.py",
            "test_canvas.py",
            "test_chassis.py",
            "test_compress.py",
            "test_args.py",
            "test_css.py",
            "test_js.py",
            "test_ts.py",
            "test_eventbus.py",
            "test_dismiss.py",
        ]:
            assert mod.check_plural_names(name) == []

    def test_test_prefix_does_not_rescue_a_plural(self):
        """Stripping ``test_`` must not turn a plural subject singular."""
        for name in [
            "test_axis.py",
            "test_basis.py",
            "test_thesis.py",
            "test_crisis.py",
            "test_series.py",
            "test_cases.py",
            "test_arg_aliases.py",
            "test/python/_config_schema/test_arg_aliases.py",
        ]:
            assert mod.check_plural_names(name) != []

    def test_test_prefix_is_stripped_once(self):
        """Only one convention prefix is a marker; a second ``test_`` stays."""
        assert mod.check_plural_names("test_test_arg_alias.py") != []

    def test_test_prefix_is_python_only(self):
        """JS/TS tests are ``<stem>.test.ts`` — the prefix is Python's marker."""
        assert mod.check_plural_names("test_css.mjs") != []
        assert mod.check_plural_names("test_focus.ts") != []

    def test_case_insensitive_prefix_is_stripped(self):
        """Extension and whitelist matching are case-insensitive; so is this."""
        assert mod.check_plural_names("TEST_Focus.py") == []

    def test_hyphen_rule_runs_on_the_normalized_name(self):
        # `merge-css` passes because its last segment is whitelisted; the
        # prefix is stripped before that split, so a mirror of it passes too.
        assert mod.check_plural_names("test_merge-css.py") == []
        assert mod.check_plural_names("test_css-layers.py") != []
        assert mod.check_plural_names("test-build-paths.mjs") != []

    def test_whitelist_source_order_is_sorted(self):
        """The literal says 'Sorted' — keep that mechanically true."""
        entries = re.findall(r'^\s*"([^"]+)",', _whitelist_literal(), re.MULTILINE)
        assert entries == sorted(entries)
        assert set(entries) == mod.PLURAL_WHITELIST

    def test_every_whitelist_entry_ends_with_s(self):
        """The rule only fires on ``-s``; an entry without it can never fire."""
        for entry in mod.PLURAL_WHITELIST:
            assert entry.endswith("s"), f"`{entry}` can never affect the -s rule"

    def test_whitelist_has_no_test_prefixed_entries(self):
        """Mirror tests reuse the subject's entry; a `test_*` entry is dead."""
        assert not [e for e in mod.PLURAL_WHITELIST if e.startswith("test_")]

    @pytest.mark.parametrize("entry", sorted(mod.PLURAL_WHITELIST))
    def test_each_whitelist_entry_is_load_bearing(self, entry, monkeypatch):
        """Removing an entry must make its name RED — otherwise it is dead."""
        name = f"{entry}.py"
        assert mod.check_plural_names(name) == []
        monkeypatch.setitem(
            mod.check_plural_names.__globals__,
            "PLURAL_WHITELIST",
            mod.PLURAL_WHITELIST - {entry},
        )
        assert mod.check_plural_names(name) != []

    def test_non_ts_extension_is_allowed(self):
        assert mod.check_plural_names("files.md") == []

    def test_extension_stripping_is_case_sensitive_only_for_ts(self):
        assert mod.check_plural_names("FILES.ts") != []
        assert mod.check_plural_names("files.TS") != []


class TestCheckFile:
    """Filesystem-facing wrapper: read once, run all three rules."""

    def test_missing_file_is_ignored(self):
        missing = Path("definitely-not-here-abc123.ts")
        assert mod.check_file(str(missing)) == []

    def test_invalid_utf8_is_ignored(self, tmp_path):
        f = tmp_path / "bad.ts"
        f.write_bytes(b"\xff\xfe\n")
        assert mod.check_file(str(f)) == []

    def test_clean_file_returns_no_violations(self, tmp_path):
        f = tmp_path / "clean.ts"
        f.write_text("const x = 1\nexport { x }\n", encoding="utf-8")
        assert mod.check_file(str(f)) == []

    def test_plural_file_reports_name_only(self, tmp_path):
        f = tmp_path / "files.ts"
        f.write_text("const x = 1\nexport { x }\n", encoding="utf-8")
        v = mod.check_file(str(f))
        assert len(v) == 1
        assert v[0][0] == 0
        assert "name `files` looks plural" in v[0][1]

    def test_export_violation_reports_line_number(self, tmp_path):
        f = tmp_path / "a.ts"
        f.write_text("export { x }\nexport { y }\n", encoding="utf-8")
        v = mod.check_file(str(f))
        assert len(v) == 1
        assert v[0][0] == 1
        assert "2 value export blocks" in v[0][1]

    def test_spelling_violation_reports_line_number(self, tmp_path):
        f = tmp_path / "a.ts"
        f.write_text("const colour = 1\nexport { x }\n", encoding="utf-8")
        v = mod.check_file(str(f))
        assert len(v) == 1
        assert v[0][0] == 1
        assert "British spelling `colour`" in v[0][1]

    def test_multiple_rules_are_combined(self, tmp_path):
        f = tmp_path / "cases.ts"
        f.write_text(
            "const colour = 1\nexport { colour }\nexport { colour }\n",
            encoding="utf-8",
        )
        v = mod.check_file(str(f))
        assert len(v) == 5
        assert v[0][0] == 2
        assert v[1][0] == 0
        assert v[2][0] == 1
        assert v[3][0] == 2
        assert v[4][0] == 3


class TestCheckCustomPropertyPrefix:
    """Rule 4: CSS custom properties must carry the --foliplus- prefix.

    The gate scans declarations, `var()` references and JS string literals
    so a bare token is caught on every surface. The deliberate-red proof:
    a single bare token makes ``check_file`` report and the CLI exit 1.
    """

    def test_declaration_bare_token_reported(self):
        v = mod.check_custom_property_prefix(["--ctrl-bg: #fff;\n"])
        assert len(v) == 1
        assert v[0][0] == 1
        assert "missing the `--foliplus-` prefix" in v[0][1]
        assert "`--foliplus-ctrl-bg`" in v[0][1]

    def test_var_reference_bare_token_reported(self):
        v = mod.check_custom_property_prefix(["color: var(--accent-primary);\n"])
        assert len(v) == 1
        assert v[0][0] == 1
        assert "`--accent-primary`" in v[0][1]

    def test_js_string_bare_token_reported(self):
        v = mod.check_custom_property_prefix(
            ['const size = cssVar(root, "--slider-rail-height", "6");\n']
        )
        assert len(v) == 1
        assert v[0][0] == 1
        assert "`--slider-rail-height`" in v[0][1]

    def test_prefixed_token_passes(self):
        lines = [
            "--foliplus-color-bg: #fff;\n",
            "color: var(--foliplus-accent-primary);\n",
        ]
        assert mod.check_custom_property_prefix(lines, "token.css") == []

    def test_prefixed_definition_outside_token_css_reported(self):
        lines = ["--foliplus-sweep-length: 1000;\n"]
        v = mod.check_custom_property_prefix(lines, "MeasureControl.css")
        assert len(v) == 1
        assert "must live in" in v[0][1]
        assert "MeasureControl.css" not in v[0][1]  # message references token.css

    def test_prefixed_reference_outside_token_css_passes(self):
        """var() reference is not a definition — it passes anywhere."""
        lines = ["animation: sweep var(--foliplus-sweep-length);\n"]
        assert mod.check_custom_property_prefix(lines, "MeasureControl.css") == []

    def test_multiple_bare_tokens_all_reported(self):
        v = mod.check_custom_property_prefix(
            ["--a: 1;\n", "--b: 2;\n", "ok: var(--foliplus-c);\n"]
        )
        assert len(v) == 2

    def test_comment_bare_token_reported_in_css(self):
        # CSS scans the whole line: a bare mention is a namespace break too.
        v = mod.check_custom_property_prefix(["/* use --ctrl-bg here */\n"])
        assert len(v) == 1

    def test_clean_css_file_returns_no_violations(self, tmp_path):
        f = tmp_path / "token.css"
        f.write_text(
            ":root { --foliplus-size-2: 2px; }\n.a { color: var(--foliplus-size-2); }\n",
            encoding="utf-8",
        )
        assert mod.check_file(str(f)) == []

    def test_bare_css_file_reports_violation(self, tmp_path):
        f = tmp_path / "bare.css"
        f.write_text(".a { color: var(--ctrl-bg); }\n", encoding="utf-8")
        v = mod.check_file(str(f))
        assert len(v) == 1
        assert v[0][0] == 1
        assert "`--ctrl-bg`" in v[0][1]

    def test_ts_comment_bare_token_is_exempt(self, tmp_path):
        # TS scans code/strings only, so prose mentioning --x stays exempt.
        f = tmp_path / "doc.ts"
        f.write_text("// the --ctrl-bg on hover\nexport { x }\n", encoding="utf-8")
        assert mod.check_file(str(f)) == []


class TestCheckSiblingDirCollision:
    """Rule 5: basename must not share a name with a sibling directory.

    The B-type stutter: ``ui/focus.ts`` next to ``ui/focus/`` makes
    ``./focus.js`` and ``./focus/index.js`` resolve to different modules.
    Two directions are checked, because pre-commit only sees changed files:

      * direction 1: the file's basename matches a sibling directory
        (``foo.ts`` + ``foo/``);
      * direction 2: the file's own directory basename matches a sibling
        source file one level up (``foo/index.ts`` + ``foo.ts``).

    Barrels (``foo/index.ts``) are naturally exempt from direction 1 —
    their basename is ``index``, which never matches the parent directory
    name ``foo`` — but direction 2 still guards them, which is the whole
    point (that is the ``focus.ts`` → ``focus/`` refactor).
    """

    def test_no_sibling_directory_is_clean(self, tmp_path):
        f = tmp_path / "focus.ts"
        f.write_text("const x = 1\n", encoding="utf-8")
        assert mod.check_sibling_dir_collision(str(f)) == []

    def test_sibling_directory_collision_is_reported(self, tmp_path):
        sibling = tmp_path / "focus"
        sibling.mkdir()
        f = tmp_path / "focus.ts"
        f.write_text("const x = 1\n", encoding="utf-8")
        v = mod.check_sibling_dir_collision(str(f))
        assert len(v) == 1
        assert v[0][0] == 0  # file-level, no line number
        assert "sibling dir" in v[0][1]
        assert "focus/" in v[0][1]
        assert "./focus.js" in v[0][1]
        assert "./focus/index.js" in v[0][1]
        assert "move the file into the dir" in v[0][1]

    def test_collision_in_nested_directory_is_reported(self, tmp_path):
        """Deep nesting is handled the same as the flat case."""
        nested = tmp_path / "js" / "ui" / "focus"
        nested.mkdir(parents=True)
        f = tmp_path / "js" / "ui" / "focus.ts"
        f.write_text("const x = 1\n", encoding="utf-8")
        v = mod.check_sibling_dir_collision(str(f))
        assert len(v) == 1

    def test_barrel_index_ts_is_not_reported(self, tmp_path):
        """``foo/index.ts`` — basename is ``index``, never matches ``foo``."""
        sibling = tmp_path / "focus"
        sibling.mkdir()
        f = sibling / "index.ts"
        f.write_text("export * from './focusController.js'\n", encoding="utf-8")
        assert mod.check_sibling_dir_collision(str(f)) == []

    def test_sibling_file_without_directory_is_clean(self, tmp_path):
        """A sibling file of the same basename is not a directory — no collision."""
        sibling = tmp_path / "focus.mjs"  # sibling file, not dir
        sibling.write_text("export {};\n", encoding="utf-8")
        f = tmp_path / "focus.ts"
        f.write_text("const x = 1\n", encoding="utf-8")
        assert mod.check_sibling_dir_collision(str(f)) == []

    def test_sibling_directory_with_different_name_is_clean(self, tmp_path):
        """Sibling directory with a different basename is not a collision."""
        other = tmp_path / "panels"
        other.mkdir()
        f = tmp_path / "focus.ts"
        f.write_text("const x = 1\n", encoding="utf-8")
        assert mod.check_sibling_dir_collision(str(f)) == []

    def test_extension_variants_of_same_base_are_clean(self, tmp_path):
        """``focus.ts`` and ``focus.mjs`` are not a collision — no sibling dir."""
        f_ts = tmp_path / "focus.ts"
        f_ts.write_text("const x = 1\n", encoding="utf-8")
        f_mjs = tmp_path / "focus.mjs"
        f_mjs.write_text("export {};\n", encoding="utf-8")
        assert mod.check_sibling_dir_collision(str(f_ts)) == []

    # --- Direction 2: ``foo/index.ts`` with a sibling ``foo.ts`` above. ---

    def test_direction_2_sibling_ts_file_is_reported(self, tmp_path):
        """``foo/index.ts`` + parent ``foo.ts`` — the reverse creation order."""
        parent_file = tmp_path / "focus.ts"
        parent_file.write_text("const x = 1\n", encoding="utf-8")
        subdir = tmp_path / "focus"
        subdir.mkdir()
        f = subdir / "index.ts"
        f.write_text("export * from './focusController.js'\n", encoding="utf-8")
        v = mod.check_sibling_dir_collision(str(f))
        assert len(v) == 1
        assert v[0][0] == 0
        assert "dir `focus/`" in v[0][1]
        assert "./focus.js" in v[0][1]
        assert "./focus/index.js" in v[0][1]
        assert "move the file into the dir" in v[0][1]

    def test_direction_2_sibling_js_file_is_reported(self, tmp_path):
        """Direction 2 also catches a ``.js`` sibling in the parent."""
        parent_file = tmp_path / "focus.js"
        parent_file.write_text("export {};\n", encoding="utf-8")
        subdir = tmp_path / "focus"
        subdir.mkdir()
        f = subdir / "index.ts"
        f.write_text("export * from './focusController.js'\n", encoding="utf-8")
        v = mod.check_sibling_dir_collision(str(f))
        assert len(v) == 1
        assert "dir `focus/`" in v[0][1]

    def test_direction_2_without_sibling_is_clean(self, tmp_path):
        """No sibling source file in the parent — no violation."""
        subdir = tmp_path / "focus"
        subdir.mkdir()
        f = subdir / "index.ts"
        f.write_text("export * from './focusController.js'\n", encoding="utf-8")
        assert mod.check_sibling_dir_collision(str(f)) == []

    def test_direction_2_grandparent_is_not_checked(self, tmp_path):
        """Direction 2 only looks one level up — not the grandparent."""
        deep = tmp_path / "a" / "b" / "focus"
        deep.mkdir(parents=True)
        parent_file = tmp_path / "a" / "focus.ts"  # not b/focus.ts
        parent_file.write_text("const x = 1\n", encoding="utf-8")
        f = deep / "index.ts"
        f.write_text("export * from './focusController.js'\n", encoding="utf-8")
        assert mod.check_sibling_dir_collision(str(f)) == []

    def test_direction_2_bare_filename_no_directory_is_clean(self):
        """No directory part in the path — direction 2 is skipped entirely."""
        assert mod.check_sibling_dir_collision("bare.ts") == []

    def test_direction_2_single_level_directory_is_clean(self):
        """Directory with no parent (single-level path) — no ext loop."""
        assert mod.check_sibling_dir_collision("foo/index.ts") == []

    def test_direction_2_non_source_sibling_is_clean(self, tmp_path):
        """A sibling ``.py`` or ``.md`` file is not a JS module — clean."""
        parent_file = tmp_path / "focus.py"
        parent_file.write_text("x = 1\n", encoding="utf-8")
        subdir = tmp_path / "focus"
        subdir.mkdir()
        f = subdir / "index.ts"
        f.write_text("export * from './focusController.js'\n", encoding="utf-8")
        assert mod.check_sibling_dir_collision(str(f)) == []

    def test_check_file_integrates_direction_2(self, tmp_path):
        """``check_file`` reports direction 2 end-to-end."""
        parent_file = tmp_path / "focus.ts"
        parent_file.write_text("const x = 1\n", encoding="utf-8")
        subdir = tmp_path / "focus"
        subdir.mkdir()
        f = subdir / "index.ts"
        f.write_text("export * from './focusController.js'\n", encoding="utf-8")
        v = mod.check_file(str(f))
        assert len(v) == 1
        assert v[0][0] == 0
        assert "dir `focus/`" in v[0][1]

    def test_check_file_integrates_sibling_collision(self, tmp_path):
        """End-to-end: ``check_file`` reports the sibling-dir violation."""
        sibling = tmp_path / "focus"
        sibling.mkdir()
        f = tmp_path / "focus.ts"
        f.write_text("const x = 1\nexport { x }\n", encoding="utf-8")
        v = mod.check_file(str(f))
        assert len(v) == 1
        assert v[0][0] == 0
        assert "sibling dir" in v[0][1]

    def test_check_file_clean_when_no_sibling_dir(self, tmp_path):
        """``check_file`` is silent when the file has no sibling dir of the same name."""
        f = tmp_path / "focus.ts"
        f.write_text("const x = 1\nexport { x }\n", encoding="utf-8")
        assert mod.check_file(str(f)) == []

    def test_css_file_is_not_checked_for_sibling_dir(self, tmp_path):
        """Rule 5 is TS-only; CSS branches skip the check."""
        sibling = tmp_path / "panels"
        sibling.mkdir()
        f = tmp_path / "panels.css"
        f.write_text(".a { color: var(--foliplus-c); }\n", encoding="utf-8")
        assert mod.check_file(str(f)) == []


class TestMain:
    """CLI behaviour."""

    def test_no_args_returns_zero(self, capsys, monkeypatch):
        assert _run([], capsys=capsys, monkeypatch=monkeypatch) == 0
        captured = capsys.readouterr()
        assert captured.out == ""
        assert captured.err == ""

    def test_non_ts_files_are_ignored(self, tmp_path, capsys, monkeypatch):
        f = tmp_path / "clean.md"
        f.write_text("const colour = 1\n", encoding="utf-8")
        assert _run([str(f)], capsys=capsys, monkeypatch=monkeypatch) == 0
        captured = capsys.readouterr()
        assert captured.out == ""
        assert captured.err == ""

    def test_clean_ts_returns_zero(self, tmp_path, capsys, monkeypatch):
        f = tmp_path / "clean.ts"
        f.write_text("const x = 1\nexport { x }\n", encoding="utf-8")
        assert _run([str(f)], capsys=capsys, monkeypatch=monkeypatch) == 0
        captured = capsys.readouterr()
        assert captured.out == ""
        assert captured.err == ""

    def test_clean_mjs_returns_zero(self, tmp_path, capsys, monkeypatch):
        # Script modules get rule 2 only; a singular name passes.
        f = tmp_path / "build-path.mjs"
        f.write_text("export {};\n", encoding="utf-8")
        assert _run([str(f)], capsys=capsys, monkeypatch=monkeypatch) == 0
        captured = capsys.readouterr()
        assert captured.out == ""

    def test_plural_mjs_via_cli_reports_and_exits_one(
        self, tmp_path, capsys, monkeypatch
    ):
        # The CLI's script-module branch (rule 2 on script/**/*.mjs) must report
        # and fail the build — a plural module name otherwise ships unchecked.
        f = tmp_path / "css-layers.mjs"
        f.write_text("export {};\n", encoding="utf-8")
        assert _run([str(f)], capsys=capsys, monkeypatch=monkeypatch) == 1
        captured = capsys.readouterr()
        assert "name `css-layers` looks plural" in captured.out
        assert "code-style violation(s)" in captured.err

    def test_violation_reports_location_and_exit_one(
        self, tmp_path, capsys, monkeypatch
    ):
        f = tmp_path / "files.ts"
        f.write_text(
            "const colour = 1\nexport { colour }\nexport { colour }\n", encoding="utf-8"
        )
        assert _run([str(f)], capsys=capsys, monkeypatch=monkeypatch) == 1
        captured = capsys.readouterr()
        assert str(f) in captured.out
        assert ":1" in captured.out
        assert "British spelling `colour`" in captured.out
        assert "code-style violation(s)" in captured.err

    def test_summary_mentions_eslint_responsibilities(
        self, tmp_path, capsys, monkeypatch
    ):
        f = tmp_path / "bad.ts"
        f.write_text("export { a }\nexport { b }\n", encoding="utf-8")
        assert _run([str(f)], capsys=capsys, monkeypatch=monkeypatch) == 1
        captured = capsys.readouterr()
        assert "func-style" in captured.err
        assert "no-restricted-syntax" in captured.err

    def test_sibling_dir_collision_via_cli_reports_and_exits_one(
        self, tmp_path, capsys, monkeypatch
    ):
        """Rule 5 fires on the CLI: a real sibling directory must trip the gate."""
        sibling = tmp_path / "focus"
        sibling.mkdir()
        f = tmp_path / "focus.ts"
        f.write_text("const x = 1\nexport { x }\n", encoding="utf-8")
        assert _run([str(f)], capsys=capsys, monkeypatch=monkeypatch) == 1
        captured = capsys.readouterr()
        assert "sibling dir" in captured.out
        assert "code-style violation(s)" in captured.err
        assert "file/sibling-dir" in captured.err

    def test_direction_2_sibling_file_via_cli_reports_and_exits_one(
        self, tmp_path, capsys, monkeypatch
    ):
        """Direction 2 on the CLI: parent sibling file must also trip the gate."""
        parent_file = tmp_path / "focus.ts"
        parent_file.write_text("const x = 1\n", encoding="utf-8")
        subdir = tmp_path / "focus"
        subdir.mkdir()
        f = subdir / "index.ts"
        f.write_text("export * from './focusController.js'\n", encoding="utf-8")
        assert _run([str(f)], capsys=capsys, monkeypatch=monkeypatch) == 1
        captured = capsys.readouterr()
        assert "dir `focus/`" in captured.out
        assert "code-style violation(s)" in captured.err


class TestIdentifierSegments:
    """Rule 3 segmentation: split identifiers before the map lookup."""

    @pytest.mark.parametrize(
        ("name", "segments"),
        [
            ("normalise_face_keys", ["normalise", "face", "keys"]),
            ("normaliseFaceKeys", ["normalise", "Face", "Keys"]),
            ("TestNormaliseFill", ["Test", "Normalise", "Fill"]),
            ("preNormalise", ["pre", "Normalise"]),
            ("HTTPServer", ["HTTP", "Server"]),
            ("abnormal", ["abnormal"]),
            ("colour2", ["colour2"]),
        ],
    )
    def test_segmentation(self, name: str, segments: list[str]):
        assert mod.identifier_segments(name) == segments


class TestSpellingCompoundIdentifiers:
    """Rule 3 compound identifiers (TS path): segments must fire."""

    @pytest.mark.parametrize(
        ("line", "fix"),
        [
            ("const normalise_layer_filter = 1\n", "normalize"),
            ("const normaliseFaceKeys = 1\n", "normalize"),
            ("class TestNormaliseFill {}\n", "normalize"),
            ("const normalised_opacity = 1\n", "normalized"),
            ("const preNormalise = 1\n", "normalize"),
            ("const centre = 1\n", "center"),
            ("const centres = 1\n", "centers"),
            ("const Centre = 1\n", "center"),
            ("const CENTRE = 1\n", "center"),
            ("const currentDotCentre = 1\n", "center"),
            ("const dotCentres = 1\n", "centers"),
        ],
    )
    def test_compound_identifier_is_reported(self, line: str, fix: str):
        v = mod.check_spelling([line])
        assert len(v) == 1
        assert v[0][0] == 1
        assert f"use `{fix}`" in v[0][1]

    def test_plain_words_and_american_names_pass(self):
        assert mod.check_spelling(["const abnormal = 1\n"]) == []
        assert mod.check_spelling(["const normalizeFaceKeys = 1\n"]) == []
        assert mod.check_spelling(["const colour2 = 1\n"]) == []
        assert mod.check_spelling(["const center = 1\n"]) == []
        assert mod.check_spelling(["const currentDotCenter = 1\n"]) == []
        assert mod.check_spelling(["const dotCenters = 1\n"]) == []


class TestCheckPythonSpelling:
    """Rule 3 (Python): NAME tokens only; strings/comments/docstrings exempt."""

    def test_british_name_token_is_reported(self, tmp_path):
        f = tmp_path / "probe.py"
        f.write_text("def normalise_x():\n    return normalise_x()\n", encoding="utf-8")
        v = mod.check_python_spelling(str(f))
        assert [ln for ln, _ in v] == [1, 2]
        assert all("British spelling `normalise`" in msg for _, msg in v)

    def test_compound_and_class_names_are_reported(self, tmp_path):
        f = tmp_path / "probe.py"
        f.write_text(
            "class TestNormaliseFill:\n    normalised_opacity = 1\n",
            encoding="utf-8",
        )
        v = mod.check_python_spelling(str(f))
        assert len(v) == 2
        joined = " ".join(msg for _, msg in v)
        assert "Normalise" in joined
        assert "use `normalized`" in joined

    def test_string_docstring_and_comment_are_exempt(self, tmp_path):
        f = tmp_path / "probe.py"
        f.write_text(
            '"""normalise docstring"""\n'
            "# normalise comment\n"
            's = "normalise"\n'
            "t = 'colour'\n"
            "x = 1\n",
            encoding="utf-8",
        )
        assert mod.check_python_spelling(str(f)) == []

    def test_missing_and_unparseable_files_degrade_silently(self, tmp_path):
        assert mod.check_python_spelling(str(tmp_path / "missing.py")) == []
        f = tmp_path / "broken.py"
        f.write_text("def broken(:\n", encoding="utf-8")
        assert mod.check_python_spelling(str(f)) == []

    def test_python_file_via_cli_reports_british_name(
        self, tmp_path, capsys, monkeypatch
    ):
        f = tmp_path / "probe.py"
        f.write_text("def normalise_x():\n    return 1\n", encoding="utf-8")
        assert _run([str(f)], capsys=capsys, monkeypatch=monkeypatch) == 1
        captured = capsys.readouterr()
        assert ":1:" in captured.out
        assert "British spelling `normalise`" in captured.out
        assert "use `normalize`" in captured.out

    def test_python_string_constant_via_cli_passes(self, tmp_path, capsys, monkeypatch):
        f = tmp_path / "probe.py"
        f.write_text('mapping = {"normalise": "normalize"}\n', encoding="utf-8")
        assert _run([str(f)], capsys=capsys, monkeypatch=monkeypatch) == 0
        captured = capsys.readouterr()
        assert captured.out == ""
