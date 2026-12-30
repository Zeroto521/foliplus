"""Tests for the declaration key constants (``foliplus._declaration.key``)."""

from __future__ import annotations

import re
from pathlib import Path

from foliplus import _declaration
from foliplus._declaration.key import FilterKey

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


def test_is_range_key_accepts_the_two_bounds_only() -> None:
    """``is_range_key`` is the py3.11-safe range-key membership predicate.

    ``key in FilterKey`` would raise ``TypeError`` on a bare string under
    Python 3.11 (``EnumType.__contains__``), so the range-key membership is
    spelled against the bound members; it must accept a plain word and a
    ``FilterKey`` member alike and reject every other key.
    """
    assert FilterKey.is_range_key("min")
    assert FilterKey.is_range_key("max")
    assert FilterKey.is_range_key(FilterKey.MIN)
    assert FilterKey.is_range_key(FilterKey.MAX)
    assert not FilterKey.is_range_key("field")
    assert not FilterKey.is_range_key("values")
    assert not FilterKey.is_range_key("bogus")
