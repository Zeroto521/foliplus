"""Tests for the shape-leaf reflection (``foliplus._config_schema.shape``).

The module maps a type hint to one shape-leaf descriptor of the shape grammar
(``foliplus/_config_schema/derive.py`` calls it through ``spec_from_annotation``).
``test_derive.py`` exercises the same code through the public entry; this
module is the module's own mirror and covers the leaf variants and fail-loud
edges directly, so the extracted module keeps its own focused test rather
than only an indirect one.
"""

from __future__ import annotations

from enum import StrEnum
from typing import Annotated, Any, Literal, NotRequired, Required, TypedDict

import pytest

from foliplus._config_schema import OPTIONAL, WILDCARD, ShapeTag
from foliplus._config_schema.shape import (
    _enum_shape_leaf,
    _is_typeddict,
    _literal_shape_leaf,
    _nullable_leaf,
    _optional_mark,
    _shape_leaf,
    _typeddict_shape,
    _union_shape_leaf,
)


class _Mode(StrEnum):
    """Module-level so a stringized TypedDict annotation can resolve it."""

    COORD = "coord"
    ADDRESS = "address"


class _Row(TypedDict, total=False):
    x: int
    name: str


def test_shape_leaf_primitive_tags() -> None:
    assert _shape_leaf(str) is ShapeTag.STRING
    assert _shape_leaf(int) is ShapeTag.NUMBER
    assert _shape_leaf(float) is ShapeTag.NUMBER
    assert _shape_leaf(bool) is ShapeTag.BOOL
    assert _shape_leaf(type(None)) is ShapeTag.NULL


def test_shape_leaf_open_bag_is_the_open_object_tag() -> None:
    # A bare dict / object / Any value bag has no shape to reflect, so the leaf
    # is the open-object tag directly (not a `{"*": OBJECT_UNKNOWN}` record).
    assert _shape_leaf(dict) is ShapeTag.OBJECT_UNKNOWN
    assert _shape_leaf(object) is ShapeTag.OBJECT_UNKNOWN
    assert _shape_leaf(Any) is ShapeTag.OBJECT_UNKNOWN
    assert _shape_leaf(dict[str, Any]) is ShapeTag.OBJECT_UNKNOWN
    assert _shape_leaf(dict[str, object]) is ShapeTag.OBJECT_UNKNOWN


def test_shape_leaf_record_and_array() -> None:
    assert _shape_leaf(dict[str, str]) == {WILDCARD: ShapeTag.STRING}
    # A list of one primitive is its array leaf, not a `[number]` list — the
    # array leaf is the only spelling that round-trips.
    assert _shape_leaf(list[int]) is ShapeTag.ARRAY_NUMBER
    assert _shape_leaf(list[str]) is ShapeTag.ARRAY_STRING
    assert _shape_leaf(list[Any]) is ShapeTag.ARRAY_UNKNOWN
    # A list of one TypedDict is a `[shape]` list.
    assert _shape_leaf(list[_Row]) == [_typeddict_shape(_Row)]


def test_shape_leaf_typeddict_reflects_inline() -> None:
    assert _shape_leaf(_Row) == {
        "x": (ShapeTag.NUMBER, "?"),
        "name": (ShapeTag.STRING, "?"),
    }


def test_shape_leaf_literal_and_enum() -> None:
    assert _shape_leaf(Literal["a", "b"]) == ("a", "b")
    assert _shape_leaf(Literal["only"]) == ("only",)
    assert _shape_leaf(_Mode) == ("coord", "address")
    # A Literal of primitive names reads as a primitive union (documented
    # ambiguity of the grammar, not a bug).
    assert _shape_leaf(Literal["string", "number"]) == ("string", "number")


def test_shape_leaf_nullable_variants() -> None:
    # `X | None`: a primitive value stays a nullable primitive union.
    assert _shape_leaf(int | None) == (ShapeTag.NUMBER, ShapeTag.NULL)
    # A union leaf (Literal) has null appended.
    assert _shape_leaf(Literal["equal"] | None) == ("equal", ShapeTag.NULL)
    # A complex value means None is the absent value → an optional key.
    assert _shape_leaf(_Row | None) == (_typeddict_shape(_Row), OPTIONAL)


def test_shape_leaf_annotated_peels() -> None:
    assert _shape_leaf(Annotated[str, "meta"]) is ShapeTag.STRING


def test_shape_leaf_multi_branch_union_fails_loud() -> None:
    with pytest.raises(ValueError, match="cannot derive a shape leaf for a union"):
        _shape_leaf(int | str)


def test_shape_leaf_unknown_annotation_fails_loud() -> None:
    class _Bad:
        pass

    with pytest.raises(ValueError, match="cannot derive a shape leaf"):
        _shape_leaf(_Bad)


def test_typeddict_shape_total_and_notrequired() -> None:
    class Full(TypedDict, total=True):
        a: int
        b: NotRequired[str]

    assert _typeddict_shape(Full) == {"a": ShapeTag.NUMBER, "b": (ShapeTag.STRING, "?")}


def test_typeddict_shape_total_false() -> None:
    assert _typeddict_shape(_Row) == {
        "x": (ShapeTag.NUMBER, "?"),
        "name": (ShapeTag.STRING, "?"),
    }


def test_typeddict_shape_required_overrides_total_false() -> None:
    class Mixed(TypedDict, total=False):
        a: Required[int]
        b: str

    assert _typeddict_shape(Mixed) == {
        "a": ShapeTag.NUMBER,
        "b": (ShapeTag.STRING, "?"),
    }


def test_typeddict_shape_notrequired_complex_not_double_wrapped() -> None:
    class Complex(TypedDict, total=True):
        maybe: NotRequired[_Row | None]

    # `_Row | None` is a complex value → optional key; NotRequired must not
    # double-wrap the already-optional leaf.
    assert _typeddict_shape(Complex) == {
        "maybe": (_typeddict_shape(_Row), OPTIONAL),
    }


def test_nullable_leaf_variants() -> None:
    assert _nullable_leaf(ShapeTag.STRING) == (ShapeTag.STRING, ShapeTag.NULL)
    assert _nullable_leaf(("equal",)) == ("equal", ShapeTag.NULL)
    assert _nullable_leaf({WILDCARD: ShapeTag.STRING}) == (
        {WILDCARD: ShapeTag.STRING},
        OPTIONAL,
    )


def test_optional_mark() -> None:
    assert _optional_mark(ShapeTag.STRING, False) is ShapeTag.STRING
    assert _optional_mark(ShapeTag.STRING, True) == (ShapeTag.STRING, "?")
    # A leaf already marked optional is not double-wrapped.
    already = (ShapeTag.STRING, "?")
    assert _optional_mark(already, True) is already


def test_literal_shape_leaf() -> None:
    assert _literal_shape_leaf(Literal["a", "b"]) == ("a", "b")


def test_enum_shape_leaf() -> None:
    assert _enum_shape_leaf(_Mode) == ("coord", "address")


def test_is_typeddict() -> None:
    assert _is_typeddict(_Row) is True
    assert _is_typeddict(dict) is False
    assert _is_typeddict(str) is False


def test_union_shape_leaf_nullable() -> None:
    assert _union_shape_leaf(int | None) == (ShapeTag.NUMBER, ShapeTag.NULL)
