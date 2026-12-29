"""The ``LayerData`` FieldSpec: the CONF shape of one collected layer.

Split out of ``control.py`` because the alias table is data, not control
behavior, and it was one of the two blocks keeping that module over the
300-code-line criterion (see ``script/check/module_size_check.py``).
"""

from __future__ import annotations

from typing import Annotated, get_args

from foliplus._config_schema import FieldSpec
from foliplus._declaration import (
    NUMBER_FORMATS,
    DeclarationKey,
)
from foliplus._declaration.key import (
    ConfKey,
    FillAuthorKey,
    LabelKey,
    ZoomRangeKey,
)

from ._role import LayerRole

#: The CONF shape of one normalized label record (data[].label). The output of
#: _declaration.label, which owns every value judgement (format vocabulary, hex
#: shape, size bounds, key types).
_LABEL_RECORD_SHAPE: dict[str, object] = {
    LabelKey.IS_SHOWN: ("bool", "?"),
    LabelKey.FIELD: ("string", "?"),
    LabelKey.FORMAT: (NUMBER_FORMATS, "?"),
    LabelKey.COLOR: ("string", "?"),
    LabelKey.SIZE: ("number", "?"),
    LabelKey.IS_COLLISION_AVOIDED: ("bool", "?"),
}

LAYER_DATA_FIELDS = {
    ConfKey.DATA: Annotated[
        list,
        FieldSpec(
            name="LayerData",
            shape=[
                {
                    ConfKey.NAME: "string",
                    ConfKey.ID: "string",
                    ConfKey.ROLE: get_args(LayerRole),
                    ConfKey.IS_SHOWN: "bool",
                    # Optional: what Python computed for the author's
                    # per-feature paint (explore's baked colors). The panel
                    # reads it as the author default behind fill by value;
                    # absent on a layer with no author paint.
                    ConfKey.FILL_AUTHOR: (
                        {
                            FillAuthorKey.PER_FEATURE: "bool",
                            FillAuthorKey.DISTINCT: "number",
                            FillAuthorKey.STOPS: "array_string",
                            FillAuthorKey.IS_CAPPED: ("bool", "?"),
                            # The scale the author mounted (continuous) or
                            # the classified blocks they drew (stepped).
                            FillAuthorKey.SCALE: (
                                {
                                    FillAuthorKey.KIND: ("continuous", "stepped"),
                                    FillAuthorKey.SCALE_COLUMN: ("string", "?"),
                                    FillAuthorKey.VALUE_MIN: ("number", "?"),
                                    FillAuthorKey.VALUE_MAX: ("number", "?"),
                                    FillAuthorKey.LEVELS: ("number", "?"),
                                    # The author's real class edges (stepped
                                    # scales) and the discovery-order marker of
                                    # a continuous fallback whose stops are not
                                    # domain order. Both are emitted by
                                    # _fill_author.payload, so the shape must
                                    # declare them.
                                    FillAuthorKey.BREAKS: ("array_number", "?"),
                                    FillAuthorKey.IS_ORDERED: ("bool", "?"),
                                    FillAuthorKey.METHOD: (("equal", "null"), "?"),
                                },
                                "?",
                            ),
                        },
                        "?",
                    ),
                    # Optional: the author-declared zoom range,
                    # normalized from foliplus={"zoom_range": {...}}.
                    # Absent when the layer declares none - the
                    # visibility policy then keeps the map range.
                    DeclarationKey.ZOOM_RANGE: (
                        {ZoomRangeKey.MIN: "number", ZoomRangeKey.MAX: "number"},
                        "?",
                    ),
                    # Optional: the author-declared folder, normalized from
                    # `foliplus={"folder": ...}` the same way the map range
                    # is. Declared here so the generated schema owns every
                    # LayerData key instead of leaving this one hand-written.
                    DeclarationKey.FOLDER: (("string", "null"), "?"),
                    # Optional: the author-declared filter, normalized to the
                    # shared filter AST by _declaration.filter.
                    DeclarationKey.FILTER: (("object_unknown", "null"), "?"),
                    # Optional: the author-declared label block, normalized
                    # from foliplus={"label": ...} by _declaration.label.
                    # The JS label manager reads this record as the middle
                    # layer of its defaults -> declaration -> user merge; a
                    # key the normalizer rejected is absent here instead of
                    # shipping raw to be silently dropped again.
                    DeclarationKey.LABEL: (_LABEL_RECORD_SHAPE, "?"),
                }
            ],
        ),
    ],
}
