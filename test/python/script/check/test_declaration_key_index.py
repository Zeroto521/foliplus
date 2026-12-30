"""Tests for ``script/check/declaration_key_index.py`` -- the generated declaration-key index.

The declaration guide's key table used to be hand-written, so a new ``*_KEY```
in the Python vocabulary could ship without the guide noticing. The checker
regenerates the marked block from the two Python sources and fails on any
drift; these tests run the same pure helpers the CLI runs.
"""

from __future__ import annotations

import importlib.util
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parents[3]
SCRIPT = REPO_ROOT / "script" / "check" / "declaration_key_index.py"

_spec = importlib.util.spec_from_file_location("declaration_keys", SCRIPT)
mod = importlib.util.module_from_spec(_spec)  # type: ignore[arg-type]
_spec.loader.exec_module(mod)  # type: ignore[union-attr]


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def _sources() -> tuple[list[tuple[str, str]], list[str]]:
    pairs = mod.key_pairs(_read(mod.KEY_MODULE))
    accepted = mod.accepted_key_names(_read(mod.LAYER_MODULE))
    return pairs, accepted


def test_key_pairs_keep_declaration_order() -> None:
    pairs, _ = _sources()
    assert len(pairs) == 11
    assert [key for _, key in pairs] == [
        "label",
        "fill",
        "filter",
        "border",
        "zoom_range",
        "folder",
        "marker_color",
        "icon_size",
        "opacity",
        "icon",
        "marker",
    ]
    assert len({key for _, key in pairs}) == len(pairs)


def test_key_pairs_without_declaration_key_returns_empty() -> None:
    # A source with no DeclarationKey class is a different module; the scanner
    # must answer [] rather than misread every *_KEY assignment (which would
    # promote the sub-key domains like LabelKey to top-level declaration keys).
    # The non-DeclarationKey class branch is the one the real key.py never
    # reaches (DeclarationKey is the first class it scans).
    assert mod.key_pairs("class SomeOtherKey: ...\n") == []
    assert mod.key_pairs("x = 1\n") == []


def test_foliplus_keys_are_the_key_constants() -> None:
    pairs, accepted = _sources()
    assert len(accepted) == 11
    assert set(accepted) == {name for name, _ in pairs}


def test_the_guide_index_is_current() -> None:
    pairs, accepted = _sources()
    problems = mod.index_problems(_read(mod.GUIDE), pairs, accepted, mod.DETAIL_ANCHOR)
    assert problems == []


def test_a_missing_key_is_reported() -> None:
    pairs, accepted = _sources()
    guide = _read(mod.GUIDE).replace("| `opacity` |", "| `opacity-removed` |")
    problems = mod.index_problems(guide, pairs, accepted, mod.DETAIL_ANCHOR)
    assert any("opacity" in problem for problem in problems)


def test_a_ghost_key_is_reported() -> None:
    pairs, accepted = _sources()
    guide = _read(mod.GUIDE).replace(
        "<!-- declaration-keys-end -->",
        "| `ghost` | `GHOST_KEY` | {ref}`ghost` |\n<!-- declaration-keys-end -->",
    )
    problems = mod.index_problems(guide, pairs, accepted, mod.DETAIL_ANCHOR)
    assert any("ghost" in problem for problem in problems)


def test_missing_markers_are_reported() -> None:
    pairs, accepted = _sources()
    guide = _read(mod.GUIDE).replace("<!-- declaration-keys-start -->", "")
    problems = mod.index_problems(guide, pairs, accepted, mod.DETAIL_ANCHOR)
    assert any("marker" in problem.lower() for problem in problems)


def test_a_missing_detail_anchor_is_reported() -> None:
    pairs, accepted = _sources()
    guide = _read(mod.GUIDE).replace("(icon_face)=", "(icon-face-moved)=")
    problems = mod.index_problems(guide, pairs, accepted, mod.DETAIL_ANCHOR)
    assert any("icon_face" in problem for problem in problems)


def test_a_stale_anchor_entry_is_reported() -> None:
    pairs, accepted = _sources()
    anchors = {**mod.DETAIL_ANCHOR, "retired_key": "retired_anchor"}
    problems = mod.index_problems(_read(mod.GUIDE), pairs, accepted, anchors)
    assert any("retired_key" in problem for problem in problems)


def test_disagreeing_sources_are_reported() -> None:
    pairs, accepted = _sources()
    problems = mod.index_problems(
        _read(mod.GUIDE), pairs, accepted[:-1], mod.DETAIL_ANCHOR
    )
    assert any("FOLIPLUS_KEYS" in problem for problem in problems)


def test_write_touches_only_the_block_and_is_idempotent(tmp_path: Path) -> None:
    pairs, _ = _sources()
    block = mod.render_index(pairs, mod.DETAIL_ANCHOR)
    guide = tmp_path / "declaration.md"
    original = _read(mod.GUIDE)
    guide.write_text(original, encoding="utf-8")

    mod.write_index(guide, block)
    written = _read(guide)

    start = original.index(mod.START) + len(mod.START)
    end = original.index(mod.END)
    assert written[:start] == original[:start]
    assert written.endswith(original[end:])
    assert block in written

    mod.write_index(guide, block)
    assert _read(guide) == written


def test_key_pairs_reads_only_the_declaration_key_enum() -> None:
    source = "\n".join(
        [
            'PLAIN = "x"',
            'A_KEY, B_KEY = "a", "b"',
            "C_KEY = ('c', 'd')",
            "class DeclarationKey(StrEnum):",
            '    D_KEY = "d"',
        ]
    )
    assert mod.key_pairs(source) == [("D_KEY", "d")]


def test_accepted_key_names_reads_only_the_frozenset_literal() -> None:
    assert mod.accepted_key_names("OTHER = frozenset({'A_KEY'})") == []
    assert mod.accepted_key_names("FOLIPLUS_KEYS = make_keys()") == []
    assert mod.accepted_key_names(
        "FOLIPLUS_KEYS = frozenset({DeclarationKey.A, DeclarationKey.B})"
    ) == ["A", "B"]


def test_replace_block_rejects_missing_and_misordered_markers() -> None:
    with pytest.raises(ValueError):
        mod.replace_block("no markers", "block")
    with pytest.raises(ValueError):
        mod.replace_block(f"{mod.END}\n{mod.START}", "block")


def test_no_declared_keys_is_reported() -> None:
    problems = mod.source_problems(mod.START + mod.END, [], [], mod.DETAIL_ANCHOR)
    assert any("*_KEY" in problem for problem in problems)


def test_a_duplicate_declared_key_is_reported() -> None:
    pairs = [("A_KEY", "a"), ("B_KEY", "a")]
    problems = mod.source_problems(
        mod.START + mod.END, pairs, ["A_KEY", "B_KEY"], mod.DETAIL_ANCHOR
    )
    assert any("twice" in problem for problem in problems)


def test_a_whitespace_only_drift_is_stale() -> None:
    pairs, _ = _sources()
    block = mod.render_index(pairs, mod.DETAIL_ANCHOR).replace(
        "| --- | --- | --- |", "|---|---|---|"
    )
    guide = mod.START + "\n" + block + "\n" + mod.END
    problems = mod.block_problems(guide, pairs, mod.DETAIL_ANCHOR)
    assert any("stale" in problem for problem in problems)


def test_write_refuses_a_change_outside_the_block(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    guide = tmp_path / "declaration.md"
    guide.write_text(mod.START + "\n" + mod.END, encoding="utf-8")
    monkeypatch.setattr(
        mod, "replace_block", lambda text, block, newline="\n": text + "x"
    )
    with pytest.raises(RuntimeError):
        mod.write_index(guide, "block")


def test_write_refuses_a_non_idempotent_block(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    guide = tmp_path / "declaration.md"
    guide.write_text(mod.START + "\n" + mod.END, encoding="utf-8")
    calls = {"n": 0}

    def fake(text: str, block: str, newline: str = "\n") -> str:
        calls["n"] += 1
        return f"{mod.START}\nchanged-{calls['n']}\n{mod.END}"

    monkeypatch.setattr(mod, "replace_block", fake)
    with pytest.raises(RuntimeError):
        mod.write_index(guide, "block")


def _copy_inputs(tmp_path: Path) -> list[str]:
    guide = tmp_path / "declaration.md"
    keys = tmp_path / "key.py"
    layer = tmp_path / "_layer.py"
    guide.write_text(_read(mod.GUIDE), encoding="utf-8")
    keys.write_text(_read(mod.KEY_MODULE), encoding="utf-8")
    layer.write_text(_read(mod.LAYER_MODULE), encoding="utf-8")
    return [
        "--guide",
        str(guide),
        "--key-module",
        str(keys),
        "--layer-module",
        str(layer),
    ]


def _drift(guide: Path) -> None:
    guide.write_text(
        guide.read_text(encoding="utf-8").replace(
            "| `opacity` |", "| `opacity-gone` |"
        ),
        encoding="utf-8",
    )


def test_main_checks_the_current_guide(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert mod.main(["--check", *_copy_inputs(tmp_path)]) == 0
    assert "current" in capsys.readouterr().out


def test_main_reports_drift(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    args = _copy_inputs(tmp_path)
    _drift(Path(args[1]))
    assert mod.main(["--check", *args]) == 1
    assert "opacity" in capsys.readouterr().err


def test_main_writes_a_stale_block(tmp_path: Path) -> None:
    args = _copy_inputs(tmp_path)
    guide = Path(args[1])
    _drift(guide)
    assert mod.main(["--write", *args]) == 0
    assert "| `opacity` |" in guide.read_text(encoding="utf-8")


def test_main_refuses_to_write_when_a_source_is_broken(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    args = _copy_inputs(tmp_path)
    Path(args[1]).write_text("no markers here", encoding="utf-8")
    assert mod.main(["--write", *args]) == 1
    assert "marker" in capsys.readouterr().err


def test_main_rejects_both_modes() -> None:
    with pytest.raises(SystemExit):
        mod.main(["--check", "--write"])


def test_the_index_is_not_vacuous() -> None:
    pairs, _ = _sources()
    assert len(pairs) > 0
    block = mod.render_index(pairs, mod.DETAIL_ANCHOR)
    rows = [line for line in block.splitlines() if line.startswith("| `")]
    assert len(rows) == len(pairs)


def _marker_window(raw: bytes) -> tuple[int, int]:
    """The marked block's byte window; refuses a stray second marker."""
    start, end = mod.START.encode(), mod.END.encode()
    if raw.count(start) != 1 or raw.count(end) != 1:
        raise ValueError("expected exactly one declaration-keys marker pair")
    return raw.index(start) + len(start), raw.index(end)


def test_marker_window_refuses_a_second_marker() -> None:
    raw = (mod.START + "\n" + mod.END + "\nprose " + mod.START + "\n").encode()
    with pytest.raises(ValueError):
        _marker_window(raw)


def test_write_refuses_a_mixed_newline_file(tmp_path: Path) -> None:
    pairs, _ = _sources()
    block = mod.render_index(pairs, mod.DETAIL_ANCHOR)
    raw = mod.GUIDE.read_bytes().replace(b"\r\n", b"\n")
    # One CRLF line among LF lines: there is no single convention to honour.
    raw = raw.replace(b"\n", b"\r\n", 1)
    guide = tmp_path / "declaration.md"
    guide.write_bytes(raw)

    with pytest.raises(RuntimeError, match="mixes CRLF and LF"):
        mod.write_index(guide, block)
    # A refused write must not touch the file.
    assert guide.read_bytes() == raw


@pytest.mark.parametrize("convention", ["\n", "\r\n"])
def test_write_preserves_raw_bytes_outside_the_block(
    tmp_path: Path, convention: str
) -> None:
    pairs, accepted = _sources()
    block = mod.render_index(pairs, mod.DETAIL_ANCHOR)
    raw = mod.GUIDE.read_bytes().replace(b"\r\n", b"\n")
    if convention == "\r\n":
        raw = raw.replace(b"\n", b"\r\n")
    guide = tmp_path / "declaration.md"
    guide.write_bytes(raw)

    mod.write_index(guide, block)

    after = guide.read_bytes()
    start, end = _marker_window(raw)
    # The block itself may change length; everything outside it must not.
    assert after.startswith(raw[:start])
    assert after.endswith(raw[end:])
    # The block keeps the file's convention; os.linesep is irrelevant.
    assert (b"\r\n" in after) == (convention == "\r\n")
    # --check still reads the written file as current.
    assert mod.index_problems(_read(guide), pairs, accepted, mod.DETAIL_ANCHOR) == []


def test_the_js_call_sites_match_the_python_vocabulary() -> None:
    pairs, _ = _sources()
    js_keys = mod.js_declared_keys(mod.DECLARED_DIR)
    # The exact multiset, not just a count: one missed call compensated by one
    # duplicate keeps the length but changes this list. A silent zero-match is
    # still caught by the vacuous-scan rule in js_problems.
    assert sorted(js_keys) == [
        "border",
        "fill",
        "icon",
        "icon_size",
        "marker",
        "marker_color",
        "opacity",
    ]
    assert set(js_keys) <= {key for _, key in pairs}
    assert sorted(mod.JS_READS_ELSEWHERE) == ["filter", "folder", "label", "zoom_range"]
    assert mod.js_problems(pairs, js_keys) == []


def test_the_read_scanner_counts_nesting_and_ignores_text() -> None:
    call = "readDeclaredKey<Record<() => void>>(getLayer(), id, DECLARED_KEY.FILL);"
    assert mod.js_read_arguments(call) == ["DECLARED_KEY.FILL"]
    # A commented-out or string-embedded call is not a call.
    assert mod.js_read_arguments("// readDeclaredKey(a, b, DECLARED_KEY.FILL);") == []
    assert (
        mod.js_read_arguments('const s = "readDeclaredKey(a, b, DECLARED_KEY.FILL);";')
        == []
    )
    # A real call after a comment still counts.
    assert mod.js_read_arguments(
        "// readDeclaredKey(a, b, DECLARED_KEY.ICON);\nreadDeclaredKey(a, b, DECLARED_KEY.OPACITY);"
    ) == ["DECLARED_KEY.OPACITY"]


def test_a_stale_elsewhere_entry_is_reported_in_both_directions() -> None:
    pairs = [("A_KEY", "a")]
    # An entry Python no longer declares.
    assert any(
        "Python declares no such key" in p
        for p in mod.js_problems(pairs, ["a"], {"gone": "reason"})
    )
    # An entry the shared skeleton now reads.
    assert any(
        "the shared skeleton now reads it" in p
        for p in mod.js_problems(pairs, ["a"], {"a": "reason"})
    )


def test_a_js_only_key_is_reported() -> None:
    pairs, _ = _sources()
    js_keys = mod.js_declared_keys(mod.DECLARED_DIR) + ["ghost"]
    problems = mod.js_problems(pairs, js_keys)
    assert any(
        "JS reads keys Python does not declare" in p and "ghost" in p for p in problems
    )


def test_a_python_only_key_is_reported() -> None:
    pairs, _ = _sources()
    js_keys = [
        key for key in mod.js_declared_keys(mod.DECLARED_DIR) if key != "opacity"
    ]
    problems = mod.js_problems(pairs, js_keys)
    assert any(
        "Python declares keys no JS reader reads" in p and "opacity" in p
        for p in problems
    )


def test_an_empty_scan_on_both_sides_is_reported() -> None:
    problems = mod.js_problems([], [])
    assert any(
        "both the Python vocabulary and the JS call sites are empty" in p
        for p in problems
    )


def test_a_vacuous_js_scan_is_reported() -> None:
    # A regex that matches nothing must never read as "the two sides agree".
    pairs, _ = _sources()
    problems = mod.js_problems(pairs, [])
    assert any("vacuous scan" in p for p in problems)


def test_index_problems_runs_the_js_check_only_when_given_keys() -> None:
    pairs, accepted = _sources()
    guide = _read(mod.GUIDE)
    assert mod.index_problems(guide, pairs, accepted, mod.DETAIL_ANCHOR) == []
    problems = mod.index_problems(guide, pairs, accepted, mod.DETAIL_ANCHOR, ["ghost"])
    assert any("ghost" in p for p in problems)


def test_the_docstring_names_the_module_under_test() -> None:
    # The test module's own docstring names the module under test; a rename
    # must update it, so the assertion reads __doc__ of this module.
    assert SCRIPT.stem in (__doc__ or "")


def test_an_unresolved_declared_key_member_is_an_error(tmp_path: Path) -> None:
    # A DECLARED_KEY member with no const.ts row is a source bug, not a skip:
    # the reader would look up a key the table cannot name.
    (tmp_path / "const.ts").write_text(
        'const DECLARED_KEY = {\n  KNOWN: "known_key",\n} as const;\n', encoding="utf-8"
    )
    (tmp_path / "reader.ts").write_text(
        "readDeclaredKey(layer, id, DECLARED_KEY.GHOST, parse);\n", encoding="utf-8"
    )
    with pytest.raises(
        ValueError, match="reader.ts: DECLARED_KEY.GHOST is not in const.ts"
    ):
        mod.js_declared_keys(tmp_path)


def test_a_non_literal_key_argument_is_skipped(tmp_path: Path) -> None:
    # Only a DECLARED_KEY member or a bare string is a key; a variable is not
    # statically knowable and must be skipped, not guessed.
    (tmp_path / "const.ts").write_text(
        'const DECLARED_KEY = {\n  KNOWN: "known_key",\n} as const;\n', encoding="utf-8"
    )
    (tmp_path / "reader.ts").write_text(
        "readDeclaredKey(layer, id, keyVariable, parse);\n"
        "readDeclaredKey(layer, id, DECLARED_KEY.KNOWN, parse);\n",
        encoding="utf-8",
    )
    assert mod.js_declared_keys(tmp_path) == ["known_key"]


def test_the_mask_handles_block_comments_and_escapes() -> None:
    # A block comment is masked like a line comment.
    assert (
        mod.js_read_arguments("/* readDeclaredKey(a, b, DECLARED_KEY.FILL); */") == []
    )
    # An escaped quote does not end the string early, so the call inside stays text.
    assert (
        mod.js_read_arguments(
            r'const s = "\" readDeclaredKey(a, b, DECLARED_KEY.ICON);"'
        )
        == []
    )
    # A real call after the string still counts.
    assert mod.js_read_arguments(
        'const s = "text"; readDeclaredKey(a, b, DECLARED_KEY.OPACITY);'
    ) == ["DECLARED_KEY.OPACITY"]


def test_an_unbalanced_call_is_skipped() -> None:
    src = "readDeclaredKey(a, b, DECLARED_KEY.FILL;"
    assert mod.call_arguments(mod.masked_source(src), src, src.index("(")) is None
    assert mod.js_read_arguments(src) == []


def test_the_scanner_skips_what_it_cannot_read() -> None:
    # Unterminated comment and string: the mask stops at the end, no crash.
    assert "readDeclaredKey" not in mod.masked_source("/* readDeclaredKey")
    assert "readDeclaredKey" not in mod.masked_source('"readDeclaredKey')
    # Brackets and braces in earlier arguments are balanced, not split.
    assert mod.js_read_arguments(
        "readDeclaredKey([a, b], {c: 1}, DECLARED_KEY.FILL);"
    ) == ["DECLARED_KEY.FILL"]
    # A name without a call, too few arguments, an unclosed generic, empty text.
    assert mod.js_read_arguments("readDeclaredKey;") == []
    assert mod.js_read_arguments("readDeclaredKey(a, b);") == []
    assert mod.js_read_arguments("readDeclaredKey<Foo(a, b, DECLARED_KEY.FILL);") == []
    assert mod.js_read_arguments("") == []


def test_the_scanner_rejects_incomplete_or_non_call_text() -> None:
    # Each asserts the returned value: an unbalanced generic must terminate,
    # a reference is not an invocation, and a two-argument call has no key.
    assert mod.js_read_arguments("readDeclaredKey<Record<") == []
    assert mod.js_read_arguments("const f = readDeclaredKey;") == []
    assert mod.js_read_arguments("readDeclaredKey(a, b)") == []


def test_the_mask_ends_on_an_escape_at_eof() -> None:
    # An escape as the last character: the string never closes and the mask
    # stops at the end instead of reading past it.
    assert mod.masked_source('"' + chr(92)) == '" '


def test_a_space_after_the_generic_is_skipped() -> None:
    assert mod.js_read_arguments(
        "readDeclaredKey<Record<() => void>> (a, b, DECLARED_KEY.FILL);"
    ) == ["DECLARED_KEY.FILL"]


def test_an_unclosed_group_inside_a_generic_terminates() -> None:
    assert mod.js_read_arguments("readDeclaredKey<Foo(bar") == []


def test_nested_parentheses_inside_a_generic_are_skipped_whole() -> None:
    assert mod.js_read_arguments(
        "readDeclaredKey<Foo<((a))>>(x, y, DECLARED_KEY.FILL);"
    ) == ["DECLARED_KEY.FILL"]


def test_the_mask_ends_on_an_escape_at_eof_inside_a_template() -> None:
    # An escape as the last character of an unterminated template: the mask
    # stops at the end instead of reading past it.
    assert mod.masked_source(chr(96) + chr(92)) == chr(96) + " "


def test_the_scan_ignores_a_longer_identifier() -> None:
    # The call name is not a substring of another identifier.
    assert mod.js_read_arguments("myReadDeclaredKey(a, b, DECLARED_KEY.FILL);") == []
    assert mod.js_read_arguments("readDeclaredKeyX(a, b, DECLARED_KEY.FILL);") == []


def test_a_call_inside_a_template_expression_counts() -> None:
    # Template text is blanked, but ${...} is code.
    assert (
        mod.js_read_arguments("const t = `readDeclaredKey(a, b, DECLARED_KEY.ICON)`;")
        == []
    )
    assert mod.js_read_arguments(
        "const t = `${readDeclaredKey(a, b, DECLARED_KEY.ICON)}`;"
    ) == ["DECLARED_KEY.ICON"]
    # A nested template and braces inside the expression keep the frame depth.
    assert mod.js_read_arguments(
        "const t = `a ${`b ${readDeclaredKey(c, d, DECLARED_KEY.SIZE)}`}`;"
    ) == ["DECLARED_KEY.SIZE"]
    assert mod.js_read_arguments("const t = `${ {a: 1}.a }`;") == []
    # An escaped backtick does not close the template.
    escaped = (
        "const t = `" + chr(92) + chr(96) + "readDeclaredKey(a, b, DECLARED_KEY.FILL)`;"
    )
    assert mod.js_read_arguments(escaped) == []


def test_a_bare_string_key_is_read(tmp_path: Path) -> None:
    (tmp_path / "const.ts").write_text(
        "const DECLARED_KEY = {} as const;\n", encoding="utf-8"
    )
    (tmp_path / "reader.ts").write_text(
        'readDeclaredKey(layer, id, "opacity", parse);\n', encoding="utf-8"
    )
    assert mod.js_declared_keys(tmp_path) == ["opacity"]


def test_a_bare_literal_key_argument_is_taken_as_is(tmp_path: Path) -> None:
    # A bare string is the key itself: tests and one-off readers pass it
    # without a DECLARED_KEY member.
    (tmp_path / "const.ts").write_text(
        "const DECLARED_KEY = {} as const;\n", encoding="utf-8"
    )
    (tmp_path / "reader.ts").write_text(
        'readDeclaredKey(layer, id, "bare_key", parse);\n', encoding="utf-8"
    )
    assert mod.js_declared_keys(tmp_path) == ["bare_key"]


def test_a_stale_elsewhere_read_is_reported_in_both_directions() -> None:
    # An elsewhere entry is stale when Python stopped declaring the key, and
    # when the shared skeleton starts reading it - one direction each.
    pairs, _ = _sources()
    js_keys = mod.js_declared_keys(mod.DECLARED_DIR)
    unknown = mod.js_problems(pairs, js_keys, {"ghost_key": "why"})
    assert any(
        "stale elsewhere-read entry 'ghost_key'" in p
        and "Python declares no such key" in p
        for p in unknown
    )
    now_read = mod.js_problems(pairs, js_keys, {js_keys[0]: "why"})
    assert any(
        "stale elsewhere-read entry" in p and "the shared skeleton now reads it" in p
        for p in now_read
    )


def test_the_cli_entry_point_runs_the_check() -> None:
    # Covers the if __name__ == "__main__": sys.exit(main()) line.
    result = subprocess.run(
        [sys.executable, str(SCRIPT), "--check"], capture_output=True, text=True
    )
    assert result.returncode == 0
    assert "declaration key index is current" in result.stdout
