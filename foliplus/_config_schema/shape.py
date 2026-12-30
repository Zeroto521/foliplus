"""Reflect a type hint into a shape leaf of the shape grammar.

The shape grammar lives in :mod:`.tag`; this module is the second half of the
annotation reflection — a ``TypedDict`` field annotation maps to one shape
leaf (a primitive tag, a ``{"*": V}`` record, a ``[X]`` array, a nested
``TypedDict`` shape, or the nullable / literal / enum / optional variant of
those). :mod:`.derive` owns the caller half: how a full annotation becomes a
``FieldSpec``.
"""

from __future__ import annotations

from collections.abc import Mapping
from enum import Enum
from types import UnionType
from typing import (
    Annotated,
    Any,
    Literal,
    NotRequired,
    Required,
    Union,
    get_args,
    get_origin,
    get_type_hints,
    is_typeddict,
)

from .spec import resolve_union_branch
from .tag import OPTIONAL, SHAPE_PRIMITIVES, WILDCARD, ShapeTag


def _is_typeddict(hint: Any) -> bool:
    """Whether ``hint`` is a ``TypedDict`` class (not a bare ``dict`` subtype).

    A ``TypedDict`` is a plain ``dict`` subclass, so ``get_origin`` cannot tell
    it from a runtime dict value type; ``typing.is_typeddict`` is the one
    predicate that does.
    """
    return isinstance(hint, type) and is_typeddict(hint)


def _nullable_leaf(leaf: Any) -> Any:
    """Turn a ``X | None`` value into a shape leaf.

    A tag leaf (a primitive or array tag, a named leaf like ``NormalizerSpec``)
    stays a nullable union (``("string","null")`` → ``string | null``); a union
    leaf has ``null`` appended (``("equal",)`` → ``("equal", "null")``); a
    nested shape (a record, a ``[shape]`` list) means ``None`` is the absent
    value, so the key is optional (``(leaf, OPTIONAL)``) — this is the only way
    the grammar can spell ``{...} | None``, which is not a primitive union.
    """
    if isinstance(leaf, tuple):
        return (*leaf, ShapeTag.NULL)
    # A tag leaf is a string (a ShapeTag member is a str subclass, and
    # NormalizerSpec is a plain name); the membership test is guarded so an
    # unhashable nested-shape leaf never reaches it.
    if isinstance(leaf, str) and leaf in SHAPE_PRIMITIVES:
        return (leaf, ShapeTag.NULL)
    return (leaf, OPTIONAL)


def _union_shape_leaf(hint: Any) -> Any:
    """The leaf for a union field: only ``X | None`` (one non-null branch) is
    representable; any other union fails loud rather than silently dropping a
    branch."""
    branches = [resolve_union_branch(a) for a in get_args(hint)]
    non_null = [a for a in branches if a is not type(None)]
    if len(non_null) == 1:
        return _nullable_leaf(_shape_leaf(non_null[0]))
    raise ValueError(
        f"cannot derive a shape leaf for a union {hint!r} — write the shape "
        "explicitly via FieldSpec(shape=...)"
    )


def _literal_shape_leaf(hint: Any) -> tuple[str, ...]:
    """The leaf for a ``Literal``: the values as one tuple (a one-element
    tuple stays the literal ``"x"``; a tuple of primitive names is a
    primitive union by the existing grammar, so ``Literal["string","number"]``
    reads as ``string | number`` — the documented ambiguity)."""
    return tuple(str(v) for v in get_args(hint))


def _enum_shape_leaf(hint: type[Enum]) -> tuple[str, ...]:
    """The leaf for an ``Enum``/``StrEnum``: the member values as one tuple,
    consistent with ``resolve_tag``'s Enum branch (values stringified)."""
    return tuple(str(m.value) for m in hint)


def _shape_leaf(hint: Any) -> Any:
    """Map one ``TypedDict`` field annotation to a shape leaf descriptor.

    A leaf is one node of the shape grammar in :mod:`foliplus._config_schema.tag`
    (a primitive name, a ``{"*": V}`` record, a ``[X]`` array, or a nested
    ``TypedDict`` shape). ``X | None`` derives a nullable primitive union
    (``str | None`` → ``("string","null")``) or, for a complex value, an
    optional key; ``Literal`` / ``Enum`` derive their value tuple; a multi-
    branch union that is not ``X | None`` fails loud instead of silently
    dropping a branch — the author writes ``FieldSpec(shape=...)`` for it.
    """
    if _is_typeddict(hint):
        return _typeddict_shape(hint)
    origin = get_origin(hint)
    if origin is Annotated:
        return _shape_leaf(get_args(hint)[0])
    if origin in (Union, UnionType):
        return _union_shape_leaf(hint)
    if origin is Literal:
        return _literal_shape_leaf(hint)
    if isinstance(hint, type) and issubclass(hint, Enum):
        return _enum_shape_leaf(hint)
    if origin is Mapping or origin is dict:
        args = get_args(hint)
        if origin is dict and len(args) != 2:
            # A bare `dict` (no type arguments) is the open value bag.
            return ShapeTag.OBJECT_UNKNOWN
        value = args[1]
        if value is Any or value is object:
            # An open-ended value bag (dict[str, Any], dict[Any, Any],
            # Mapping[str, Any]): the value type has no shape to reflect, so
            # the leaf is the open-object tag directly — not
            # `{"*": OBJECT_UNKNOWN}`, which would wrap the open bag a second
            # time into Record<string, Record<string, unknown>>.
            return ShapeTag.OBJECT_UNKNOWN
        return {WILDCARD: _shape_leaf(value)}
    if origin is list:
        item = get_args(hint)[0]
        # A list of one primitive is its array leaf (`string[]` / `number[]` /
        # `unknown[]`) — `["string"]` would read as the literal `"string"`, not
        # an array, so the leaf is the only spelling that round-trips.
        if item is str:
            return ShapeTag.ARRAY_STRING
        if item is int or item is float:
            return ShapeTag.ARRAY_NUMBER
        if item is Any or item is object:
            return ShapeTag.ARRAY_UNKNOWN
        return [_shape_leaf(item)]
    if hint is Any or hint is object or hint is dict:
        # An untyped value bag (a bare `dict` / `object` / `Any` field) is the
        # open-ended record: there is no shape to reflect, so the leaf is the
        # open-object tag. Mapping it before the fallback would otherwise fail
        # loud — a common open-ended TypedDict field must derive.
        return ShapeTag.OBJECT_UNKNOWN
    if hint is str:
        return ShapeTag.STRING
    if hint is int:
        return ShapeTag.NUMBER
    if hint is float:
        return ShapeTag.NUMBER
    if hint is bool:
        return ShapeTag.BOOL
    if hint is type(None):
        return ShapeTag.NULL
    raise ValueError(
        f"cannot derive a shape leaf for annotation {hint!r} — write the shape "
        "explicitly via FieldSpec(shape=...)"
    )


def _optional_mark(leaf: Any, optional: bool) -> Any:
    """Wrap a leaf with the optional marker when the field may be absent.

    A leaf already marked optional (``(inner, OPTIONAL)`` from a ``X | None``
    complex value) is left alone, so a ``NotRequired`` field whose value is a
    ``X | None`` complex type is not double-wrapped.
    """
    if not optional:
        return leaf
    if isinstance(leaf, tuple) and len(leaf) == 2 and leaf[1] == OPTIONAL:
        return leaf
    return (leaf, OPTIONAL)


def _typeddict_shape(td: type) -> dict[str, Any]:
    """Reflect a ``TypedDict`` into a shape descriptor.

    ``get_type_hints`` resolves ``from __future__ import annotations`` string
    hints and walks inheritance (a ``CustomProvider`` inherits
    ``ProviderOverrides`` fields), so the shape is a single source. Field
    optionality comes from ``NotRequired`` / ``Required`` per field (kept by
    ``include_extras=True`` even under stringized annotations) or, in their
    absence, from the class-level ``__total__``.
    """
    total = bool(getattr(td, "__total__", True))
    out: dict[str, Any] = {}
    for key, hint in get_type_hints(td, include_extras=True).items():
        optional = not total
        core = hint
        origin = get_origin(hint)
        if origin is Required:
            optional = False
            core = get_args(hint)[0]
        elif origin is NotRequired:
            optional = True
            core = get_args(hint)[0]
        leaf = _shape_leaf(core)
        out[key] = _optional_mark(leaf, optional)
    return out
