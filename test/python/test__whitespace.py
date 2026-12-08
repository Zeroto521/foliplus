"""Tests for the shared host-union whitespace set (foliplus._whitespace)."""

from __future__ import annotations

import pytest

from foliplus._whitespace import (
    SHARED_WHITESPACE_CODEPOINTS,
    fold_shared_whitespace,
    trim_shared_whitespace,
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
