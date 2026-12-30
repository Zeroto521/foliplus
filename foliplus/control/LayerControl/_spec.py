"""The ``LayerData`` FieldSpec: the CONF shape of one collected layer.

Split out of ``control.py`` because the alias table is data, not control
behavior, and it was one of the two blocks keeping that module over the
300-code-line criterion (see ``script/check/module_size_check.py``).
"""

from __future__ import annotations

from typing import Annotated, Literal, NotRequired, TypedDict

from foliplus._config_schema import FieldSpec
from foliplus._config_schema.arg_alias import ZoomRange
from foliplus._declaration.key import ConfKey
from foliplus._declaration.label import NumberStyle

from ._role import LayerRole


#: The CONF shape of one normalized label record (``data[].label``). The output
#: of _declaration.label, which owns every value judgement (format vocabulary,
#: hex shape, size bounds, key types). Every field is optional (total=False):
#: a key the normalizer rejected is absent instead of shipping raw.
class LabelRecord(TypedDict, total=False):
    is_shown: bool
    field: str
    format: NumberStyle
    color: str
    size: int
    is_collision_avoided: bool


#: The scale the author mounted (continuous) or the classified blocks they drew
#: (stepped). ``kind`` is the one required member; the rest are absent unless
#: the scale carries them, so they are per-field optional (NotRequired). The
#: value judgements live in _fill_author.payload.
class AuthorScale(TypedDict, total=True):
    kind: Literal["continuous", "stepped"]
    column: NotRequired[str]
    vmin: NotRequired[int]
    vmax: NotRequired[int]
    levels: NotRequired[int]
    # The author's real class edges (stepped scales) and the
    # discovery-order marker of a continuous fallback whose stops are not
    # domain order. Both are emitted by _fill_author.payload.
    breaks: NotRequired[list[float]]
    is_ordered: NotRequired[bool]
    method: NotRequired[Literal["equal"] | None]


#: The author's per-feature paint (explore's baked colors): the required
#: members are the always-emitted facts, ``is_capped`` / ``scale`` are absent
#: unless the paint carries them.
class FillAuthor(TypedDict, total=True):
    per_feature: bool
    distinct: int
    stops: list[str]
    is_capped: NotRequired[bool]
    scale: NotRequired[AuthorScale]


#: One collected layer's CONF row (``data[]``). The required members are the
#: row facts; the author facts (``fill_author`` / ``zoom_range`` / ``folder`` /
#: ``filter`` / ``label``) are absent unless declared, so they are per-field
#: optional. The zoom_range alias is shared with the Heatmap/Measure controls.
class LayerData(TypedDict, total=True):
    name: str
    id: str
    role: LayerRole
    is_shown: bool
    fill_author: NotRequired[FillAuthor]
    zoom_range: NotRequired[ZoomRange]
    folder: NotRequired[str | None]
    filter: NotRequired[object | None]
    label: NotRequired[LabelRecord]


LAYER_DATA_FIELDS = {
    ConfKey.DATA: Annotated[list[LayerData], FieldSpec()],
}


#: One entry of a role's folder-defaults list: the display name (required) and
#: the optional default folded state (a name may be declared with no members).
class FolderEntry(TypedDict, total=True):
    name: str
    is_folded: NotRequired[bool]


#: The central folder-defaults config, keyed by role (overlay first, then base
#: — the order the panel renders the role sections).
class FolderDefaults(TypedDict, total=True):
    overlay: list[FolderEntry]
    base: list[FolderEntry]


#: One role's default folded state (the only member is optional).
class RoleEntry(TypedDict, total=True):
    is_folded: NotRequired[bool]


#: The central role-defaults config, keyed by role (overlay first, then base).
class RoleDefaults(TypedDict, total=True):
    overlay: RoleEntry
    base: RoleEntry
