"""The TS tag vocabulary and the shape/type checks built on it."""

from __future__ import annotations

from enum import StrEnum
from typing import Any

# Grammar markers (not type tags): the Record wildcard key and the optional
# marker in a shape descriptor's ``(leaf, "?")`` tuple. Kept as module
# constants, not ShapeTag members, because they are shape-grammar punctuation
# rather than types — mixing them into the tag vocabulary would let a bad
# descriptor name a marker as a tag.
WILDCARD = "*"
OPTIONAL = "?"


# Type names the generated `config-schema.ts` imports. Mirrored by
# `script/build/emit-config-schema.mjs`'s IMPORTS; verify_tags() checks that
# every tag is either a primitive/base-object/union, an entry here, or a
# generated named type (see :attr:`FieldSpec.name`).
# `NormalizerSpec` is the declarative geocode normalizer owned by
# `core/geocode/normalizer.ts` and re-exported through the `#core/geocode`
# tier barrel; it is a shape leaf too (see SHAPE_PRIMITIVES) so
# `CustomProvider.normalize` renders as that named type without inlining the
# recursive expression grammar the generator cannot spell.
IMPORTS: dict[str, str] = {
    "ControlPosition": "leaflet",
    "CustomProvider": "#core/geocode/index.js",
    "NormalizerSpec": "#core/geocode/index.js",
}


# Sentinel distinguishing "no default declared" from an explicit null/None
# default. `default: Any = None` cannot carry that distinction — a field whose
# real default is None (e.g. SearchControl.provider_config) would be treated
# as "no default" and dropped from the dump. Anything JSON-serializable is a
# legal default, including None.
UNSET = object()


class ShapeTag(StrEnum):
    """The TS-tag vocabulary for CONFIG field specs and shape descriptors.

    A member is a ``str`` subclass, so it can be used directly as a dict key,
    JSON value, comparison target, and in generated output — the serialized
    schema is byte-identical to the old bare-string tags (a ``StrEnum``
    serializes as its string value). This is what the user's "should the shape
    tags be an enum?" ruling asks for: one named vocabulary instead of magic
    strings scattered across the reflector, the generators and the guards.

    The members are the *type* tags: TS primitives, the base-object tags that
    render as inline TS constructs, and the array tags. Named type names that
    are not part of this vocabulary (``ControlPosition``, the special
    ``string | CustomProvider`` union, ``NormalizerSpec``) stay plain strings
    — they are import/alias names, not tags, and must not be confused with a
    tag. The grammar markers ``*`` (Record wildcard) and ``?`` (optional) are
    :data:`WILDCARD` / :data:`OPTIONAL`, not members: they are shape-grammar
    punctuation, not types.
    """

    STRING = "string"
    NUMBER = "number"
    BOOL = "bool"
    NULL = "null"
    ANY = "any"
    OBJECT = "object"
    OBJECT_STRING = "object_string"
    OBJECT_NESTED = "object_nested"
    OBJECT_UNKNOWN = "object_unknown"
    ARRAY_STRING = "array_string"
    ARRAY_NUMBER = "array_number"
    ARRAY_UNKNOWN = "array_unknown"


# TS type tags supported. Primitives are TS construction instructions; every
# other tag is a type name exported by `foliplus/js` (or an inline TS
# construct, listed here so the generator can render it). Add a new tag only
# when a real control needs it; the generator refuses unknown tags so a typo
# fails the build rather than emitting a bogus type.
TS_PRIMITIVES: dict[str, str] = {
    ShapeTag.BOOL: "boolean",
    ShapeTag.NUMBER: "number",
    ShapeTag.STRING: "string",
    ShapeTag.ANY: "unknown",
    ShapeTag.NULL: "null",
}
TS_OBJECTS: dict[str, str] = {
    ShapeTag.OBJECT: "Record<string, unknown>",
    ShapeTag.OBJECT_STRING: "Record<string, string>",
    ShapeTag.OBJECT_NESTED: "Record<string, Record<string, string>>",
    ShapeTag.ARRAY_STRING: "string[]",
    ShapeTag.ARRAY_UNKNOWN: "unknown[]",
    # `ControlPosition` is the Leaflet control position — a string literal
    # union imported from Leaflet in the generated TS.
    "ControlPosition": "ControlPosition",
    # `provider` is `str | dict` — the string is a built-in provider id, the
    # dict is a custom CustomProvider. Kept as a special tag so the emitted
    # TS reads `string | CustomProvider` (typed via the CustomProvider
    # interface imported from core/geocode) rather than the generic
    # `Record<string, unknown>`. Not a bare type name.
    "string | CustomProvider": "string | CustomProvider",
}
SUPPORTED_TAGS = set(TS_PRIMITIVES) | set(TS_OBJECTS)


# Shape descriptors: JSON-serializable trees describing a TS type. Grammar
# (validated by :func:`validate_shape`):
#
# * ``"string"`` / ``"number"`` / ``"bool"`` / ``"null"`` — TS primitive
#   (``"bool"`` renders as ``boolean``).
# * ``"array_string"`` / ``"array_number"`` — TS ``string[]`` / ``number[]``.
#   Leaf tags rather than lists, because an all-string list is a union by
#   content and ``["string"]`` would read as the literal ``"string"`` (the
#   one-element-tuple rule below). These are the general "array of one
#   primitive" leaves for any shape field, not a fill_author special case:
#   today ``LayerData[].fill_author.scale.stops`` is the only ``array_string``
#   use point and ``...scale.breaks`` the only ``array_number`` one, and a
#   future shape with such an array should reuse them instead of inventing a
#   second spelling.
# * ``None`` — TS ``null``.
# * ``tuple`` ``(X, "?")`` — marks the dict-value field optional.
# * ``tuple`` of ≥2 primitive names — a primitive union, rendered unquoted
#   (``("string", "number")`` → ``string | number``). Any other tuple is a
#   *literal* union, its members quoted (``("base", "overlay")`` →
#   ``"base" | "overlay"``). The exception is ``"null"``: a literal union
#   may mix one literal with ``null`` (``("equal", "null")`` →
#   ``"equal" | null``), because ``null`` is a primitive name and renders
#   unquoted in the same union. A one-element tuple is always a literal,
#   so ``("string",)`` stays ``"string"`` rather than becoming a bare
#   ``string``.
# * ``list`` — array of the item's type (``[X]`` is ``X[]``).
# * ``"object_unknown"`` — TS ``Record<string, unknown>``: the open-ended
#   value bag (``LayerData[].filter``'s normalized AST). A leaf is needed
#   because the grammar has no inline open-object tag.
# * ``dict`` — either an object with named identifier keys, or
#   ``Record<string, V>`` when the sole key is ``"*"``. Mixing ``"*"`` with
#   named keys is an error.
#
# The descriptor is dumped to JSON as-is: tuples become lists, so the JS
# generator disambiguates by content — an all-primitive-name list is a
# primitive union, any other all-string list a literal union, and a list
# holding a non-string an array.

SHAPE_PRIMITIVES = {
    ShapeTag.STRING,
    ShapeTag.NUMBER,
    ShapeTag.BOOL,
    ShapeTag.NULL,
    ShapeTag.ARRAY_STRING,
    ShapeTag.ARRAY_NUMBER,
    ShapeTag.OBJECT_UNKNOWN,
    # A named TS type imported from IMPORTS rather than an inline construct.
    "NormalizerSpec",
}


def validate_shape(x: Any, path: str = "", in_dict_value: bool = False) -> None:
    """Recursively validate a shape descriptor, failing loudly on bad inputs."""
    if x is None:
        return
    if isinstance(x, str):
        if x not in SHAPE_PRIMITIVES:
            raise ValueError(
                f"shape at {path}: unknown primitive {x!r} — "
                f"expected one of {sorted(SHAPE_PRIMITIVES)}"
            )
        return
    if isinstance(x, tuple):
        if len(x) == 2 and x[1] == OPTIONAL:
            if not in_dict_value:
                raise ValueError(
                    f"shape at {path}: optional marker (X, '?') is only "
                    "valid as a dict value"
                )
            validate_shape(x[0], f"{path}[0]")
            return
        # Otherwise: a union of strings. Primitive names render unquoted
        # ("string", "number" → string | number); everything else quoted. That
        # split is content-based and belongs to the JS renderer — the validator
        # cannot tell the two apart either, so it accepts any string tuple.
        for v in x:
            if not isinstance(v, str):
                raise ValueError(
                    f"shape at {path}: union elements must be strings, got {v!r}"
                )
        return
    if isinstance(x, list):
        if not x:
            raise ValueError(f"shape at {path}: empty array is not a valid shape")
        # A list is a homogeneous array; the one-element convention is what the
        # JS renderer reads. Extra elements were previously validated here and
        # then silently truncated by renderShape(x[0]) — fail loudly on both
        # sides instead. Unions are tuples (JSON lists of strings) and never
        # reach this branch with non-string elements.
        if len(x) != 1 and any(not isinstance(v, str) for v in x):
            raise ValueError(
                f"shape at {path}: array shape must have exactly one element "
                f"(write homogeneous arrays as [ITEM]); got {len(x)}"
            )
        for i, v in enumerate(x):
            validate_shape(v, f"{path}[{i}]")
        return
    if isinstance(x, dict):
        if WILDCARD in x:
            if len(x) != 1:
                raise ValueError(
                    f"shape at {path}: '{WILDCARD}' key cannot be mixed with named "
                    f"keys; got {list(x.keys())!r}"
                )
            validate_shape(x[WILDCARD], f"{path}.*")
            return
        for k, v in x.items():
            if not isinstance(k, str) or not k.isidentifier():
                raise ValueError(
                    f"shape at {path}: key {k!r} is not a valid JS identifier"
                )
            validate_shape(v, f"{path}.{k}", in_dict_value=True)
        return
    raise ValueError(f"shape at {path}: unknown shape type {type(x).__name__}")


def verify_tags(tags: set[str], named_types: set[str]) -> None:
    """Fail loud when a tag is not a supported primitive/base-object, a
    union, the special ``string | CustomProvider`` case, an imported name,
    or a generated named type.

    ``named_types`` are the :attr:`FieldSpec.name` values across the schema —
    types the generator emits as aliases. Any tag not in
    :data:`SUPPORTED_TAGS` (which covers primitives, base objects,
    ``ControlPosition``, and the ``string | CustomProvider`` special case)
    must be a named type; otherwise it is a typo or a rename that landed on
    one side only.
    """
    bad = sorted(
        t for t in tags if t not in SUPPORTED_TAGS | {"union"} and t not in named_types
    )
    if bad:
        raise ValueError(
            f"tags render to a type name that config-schema.ts does not "
            f"declare: {bad} — add to IMPORTS (external import), "
            f"TS_OBJECTS (inline construct), or declare as a FieldSpec.name "
            f"(generated alias)."
        )


# ── Shared (BaseControl) fields ──────────────────────────────────────────
# Emitted by every control via ``BaseControl._build_config`` /
# ``_config_block``. Not part of any control's ``_config_fields`` (they are
# the base's job), but part of the CONFIG contract every control sees.
