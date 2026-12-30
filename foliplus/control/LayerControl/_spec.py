"""The ``LayerData`` FieldSpec: the CONF shape of one collected layer.

Split out of ``control.py`` because the alias table is data, not control
behavior, and it was one of the two blocks keeping that module over the
300-code-line criterion (see ``script/check/module_size_check.py``).
"""

from __future__ import annotations

from typing import Annotated, get_args

from foliplus._config_schema import OPTIONAL, FieldSpec, ShapeTag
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
    LabelKey.IS_SHOWN: (ShapeTag.BOOL, OPTIONAL),
    LabelKey.FIELD: (ShapeTag.STRING, OPTIONAL),
    LabelKey.FORMAT: (NUMBER_FORMATS, OPTIONAL),
    LabelKey.COLOR: (ShapeTag.STRING, OPTIONAL),
    LabelKey.SIZE: (ShapeTag.NUMBER, OPTIONAL),
    LabelKey.IS_COLLISION_AVOIDED: (ShapeTag.BOOL, OPTIONAL),
}

LAYER_DATA_FIELDS = {
    ConfKey.DATA: Annotated[
        list,
        FieldSpec(
            name="LayerData",
            shape=[
                {
                    ConfKey.NAME: ShapeTag.STRING,
                    ConfKey.ID: ShapeTag.STRING,
                    ConfKey.ROLE: get_args(LayerRole),
                    ConfKey.IS_SHOWN: ShapeTag.BOOL,
                    # Optional: what Python computed for the author's
                    # per-feature paint (explore's baked colors). The panel
                    # reads it as the author default behind fill by value;
                    # absent on a layer with no author paint.
                    ConfKey.FILL_AUTHOR: (
                        {
                            FillAuthorKey.PER_FEATURE: ShapeTag.BOOL,
                            FillAuthorKey.DISTINCT: ShapeTag.NUMBER,
                            FillAuthorKey.STOPS: ShapeTag.ARRAY_STRING,
                            FillAuthorKey.IS_CAPPED: (ShapeTag.BOOL, OPTIONAL),
                            # The scale the author mounted (continuous) or
                            # the classified blocks they drew (stepped).
                            FillAuthorKey.SCALE: (
                                {
                                    FillAuthorKey.KIND: ("continuous", "stepped"),
                                    FillAuthorKey.SCALE_COLUMN: (
                                        ShapeTag.STRING,
                                        OPTIONAL,
                                    ),
                                    FillAuthorKey.VALUE_MIN: (
                                        ShapeTag.NUMBER,
                                        OPTIONAL,
                                    ),
                                    FillAuthorKey.VALUE_MAX: (
                                        ShapeTag.NUMBER,
                                        OPTIONAL,
                                    ),
                                    FillAuthorKey.LEVELS: (ShapeTag.NUMBER, OPTIONAL),
                                    # The author's real class edges (stepped
                                    # scales) and the discovery-order marker of
                                    # a continuous fallback whose stops are not
                                    # domain order. Both are emitted by
                                    # _fill_author.payload, so the shape must
                                    # declare them.
                                    FillAuthorKey.BREAKS: (
                                        ShapeTag.ARRAY_NUMBER,
                                        OPTIONAL,
                                    ),
                                    FillAuthorKey.IS_ORDERED: (ShapeTag.BOOL, OPTIONAL),
                                    FillAuthorKey.METHOD: (
                                        ("equal", ShapeTag.NULL),
                                        OPTIONAL,
                                    ),
                                },
                                OPTIONAL,
                            ),
                        },
                        OPTIONAL,
                    ),
                    # Optional: the author-declared zoom range,
                    # normalized from foliplus={"zoom_range": {...}}.
                    # Absent when the layer declares none - the
                    # visibility policy then keeps the map range.
                    DeclarationKey.ZOOM_RANGE: (
                        {
                            ZoomRangeKey.MIN: ShapeTag.NUMBER,
                            ZoomRangeKey.MAX: ShapeTag.NUMBER,
                        },
                        OPTIONAL,
                    ),
                    # Optional: the author-declared folder, normalized from
                    # `foliplus={"folder": ...}` the same way the map range
                    # is. Declared here so the generated schema owns every
                    # LayerData key instead of leaving this one hand-written.
                    DeclarationKey.FOLDER: ((ShapeTag.STRING, ShapeTag.NULL), OPTIONAL),
                    # Optional: the author-declared filter, normalized to the
                    # shared filter AST by _declaration.filter.
                    DeclarationKey.FILTER: (
                        (ShapeTag.OBJECT_UNKNOWN, ShapeTag.NULL),
                        OPTIONAL,
                    ),
                    # Optional: the author-declared label block, normalized
                    # from foliplus={"label": ...} by _declaration.label.
                    # The JS label manager reads this record as the middle
                    # layer of its defaults -> declaration -> user merge; a
                    # key the normalizer rejected is absent here instead of
                    # shipping raw to be silently dropped again.
                    DeclarationKey.LABEL: (_LABEL_RECORD_SHAPE, OPTIONAL),
                }
            ],
        ),
    ],
}
