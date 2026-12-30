"""The declaration-key vocabulary shared by every module in this package.

Every cross-boundary key word is one ``Key`` member, grouped by the semantic
domain that owns it. ``Key`` is the one base class: a member is a ``str``
subclass, so it is usable directly as a dict key, a JSON value, a comparison
operand, a tuple element and a ``str()`` / ``join`` argument. ``words()``
returns the members as one plain tuple. ``repr()`` is the bare quoted word
(``'fill'``), so ``f"{member!r}"`` never leaks the ``<Domain.MEMBER: 'value'>``
enum repr. A consumer never spells a word by hand.

The class is the single source of the vocabulary; each domain enum owns its
derived shapes as class methods (``words()``, the value-mode keys, the
fill/border modes, the per-mode paint extras), so a consumer asks the enum for
a shape instead of projecting it with ``.value``.
"""

from __future__ import annotations

from enum import EnumMeta, StrEnum
from typing import cast

#: The longest folder name a declaration may carry, in Unicode code points.
#: A folder name is a short label read on a list row, not a data field: past
#: this the row's ellipsis hides everything and the value is far likelier a
#: pasted value than a name. Mirrors FOLDER_NAME_MAX in the JS reader
#: (LayerRegistry), so Python and JS cannot disagree about which names
#: reach the panel. Measured after normalizing, so whitespace padding cannot
#: disguise a long name and a padded name is judged by what the author sees.
FOLDER_NAME_MAX = 64

#: The field the measurement-type filter is bound to. Mirrors
#: CONST.FILTER.FIELD in foliplus/js/control/MeasureControl/const.ts: the list
#: form emits it so CONF carries a complete AST atom. It is a field NAME, not a
#: declaration key, so it is a plain string rather than a vocabulary member.
MEASURE_TYPE_FIELD = "type"


class KeyMeta(EnumMeta):
    """Metaclass for ``Key``: value-word membership on every Python version.

    ``EnumType.__contains__`` rejects a bare string on Python 3.11 (the
    ``requires-python >= 3.11`` floor, and CI runs 3.11): ``"min" in FilterKey``
    raises ``TypeError`` there, and only 3.12+ accepts a value. This metaclass
    restores the intuitive ``word in Domain`` semantics on every supported
    version — a member or its plain value both test true, anything else false —
    so a caller can write ``key in FilterKey`` (a value-string membership) on
    3.11 without hand-building a set of members.
    """

    def __contains__(cls, value: object) -> bool:
        if isinstance(value, cls):
            return True
        members: tuple[Key, ...] = tuple(cls.__members__.values())
        return any(value == member.value for member in members)


class Key(StrEnum, metaclass=KeyMeta):
    """The one base of the declaration-key families.

    A member is a ``str`` subclass, so it fits wherever a plain string fits:
    a dict key, a JSON value, a comparison operand, a tuple element, a
    ``str()`` / ``join`` argument. ``words()`` returns the members as one plain
    tuple. ``word in Domain`` tests a member OR its plain value (see
    ``KeyMeta.__contains__``), so a caller never hand-spells a membership set.
    The default ``StrEnum`` repr (``<Domain.MEMBER: 'value'>``) never leaks:
    ``repr()`` is the bare quoted word, so ``f"{member!r}"`` in an error
    message reads ``'fill'``, not ``<DeclarationKey.FILL: 'fill'>``.
    """

    @classmethod
    def words(cls) -> tuple[str, ...]:
        """The members as one plain tuple (each member is a str subclass)."""
        return tuple(cls)

    def __repr__(self) -> str:
        """The bare quoted word, so ``!r`` never leaks the enum repr."""
        return repr(str(self))


class BoundedKey(Key):
    """A ``Key`` vocabulary that declares a min/max bound pair.

    ``MIN`` and ``MAX`` are the bounded vocabulary's convention (``FilterKey``,
    ``ZoomRangeKey``): the two members a range atom carries. ``bounds()``
    returns them as one pair, and ``is_bound_key`` is the subset membership
    predicate over that pair. A non-bounded vocabulary does not inherit these
    methods, so asking it for its bounds fails loudly (``AttributeError``)
    instead of silently reporting an empty set.
    """

    @classmethod
    def bounds(cls) -> tuple[Key, Key]:
        """The two bound members this vocabulary declares, in order.

        ``MIN`` / ``MAX`` are the bounded vocabulary's convention: the two
        members a range atom carries. This is the ONE definition of the bound
        pair — the predicate and every call site iterate it, so adding a bound
        never means editing a second literal ``(MIN, MAX)``.
        """
        # Direct member access (cls.MIN / cls.MAX) is the clearest spelling,
        # but mypy cannot see the members on this memberless base; getattr
        # resolves them dynamically and still fails loudly (AttributeError)
        # if a bounded subclass forgets to declare them.
        return (cast(Key, getattr(cls, "MIN")), cast(Key, getattr(cls, "MAX")))

    @classmethod
    def is_bound_key(cls, key: str) -> bool:
        """Whether ``key`` is one of this vocabulary's bound members.

        ``key in cls`` works for a value string on every supported version
        (see ``KeyMeta.__contains__``), but it tests the whole vocabulary, not
        the bound subset; this predicate is the subset test. It accepts a
        plain word (``"min"``) or a member.
        """
        return key in cls.bounds()


class DeclarationKey(Key):
    """The per-layer ``foliplus={...}`` declaration namespace keys.

    ``fill`` is consumed by the JS panel straight off layer.options.foliplus;
    ``zoom_range`` / ``folder`` / ``filter`` / ``label`` are normalized here
    into CONF so each policy reads one CONF fact instead of the raw namespace.
    """

    LABEL = "label"
    FILL = "fill"
    FILTER = "filter"
    BORDER = "border"
    ZOOM_RANGE = "zoom_range"
    FOLDER = "folder"
    MARKER_COLOR = "marker_color"
    ICON_SIZE = "icon_size"
    OPACITY = "opacity"
    ICON = "icon"
    MARKER = "marker"


class LabelKey(Key):
    """The keys of one normalized label record (``CONF data[].label``).

    ``FIELD`` / ``COLOR`` are also ``ShellKey`` words; each domain owns its own
    member even though the string value coincides.
    """

    FIELD = "field"
    FORMAT = "format"
    COLOR = "color"
    SIZE = "size"
    IS_COLLISION_AVOIDED = "is_collision_avoided"
    IS_SHOWN = "is_shown"


class ModeKey(Key):
    """The mode words a fill/border shell may name.

    ``FOLLOW_FILL`` is border-only; ``VALUE`` / ``SOLID`` / ``ORIGINAL`` are
    shared by the fill shell (``VALUE`` is also the implicit flat-form mode).
    """

    VALUE = "value"
    SOLID = "solid"
    ORIGINAL = "original"
    FOLLOW_FILL = "follow_fill"

    @classmethod
    def fill_modes(cls) -> tuple[str, ...]:
        """The fill shell's mode words, in the reader's order."""
        return (cls.SOLID, cls.VALUE, cls.ORIGINAL)

    @classmethod
    def border_modes(cls) -> tuple[str, ...]:
        """The border shell's mode words, in the reader's order."""
        return (cls.FOLLOW_FILL, cls.VALUE, cls.SOLID, cls.ORIGINAL)


class ShellKey(Key):
    """The mode-shell keys (a mode switch, flat value form and per-mode paint).

    Fill and border share one shell shape; these are the author-facing words of
    that shape, in the JS border reader's ``KNOWN_KEYS`` order.
    """

    MODE = "mode"
    FIELD = "field"
    METHOD = "method"
    CLASSES = "classes"
    SCHEME = "scheme"
    KIND = "kind"
    COLOR = "color"
    WEIGHT = "weight"

    @classmethod
    def value_keys(cls) -> tuple[str, ...]:
        """The value-mode schema keys, in the reader's order."""
        return (cls.FIELD, cls.METHOD, cls.CLASSES, cls.SCHEME, cls.KIND)

    @classmethod
    def fill_extra_keys(cls) -> tuple[str, ...]:
        """The fill shell's per-mode paint extras (color + opacity)."""
        return (cls.COLOR, DeclarationKey.OPACITY)

    @classmethod
    def border_extra_keys(cls) -> tuple[str, ...]:
        """The border shell's per-mode paint extras (color + stroke width)."""
        return (cls.COLOR, cls.WEIGHT)


class FilterKey(BoundedKey):
    """The runtime filter AST atom keys (``CONF filter``).

    ``KIND`` / ``FIELD`` are also ``ShellKey`` words; the atom shape both
    stacks read is the shared persisted form, so one spelling is the contract.
    ``MIN`` / ``MAX`` are the range atom's bound pair, and ``bounds()`` /
    ``is_bound_key()`` come from ``BoundedKey`` (the range subset is not
    redeclared here): ``key in FilterKey`` tests the whole filter vocabulary,
    while ``is_bound_key`` is the min/max subset.
    """

    KIND = "kind"
    FIELD = "field"
    VALUES = "values"
    OP = "op"
    RANGE = "range"
    MIN = "min"
    MAX = "max"


class FaceKey(Key):
    """The canonical face sub-keys.

    The normalized face record's canonical keys are the snake_case spelling
    (``color_opacity``) so the Python side reads one record key regardless of
    the author's spelling; ``COLOR`` is also a ``ShellKey`` word, and
    ``COLOR_OPACITY`` the snake_case ``color_opacity``.
    """

    GLYPH = "glyph"
    COLOR = "color"
    COLOR_OPACITY = "color_opacity"


class ZoomRangeKey(BoundedKey):
    """The zoom-range record keys (``{"min": ..., "max": ...}``).

    ``MIN`` / ``MAX`` are the bound pair; ``bounds()`` / ``is_bound_key()``
    come from ``BoundedKey``.
    """

    MIN = "min"
    MAX = "max"


class ConfKey(Key):
    """The LayerControl CONF payload keys (the row and payload level).

    The declaration keys above (``DeclarationKey.LABEL`` / ``DeclarationKey.FOLDER``
    / ``DeclarationKey.FILTER`` / ``DeclarationKey.ZOOM_RANGE``) are reused
    inside a data row; the
    row / fill-author keys are LayerControl-only, so they live here as the one
    vocabulary the ``_collect`` / ``_fill_author`` / ``_spec`` modules share.
    """

    DATA = "data"
    NAME = "name"
    ID = "id"
    ROLE = "role"
    IS_SHOWN = "is_shown"
    FILL_AUTHOR = "fill_author"
    IS_FOLDED = "is_folded"


class FillAuthorKey(Key):
    """The fill-author payload keys (``CONF data[].fill_author``).

    ``KIND`` / ``METHOD`` are also ``ShellKey`` words; the rest are
    fill-author-only.
    """

    SCALE_COLUMN = "column"
    VALUE_MIN = "vmin"
    VALUE_MAX = "vmax"
    LEVELS = "levels"
    BREAKS = "breaks"
    IS_ORDERED = "is_ordered"
    PER_FEATURE = "per_feature"
    DISTINCT = "distinct"
    STOPS = "stops"
    IS_CAPPED = "is_capped"
    SCALE = "scale"
    KIND = "kind"
    METHOD = "method"
