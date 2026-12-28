"""The ``LayerData`` FieldSpec: the CONF shape of one collected layer.

Split out of ``control.py`` because the alias table is data, not control
behavior, and it was one of the two blocks keeping that module over the
300-code-line criterion (see ``script/check/module_size_check.py``).
"""

from __future__ import annotations

from typing import Annotated, get_args

from foliplus._config_schema import FieldSpec
from foliplus._declaration import NUMBER_FORMATS

from ._role import LayerRole

#: The CONF shape of one normalized label record (data[].label and
#: nested_labels[*]). Shared so the two keys cannot drift on what an author may
#: declare: both are the output of _declaration.label, which owns every value
#: judgement (format vocabulary, hex shape, size bounds, key types).
_LABEL_RECORD_SHAPE: dict[str, object] = {
    "is_shown": ("bool", "?"),
    "field": ("string", "?"),
    "format": (NUMBER_FORMATS, "?"),
    "color": ("string", "?"),
    "size": ("number", "?"),
    "is_collision_avoided": ("bool", "?"),
}

LAYER_DATA_FIELDS = {
    "data": Annotated[
        list,
        FieldSpec(
            name="LayerData",
            shape=[
                {
                    "name": "string",
                    "id": "string",
                    "role": get_args(LayerRole),
                    "is_shown": "bool",
                    # Optional: what Python computed for the author's
                    # per-feature paint (explore's baked colors). The panel
                    # reads it as the author default behind fill by value;
                    # absent on a layer with no author paint.
                    "fill_author": (
                        {
                            "per_feature": "bool",
                            "distinct": "number",
                            "stops": "array_string",
                            "is_capped": ("bool", "?"),
                            # The scale the author mounted (continuous) or
                            # the classified blocks they drew (stepped).
                            "scale": (
                                {
                                    "kind": ("continuous", "stepped"),
                                    "column": ("string", "?"),
                                    "vmin": ("number", "?"),
                                    "vmax": ("number", "?"),
                                    "levels": ("number", "?"),
                                    # The author's real class edges (stepped
                                    # scales) and the discovery-order marker of
                                    # a continuous fallback whose stops are not
                                    # domain order. Both are emitted by
                                    # _fill_author.payload, so the shape must
                                    # declare them.
                                    "breaks": ("array_number", "?"),
                                    "is_ordered": ("bool", "?"),
                                    "method": (("equal", "null"), "?"),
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
                    "zoom_range": (
                        {"min": "number", "max": "number"},
                        "?",
                    ),
                    # Optional: the author-declared folder, normalized from
                    # `foliplus={"folder": ...}` the same way the map range
                    # is. Declared here so the generated schema owns every
                    # LayerData key instead of leaving this one hand-written.
                    "folder": (("string", "null"), "?"),
                    # Optional: the author-declared filter, normalized to the
                    # shared filter AST by _declaration.filter.
                    "filter": (("object_unknown", "null"), "?"),
                    # Optional: the author-declared label block, normalized
                    # from foliplus={"label": ...} by _declaration.label.
                    # The JS label manager reads this record as the middle
                    # layer of its defaults -> declaration -> user merge; a
                    # key the normalizer rejected is absent here instead of
                    # shipping raw to be silently dropped again.
                    "label": (_LABEL_RECORD_SHAPE, "?"),
                }
            ],
        ),
    ],
    # A layer inside a container never becomes a row (it is not a candidate),
    # so its label declaration cannot ride data[] without the JS panel seeding
    # it as a row. It is collected into this separate key instead, keyed by the
    # child's folium name, and merged by the JS label manager into the same
    # declared map data[].label feeds. Only present when a container holds a
    # declaring layer; absent (the schema declares it optional) otherwise.
    "nested_labels": Annotated[
        dict,
        FieldSpec(
            name="NestedLabels",
            shape={"*": _LABEL_RECORD_SHAPE},
            default={},
            note=(
                "The author-declared label blocks of layers that live inside a "
                "container (never a row), keyed by layer id. Normalized by "
                "_declaration.label exactly like data[].label; the JS label "
                "manager merges this key into the same declared map so a nested "
                "child's label reaches the panel without turning it into a row."
            ),
        ),
    ],
}
