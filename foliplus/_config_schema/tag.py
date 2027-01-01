"""The TS tag vocabulary and the shape/type checks built on it."""

from __future__ import annotations

from enum import StrEnum, nonmember
from typing import Any, get_args, get_origin

# Grammar markers (not type tags): the Record wildcard key and the optional
# marker in a shape descriptor's ``(leaf, "?")`` tuple. Kept as module
# constants, not ShapeTag members, because they are shape-grammar punctuation
# rather than types — mixing them into the tag vocabulary would let a bad
# descriptor name a marker as a tag.
WILDCARD = "*"
OPTIONAL = "?"


# Type names the generated `config-schema.ts` imports, exported in the dump's
# `tags.imports` field; verify_tags() checks that every tag is either a
# primitive/base-object/union, an entry here, or a generated named type (see
# :attr:`FieldSpec.name`).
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


#: Non-enum tag names: imported TS type names and the one inline union that
#: has no Python alias. They render as themselves (a TS name or the union),
#: so :data:`SUPPORTED_TAGS` accepts them, but they are not members of
#: :class:`ShapeTag` — they are import/alias names or a special union, not
#: vocabulary tags, and must not be confused with one. ``CustomProvider``
#: stays out: it is an imported *name* (a ``FieldSpec.name`` alias target),
#: never a ``ts`` tag — the union spelling ``string | CustomProvider`` is
#: what appears as a tag.
FOREIGN_TAGS: frozenset[str] = frozenset(
    {"ControlPosition", "string | CustomProvider", "NormalizerSpec"}
)


class ShapeTag(StrEnum):
    """The TS-tag vocabulary for CONFIG field specs and shape descriptors.

    A member is a ``str`` subclass, so it can be used directly as a dict key,
    JSON value, comparison target, and in generated output — the serialized
    schema is byte-identical to the old bare-string tags (a ``StrEnum``
    serializes as its string value). This is what the user's "should the shape
    tags be an enum?" ruling asks for: one named vocabulary instead of magic
    strings scattered across the reflector, the generators and the guards.

    Each member carries the TS type it renders to (:attr:`ts`) and whether it
    is a legal shape *leaf* (:attr:`is_shape_leaf`) — a shape descriptor may
    name it as a leaf node. The members are the single source of truth: the
    derived :data:`SUPPORTED_TAGS` / :data:`SHAPE_PRIMITIVES` and the JS
    generator (``script/build/emit-config-schema.mjs``), which reads the
    render tables from the dump's ``tags`` section, are derived from them, so
    a new tag can never drift out of the render tables. In particular
    ``OBJECT_UNKNOWN`` and ``ARRAY_NUMBER`` are legal shape leaves and render
    as ``Record<string, unknown>`` / ``number[]`` — they are members because
    a leaf must be a tag, and a tag must render.

    The members are the *type* tags: TS primitives, the base-object tags that
    render as inline TS constructs, and the array tags. Named type names that
    are not part of this vocabulary (``ControlPosition``, the special
    ``string | CustomProvider`` union, ``NormalizerSpec``) are in
    :data:`FOREIGN_TAGS` — they are import/alias names, not tags, and must
    not be confused with a tag. The grammar markers ``*`` (Record wildcard)
    and ``?`` (optional) are :data:`WILDCARD` / :data:`OPTIONAL`, not members:
    they are shape-grammar punctuation, not types.
    """

    _ts: str
    _is_shape_leaf: bool

    def __new__(cls, value: str, ts: str, leaf: bool) -> ShapeTag:
        """Carry the TS render and leaf-legality on the member itself.

        The enum machinery unpacks the member tuple and calls this with
        ``(value, ts, leaf)``; ``_value_`` is set to ``value`` so the member
        is the bare tag string (a ``StrEnum`` serializes as its value).
        """
        obj = str.__new__(cls, value)
        obj._value_ = value
        obj._ts = ts
        obj._is_shape_leaf = leaf
        return obj

    @property
    def ts(self) -> str:
        """The TS type this tag renders to."""
        return self._ts

    @property
    def is_shape_leaf(self) -> bool:
        """Whether this tag may appear as a shape-descriptor leaf."""
        return self._is_shape_leaf

    @classmethod
    def of(cls, tag: str) -> ShapeTag:
        """Look up a member by its tag value (``ShapeTag.of("string")``).

        ``ShapeTag("string")`` works at runtime — ``EnumMeta`` resolves a value
        to its member — but mypy reads the member tuple from the custom
        ``__new__`` signature and demands the extra arguments. This classmethod
        names the lookup for the type checker; the ignore is the one place the
        enum's real value-lookup constructor is spelled.
        """
        return cls(tag)  # type: ignore[call-arg]

    @classmethod
    def leaf_tags(cls) -> frozenset[ShapeTag]:
        """All members that are legal shape leaves."""
        return frozenset(m for m in cls if m.is_shape_leaf)

    @classmethod
    def from_python(cls, hint: Any) -> ShapeTag | None:
        """The tag a Python type annotation reflects to, or ``None``.

        This is the reflector's "annotation → tag" rule for the annotations it
        can decide alone (a primitive, a ``list[T]`` / ``dict[K, V]``). A
        ``Literal`` / ``Enum`` / ``Annotated`` / ``TypedDict`` / ``X | None``
        hint is not one of these and returns ``None``, so the caller falls
        through to the richer reflection paths. An unlisted array item or dict
        value type maps to the open-ended tag (``ARRAY_UNKNOWN`` /
        ``OBJECT``), matching the previous behaviour: the grammar has no
        ``list[bool]`` / ``dict[str, int]`` tag, so a control that annotates
        one keeps the open-ended shape rather than inventing a leaf.
        """
        if hint in cls._PYTHON_PRIMITIVE:
            return cls.of(cls._PYTHON_PRIMITIVE[hint])
        origin = get_origin(hint)
        if origin is list:
            tag = cls._PYTHON_ARRAY.get(get_args(hint))
            return cls.of(tag) if tag is not None else cls.ARRAY_UNKNOWN
        if origin is dict:
            tag = cls._PYTHON_DICT.get(get_args(hint))
            return cls.of(tag) if tag is not None else cls.OBJECT
        return None

    STRING = "string", "string", True
    NUMBER = "number", "number", True
    BOOL = "bool", "boolean", True
    NULL = "null", "null", True
    ANY = "any", "unknown", False
    OBJECT = "object", "Record<string, unknown>", False
    OBJECT_STRING = "object_string", "Record<string, string>", False
    OBJECT_NESTED = "object_nested", "Record<string, Record<string, string>>", False
    OBJECT_UNKNOWN = "object_unknown", "Record<string, unknown>", True
    ARRAY_STRING = "array_string", "string[]", True
    ARRAY_NUMBER = "array_number", "number[]", True
    ARRAY_UNKNOWN = "array_unknown", "unknown[]", False

    # The annotation → tag rules the reflector uses. These are owned by the
    # vocabulary (a Python type maps to exactly one tag), so the old
    # module-level PRIMITIVE_TAGS / ARRAY_TAGS / DICT_TAGS tables in spec.py
    # move here. Wrapped in ``enum.nonmember`` because a StrEnum with a custom
    # ``__new__`` would otherwise treat a class-level dict as a member and
    # fail the member tuple unpacking (the dict is not a ``(value, ts, leaf)``
    # triple); ``nonmember`` keeps it a plain attribute. The values are the tag
    # *strings*, not the members — the enum metaclass creates the members only
    # after the class body, so a member reference here would capture the raw
    # ``(value, ts, leaf)`` tuple; :meth:`from_python` resolves each string to
    # its member via :meth:`of`. The dicts are deliberately left unannotated:
    # an annotated class-body assignment reads as a member declaration to mypy
    # (the "Enum members must be left unannotated" error), while ``nonmember``
    # is not unwrapped against an annotation either.
    _PYTHON_PRIMITIVE = nonmember(
        {
            str: "string",
            bool: "bool",
            int: "number",
            float: "number",
        }
    )
    _PYTHON_ARRAY = nonmember(
        {
            (str,): "array_string",
            (int,): "array_number",
            (float,): "array_number",
            (Any,): "array_unknown",
        }
    )
    _PYTHON_DICT = nonmember(
        {
            (Any, Any): "object",
            (str, Any): "object",
            (str, str): "object_string",
            (str, dict): "object_nested",
        }
    )


# Every tag valid as a ``FieldSpec.ts``. Derives from the enum — each member
# renders via ``ShapeTag.ts`` — plus the non-enum names that render as
# themselves. This is what makes ``OBJECT_UNKNOWN`` / ``ARRAY_NUMBER`` legal
# ``FieldSpec.ts`` values: they are members and they render, so the old
# hand-written ``TS_PRIMITIVES`` / ``TS_OBJECTS`` tables could not miss them.
SUPPORTED_TAGS: frozenset[str] = frozenset(set(ShapeTag) | FOREIGN_TAGS)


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

# The shape-descriptor leaf vocabulary: every enum member that is a legal
# leaf, plus the one named external type that is a leaf but not a tag.
# Derives from the enum (``ShapeTag.leaf_tags()``), so the dump's
# `tags.shapePrimitives` and the validator can never disagree with the members.
SHAPE_PRIMITIVES: frozenset[str] = ShapeTag.leaf_tags() | {"NormalizerSpec"}

#: The ShapeTag member values as plain strings. ``tag in ShapeTag`` (a ``str``
#: tested against the Enum class) raises ``TypeError`` on Python 3.11, which
#: accepts only members — 3.12+ also accepts a member's value — so a
#: value-membership test uses this plain set instead.
SHAPE_TAG_VALUES: frozenset[str] = frozenset(m.value for m in ShapeTag)


def tag_vocabulary() -> dict[str, Any]:
    """The tag-render tables the JS generator consumes, exported in the dump's
    ``tags`` field.

    The dump's ``tags`` section is the single source for the generator
    (``script/build/emit-config-schema.mjs``), which holds no tag → TS render
    table and no import table of its own. Four entries, each derived from the
    vocabulary owned here:

    * ``shapePrimitives`` — the shape-leaf → TS render table: every
      :class:`ShapeTag` member that is a legal shape leaf, plus the one named
      external leaf ``NormalizerSpec``, which renders as itself (it is an
      imported type name, not a tag).
    * ``renders`` — every :class:`ShapeTag` member's value → its
      :attr:`~ShapeTag.ts` render, in enum definition order.
    * ``foreignTags`` — :data:`FOREIGN_TAGS`, sorted: the non-enum names that
      render as themselves (the imported names and the one inline union).
    * ``imports`` — :data:`IMPORTS`, name → module specifier.

    Each table is built in definition order (enum order, sorted frozenset, dict
    insertion order), never by iterating an unsorted set: the dump is
    serialized with ``sort_keys=False`` and must stay byte-stable across
    processes (see ``test_dump_is_byte_identical_across_hash_seeds``).
    """
    # Enum definition order, not set/frozenset iteration: SHAPE_PRIMITIVES is a
    # frozenset whose iteration order varies with PYTHONHASHSEED, and the dump
    # is serialized with sort_keys=False, so a frozenset-driven dict would make
    # the dump (and therefore schema_fingerprint) nondeterministic across
    # processes. The dump must stay byte-stable across processes:
    # test_dump_is_byte_identical_across_hash_seeds (test_export.py) runs fresh
    # interpreters with PYTHONHASHSEED=0 and 12345 and compares the whole hash.
    leaves: dict[str, str] = {}
    renders: dict[str, str] = {}
    for member in ShapeTag:
        renders[member.value] = member.ts
        if member.is_shape_leaf:
            leaves[member.value] = member.ts
    leaves["NormalizerSpec"] = "NormalizerSpec"
    return {
        "shapePrimitives": leaves,
        "renders": renders,
        "foreignTags": sorted(FOREIGN_TAGS),
        "imports": dict(IMPORTS),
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
            f"ShapeTag (inline construct), or declare as a FieldSpec.name "
            f"(generated alias)."
        )


# ── Shared (BaseControl) fields ──────────────────────────────────────────
# Emitted by every control via ``BaseControl._build_config`` /
# ``_config_block``. Not part of any control's ``_config_fields`` (they are
# the base's job), but part of the CONFIG contract every control sees.
