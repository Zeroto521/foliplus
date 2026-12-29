"""The declaration-key vocabulary shared by every module in this package.

Every cross-boundary key word is one ``enum.StrEnum`` member, grouped by the
semantic domain that owns it. A member is a ``str`` subclass, so it is usable
directly as a dict key, a JSON value and a comparison operand; ``.value`` gives
the plain string where a repr or a non-Enum-typed slot needs it. The class is
the type annotation (``LabelKey``) and the members are the values
(``LabelKey.IS_SHOWN``); a consumer never spells a word by hand.
"""

from __future__ import annotations

from enum import StrEnum


class DeclarationKey(StrEnum):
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


class LabelKey(StrEnum):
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


class ModeKey(StrEnum):
    """The mode words a fill/border shell may name.

    ``FOLLOW_FILL`` is border-only; ``VALUE`` / ``SOLID`` / ``ORIGINAL`` are
    shared by the fill shell (``VALUE`` is also the implicit flat-form mode).
    """

    VALUE = "value"
    SOLID = "solid"
    ORIGINAL = "original"
    FOLLOW_FILL = "follow_fill"


class ShellKey(StrEnum):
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


class FilterKey(StrEnum):
    """The runtime filter AST atom keys (``CONF filter``).

    ``KIND`` / ``FIELD`` are also ``ShellKey`` words; the atom shape both
    stacks read is the shared persisted form, so one spelling is the contract.
    """

    KIND = "kind"
    FIELD = "field"
    VALUES = "values"
    OP = "op"
    RANGE = "range"
    MIN = "min"
    MAX = "max"


class FaceKey(StrEnum):
    """The canonical camelCase face sub-keys.

    The normalized face record uses the camelCase spelling; ``COLOR`` is also a
    ``ShellKey`` word, ``COLOR_OPACITY`` the camelCase ``colorOpacity``.
    """

    GLYPH = "glyph"
    COLOR = "color"
    COLOR_OPACITY = "colorOpacity"


class ZoomRangeKey(StrEnum):
    """The zoom-range record keys (``{"min": ..., "max": ...}``)."""

    MIN = "min"
    MAX = "max"


class ConfKey(StrEnum):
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


class FillAuthorKey(StrEnum):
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

# ── Guard-pinned cross-stack literals ──────────────────────────────────────
# test/js/guard/twin-literal-sync.test.ts regex-reads these exact literal
# lines (the ``SHELL_KEYS`` tuple, the ``MODE_*`` words, ``OPACITY_KEY``)
# as the Python side of the cross-stack twin. Do NOT rewrite them into derived
# aliases or Enum members: the guard needs the literal spelling. They equal the
# corresponding ``ShellKey`` / ``ModeKey`` / ``DeclarationKey`` members.

#: The mode-shell keys, in the JS border reader's KNOWN_KEYS order.
SHELL_KEYS = (
    "mode",
    "field",
    "method",
    "classes",
    "scheme",
    "kind",
    "color",
    "weight",
)
#: The mode words (twin-literal-sync pins).
MODE_VALUE = "value"
MODE_SOLID = "solid"
MODE_ORIGINAL = "original"
MODE_FOLLOW_FILL = "follow_fill"
#: The whole-layer opacity declaration key (twin-literal-sync pin).
OPACITY_KEY = "opacity"

# ── Derived tuples for the existing consumers / shape descriptors ──────────
# These are the guard-visible / shape-descriptor forms of the vocabulary. The
# ``.value`` projection keeps the tuple a plain ``tuple[str, ...]`` the
# ModeShell and the JS-reader word sets expect.

#: The label-record keys, in the JS reader's KNOWN order.
LABEL_KEYS = tuple(k.value for k in LabelKey)
#: The value-mode schema keys, in the JS reader's order.
VALUE_KEYS = (
    ShellKey.FIELD.value,
    ShellKey.METHOD.value,
    ShellKey.CLASSES.value,
    ShellKey.SCHEME.value,
    ShellKey.KIND.value,
)
#: The fill shell's modes and its paint extras (color + opacity).
FILL_MODES = (
    ModeKey.SOLID.value,
    ModeKey.VALUE.value,
    ModeKey.ORIGINAL.value,
)
FILL_EXTRA_KEYS = (ShellKey.COLOR.value, DeclarationKey.OPACITY.value)
#: The border shell's modes and its paint extras (color + stroke width).
BORDER_MODES = (
    ModeKey.FOLLOW_FILL.value,
    ModeKey.VALUE.value,
    ModeKey.SOLID.value,
    ModeKey.ORIGINAL.value,
)
BORDER_EXTRA_KEYS = (ShellKey.COLOR.value, ShellKey.WEIGHT.value)
