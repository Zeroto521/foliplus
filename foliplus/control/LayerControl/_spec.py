"""The ``LayerData`` FieldSpec: the CONF shape of one collected layer.

Split out of ``control.py`` because the alias table is data, not control
behavior, and it was one of the two blocks keeping that module over the
300-code-line criterion (see ``script/check/module_size_check.py``).
"""

from __future__ import annotations

from typing import Annotated, get_args

from foliplus._config_schema import FieldSpec
from foliplus._declaration import (
    FILTER_KEY,
    FOLDER_KEY,
    LABEL_KEY,
    NUMBER_FORMATS,
    ZOOM_RANGE_KEY,
)
from foliplus._declaration.key import (
    BREAKS_KEY,
    COLOR_KEY,
    DATA_KEY,
    DISTINCT_KEY,
    FIELD_KEY,
    FILL_AUTHOR_KEY,
    FORMAT_KEY,
    ID_KEY,
    IS_CAPPED_KEY,
    IS_COLLISION_AVOIDED_KEY,
    IS_ORDERED_KEY,
    IS_SHOWN_KEY,
    KIND_KEY,
    LEVELS_KEY,
    MAX_KEY,
    METHOD_KEY,
    MIN_KEY,
    NAME_KEY,
    PER_FEATURE_KEY,
    ROLE_KEY,
    SCALE_COLUMN_KEY,
    SCALE_KEY,
    SIZE_KEY,
    STOPS_KEY,
    VALUE_MAX_KEY,
    VALUE_MIN_KEY,
)

from ._role import LayerRole

#: The CONF shape of one normalized label record (data[].label). The output of
#: _declaration.label, which owns every value judgement (format vocabulary, hex
#: shape, size bounds, key types).
_LABEL_RECORD_SHAPE: dict[str, object] = {
    IS_SHOWN_KEY: ("bool", "?"),
    FIELD_KEY: ("string", "?"),
    FORMAT_KEY: (NUMBER_FORMATS, "?"),
    COLOR_KEY: ("string", "?"),
    SIZE_KEY: ("number", "?"),
    IS_COLLISION_AVOIDED_KEY: ("bool", "?"),
}

LAYER_DATA_FIELDS = {
    DATA_KEY: Annotated[
        list,
        FieldSpec(
            name="LayerData",
            shape=[
                {
                    NAME_KEY: "string",
                    ID_KEY: "string",
                    ROLE_KEY: get_args(LayerRole),
                    IS_SHOWN_KEY: "bool",
                    # Optional: what Python computed for the author's
                    # per-feature paint (explore's baked colors). The panel
                    # reads it as the author default behind fill by value;
                    # absent on a layer with no author paint.
                    FILL_AUTHOR_KEY: (
                        {
                            PER_FEATURE_KEY: "bool",
                            DISTINCT_KEY: "number",
                            STOPS_KEY: "array_string",
                            IS_CAPPED_KEY: ("bool", "?"),
                            # The scale the author mounted (continuous) or
                            # the classified blocks they drew (stepped).
                            SCALE_KEY: (
                                {
                                    KIND_KEY: ("continuous", "stepped"),
                                    SCALE_COLUMN_KEY: ("string", "?"),
                                    VALUE_MIN_KEY: ("number", "?"),
                                    VALUE_MAX_KEY: ("number", "?"),
                                    LEVELS_KEY: ("number", "?"),
                                    # The author's real class edges (stepped
                                    # scales) and the discovery-order marker of
                                    # a continuous fallback whose stops are not
                                    # domain order. Both are emitted by
                                    # _fill_author.payload, so the shape must
                                    # declare them.
                                    BREAKS_KEY: ("array_number", "?"),
                                    IS_ORDERED_KEY: ("bool", "?"),
                                    METHOD_KEY: (("equal", "null"), "?"),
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
                    ZOOM_RANGE_KEY: (
                        {MIN_KEY: "number", MAX_KEY: "number"},
                        "?",
                    ),
                    # Optional: the author-declared folder, normalized from
                    # `foliplus={"folder": ...}` the same way the map range
                    # is. Declared here so the generated schema owns every
                    # LayerData key instead of leaving this one hand-written.
                    FOLDER_KEY: (("string", "null"), "?"),
                    # Optional: the author-declared filter, normalized to the
                    # shared filter AST by _declaration.filter.
                    FILTER_KEY: (("object_unknown", "null"), "?"),
                    # Optional: the author-declared label block, normalized
                    # from foliplus={"label": ...} by _declaration.label.
                    # The JS label manager reads this record as the middle
                    # layer of its defaults -> declaration -> user merge; a
                    # key the normalizer rejected is absent here instead of
                    # shipping raw to be silently dropped again.
                    LABEL_KEY: (_LABEL_RECORD_SHAPE, "?"),
                }
            ],
        ),
    ],
}
