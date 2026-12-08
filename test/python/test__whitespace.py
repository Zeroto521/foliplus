"""Tests for the shared host-union whitespace table (foliplus._whitespace)."""

from __future__ import annotations

from pathlib import Path

import pytest

from foliplus._whitespace import (
    SHARED_WHITESPACE_CODEPOINTS,
    _parse_codepoints,
    fold_shared_whitespace,
    trim_shared_whitespace,
)

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "foliplus" / "_whitespace.json"


def test_the_runtime_table_is_the_committed_source() -> None:
    assert (
        _parse_codepoints(SOURCE.read_text(encoding="utf-8"))
        == SHARED_WHITESPACE_CODEPOINTS
    )


def test_the_set_is_the_host_union() -> None:
    python_isspace = {
        codepoint for codepoint in range(0x110000) if chr(codepoint).isspace()
    }
    # JavaScript's WhiteSpace/LineTerminator set is Python's isspace() minus
    # the five Python-only code points plus U+FEFF, so the union is isspace
    # plus the BOM.
    assert set(SHARED_WHITESPACE_CODEPOINTS) == python_isspace | {0xFEFF}


def test_the_set_is_sorted_and_unique() -> None:
    assert list(SHARED_WHITESPACE_CODEPOINTS) == sorted(
        set(SHARED_WHITESPACE_CODEPOINTS)
    )


@pytest.mark.parametrize("codepoint", SHARED_WHITESPACE_CODEPOINTS)
def test_every_codepoint_folds_and_trims(codepoint: int) -> None:
    char = chr(codepoint)
    assert fold_shared_whitespace(f"A{char}B") == "A B"
    assert fold_shared_whitespace(char + char) == " "
    assert trim_shared_whitespace(char + "A" + char) == "A"


def test_fold_collapses_a_mixed_run() -> None:
    assert fold_shared_whitespace("\ufeff\u001c\t A \u0085\u3000") == " A "


def test_trim_keeps_internal_runs() -> None:
    assert trim_shared_whitespace(" A  B ") == "A  B"


def test_a_character_outside_the_set_is_kept() -> None:
    assert fold_shared_whitespace("A\u200bB") == "A\u200bB"
    assert trim_shared_whitespace("\u200bA\u200b") == "\u200bA\u200b"


def test_the_parser_has_teeth() -> None:
    original = _parse_codepoints(SOURCE.read_text(encoding="utf-8"))
    mutated = SOURCE.read_text(encoding="utf-8").replace("\n  28,", "\n  27,")
    assert mutated != SOURCE.read_text(encoding="utf-8"), (
        "the teeth mutation did not apply"
    )
    assert _parse_codepoints(mutated) != original
    for broken in ("{}", "[]", "[32, 9]", "[9, 9]", "[true]", "[1114112]", '["9"]'):
        with pytest.raises((TypeError, ValueError)):
            _parse_codepoints(broken)
