"""Tests for the declaration key constants (``foliplus._declaration.key``)."""

from __future__ import annotations

import re
from pathlib import Path

from foliplus import _declaration
from foliplus._declaration.key import DeclarationKey, FilterKey, ZoomRangeKey

_JS_FOLDER_NAME_MAX_RE = re.compile(r"const FOLDER_NAME_MAX = (\d+);")


def test_the_js_reader_uses_the_same_cap() -> None:
    """The JS reader caps a folder name with its own copy of the constant.

    Both stacks decide which names reach the panel, so the value is read from
    the committed ``folderName.ts`` instead of being asserted against a
    literal that would survive a change to either side.
    """
    source = (
        Path(__file__).resolve().parents[3]
        / "foliplus/js/core/layer/model/folderName.ts"
    ).read_text(encoding="utf-8")
    match = _JS_FOLDER_NAME_MAX_RE.search(source)
    assert match is not None, "FOLDER_NAME_MAX missing from folderName.ts"
    assert int(match[1]) == _declaration.FOLDER_NAME_MAX


def test_key_contains_accepts_value_strings_and_members() -> None:
    """``word in Domain`` is value-string membership on every Python version.

    ``EnumType.__contains__`` rejects a bare string on Python 3.11 (CI runs
    3.11); ``KeyMeta.__contains__`` restores it, so a value string and the
    matching member both test true and anything else (a foreign word, a
    non-string) tests false — without hand-building a set of members.
    """
    assert "min" in FilterKey
    assert "field" in FilterKey
    assert FilterKey.MIN in FilterKey
    assert FilterKey.FIELD in FilterKey
    assert "bogus" not in FilterKey
    assert "color" not in FilterKey
    assert 5 not in FilterKey
    assert None not in FilterKey


def test_is_range_key_accepts_the_two_bounds_only() -> None:
    """``is_range_key`` is the range-atom subset membership predicate.

    ``key in FilterKey`` now works for a value string on every supported
    version (see ``KeyMeta.__contains__``), but it tests the whole filter
    vocabulary; this predicate is the min/max subset. It must accept a plain
    word and a ``FilterKey`` member alike and reject every other key.
    """
    assert FilterKey.is_range_key("min")
    assert FilterKey.is_range_key("max")
    assert FilterKey.is_range_key(FilterKey.MIN)
    assert FilterKey.is_range_key(FilterKey.MAX)
    assert not FilterKey.is_range_key("field")
    assert not FilterKey.is_range_key("values")
    assert not FilterKey.is_range_key("bogus")


def test_range_keys_is_the_one_bound_pair_definition() -> None:
    """``range_keys`` is the single definition of the range bound pair.

    ``Key.range_keys`` derives the pair from the member names, so every
    vocabulary that declares ``MIN`` and ``MAX`` (``FilterKey``,
    ``ZoomRangeKey``) shares one definition, and one that declares neither
    yields an empty tuple. ``is_range_key`` and the range call sites all
    iterate the same predicate, so the pair and the loops can never disagree
    about which keys are the range bounds.
    """
    # Both vocabularies that declare MIN/MAX share the base definition.
    assert FilterKey.range_keys() == (FilterKey.MIN, FilterKey.MAX)
    assert ZoomRangeKey.range_keys() == (ZoomRangeKey.MIN, ZoomRangeKey.MAX)
    # The predicate agrees with the pair it is documented to test.
    assert all(FilterKey.is_range_key(key) for key in FilterKey.range_keys())
    assert all(
        not FilterKey.is_range_key(key)
        for key in FilterKey
        if key not in FilterKey.range_keys()
    )
    # A vocabulary with no declared bound pair is not accidentally a subset.
    assert DeclarationKey.range_keys() == ()
    assert not DeclarationKey.is_range_key("min")
    assert not DeclarationKey.is_range_key("max")
    assert not DeclarationKey.is_range_key("bogus")
