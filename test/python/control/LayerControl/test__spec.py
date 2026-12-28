"""The LayerData FieldSpec: the CONF shape of one collected layer.

``LAYER_DATA_FIELDS`` is the alias table the render path ships as
``CONFIG data[]``; it is data, not behaviour, so these tests pin the shape
it declares (keys, role vocabulary, the optional author facts) rather than
a code path. The table was split out of ``control.py`` in #1319 to meet the
300-code-line criterion; its consumers are the class tests.
"""

from __future__ import annotations

from typing import Annotated, get_args

from foliplus._config_schema import FieldSpec
from foliplus.control.LayerControl._role import LayerRole
from foliplus.control.LayerControl._spec import LAYER_DATA_FIELDS


def _field_of(entry: object) -> FieldSpec:
    """Pull the FieldSpec out of an Annotated[list, FieldSpec(...)]."""
    args = get_args(entry)
    return args[1]


def test_layer_data_fields_declares_data_and_nested_labels() -> None:
    # `data` is the row list; `nested_labels` carries the label declarations of
    # layers inside a container (never a row) so they reach the panel without
    # the child turning into a row. Both are dynamic (render-time) fields.
    assert list(LAYER_DATA_FIELDS) == ["data", "nested_labels"]


def test_layer_data_shape_declares_the_core_row() -> None:
    shape = _field_of(LAYER_DATA_FIELDS["data"]).shape[0]
    for key in ("name", "id", "role", "is_shown"):
        assert key in shape, key


def test_layer_data_shape_role_uses_the_role_vocabulary() -> None:
    role = _field_of(LAYER_DATA_FIELDS["data"]).shape[0]["role"]
    assert role == get_args(LayerRole), role


def test_layer_data_shape_optional_author_facts_are_present() -> None:
    shape = _field_of(LAYER_DATA_FIELDS["data"]).shape[0]
    assert "fill_author" in shape, shape


def test_layer_data_shape_marks_author_paint_optional() -> None:
    shape = _field_of(LAYER_DATA_FIELDS["data"]).shape[0]
    fill_author = shape["fill_author"]
    # (schema, "?") means optional.
    assert isinstance(fill_author, tuple) and fill_author[1] == "?", fill_author
