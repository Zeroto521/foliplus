"""The LayerData FieldSpec: the CONF shape of one collected layer.

``LAYER_DATA_FIELDS`` is the alias table the render path ships as
``CONFIG data[]``; it is data, not behaviour, so these tests pin the shape
it declares (keys, role vocabulary, the optional author facts) rather than
a code path. The table was split out of ``control.py`` in #1319 to meet the
300-code-line criterion; its consumers are the class tests.
"""

from __future__ import annotations

from typing import get_args

from foliplus import LayerControl
from foliplus._config_schema import FieldSpec, derive_schema
from foliplus._declaration import DeclarationKey
from foliplus._declaration.key import ConfKey, FillAuthorKey
from foliplus.control.LayerControl._role import LayerRole
from foliplus.control.LayerControl._spec import LAYER_DATA_FIELDS


def _field_of(entry: object) -> FieldSpec:
    """The derived ``data`` FieldSpec.

    The alias shape is reflected from the ``list[LayerData]`` annotation at
    class-definition time, so it is read from the derived schema rather than
    the empty FieldSpec metadata the class declares (``LAYER_DATA_FIELDS`` is
    the annotation source, not the descriptor carrier).
    """
    return derive_schema(LayerControl)["data"]


def test_layer_data_fields_declares_data() -> None:
    # `data` is the row list; it is the one dynamic (render-time) field.
    assert list(LAYER_DATA_FIELDS) == ["data"]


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


def test_layer_data_shape_reflects_the_exact_contract() -> None:
    """The reflected LayerData shape carries the handwritten contract facts.

    The shape derives from the ``list[LayerData]`` TypedDicts; this pins the
    facts the handwritten shape used to spell by hand: key order, the role
    vocabulary, the ``("equal", null)`` nullable literal, the array leaves and
    the enum-key values. The generated schema dump is byte-identical either
    way, but this keeps the contract explicit here too.
    """
    shape = _field_of(LAYER_DATA_FIELDS["data"]).shape[0]
    assert list(shape) == [
        ConfKey.NAME,
        ConfKey.ID,
        ConfKey.ROLE,
        ConfKey.IS_SHOWN,
        ConfKey.FILL_AUTHOR,
        DeclarationKey.ZOOM_RANGE,
        DeclarationKey.FOLDER,
        DeclarationKey.FILTER,
        DeclarationKey.LABEL,
    ]
    assert shape[ConfKey.ROLE] == get_args(LayerRole)
    fill_author = shape[ConfKey.FILL_AUTHOR][0]
    assert fill_author[FillAuthorKey.PER_FEATURE] == "bool"
    assert fill_author[FillAuthorKey.STOPS] == "array_string"
    assert fill_author[FillAuthorKey.IS_CAPPED] == ("bool", "?")
    scale = fill_author[FillAuthorKey.SCALE][0]
    assert scale[FillAuthorKey.KIND] == ("continuous", "stepped")
    assert scale[FillAuthorKey.METHOD] == (("equal", "null"), "?")
    assert scale[FillAuthorKey.BREAKS] == ("array_number", "?")
    assert shape[DeclarationKey.FOLDER] == (("string", "null"), "?")
    assert shape[DeclarationKey.FILTER] == (("object_unknown", "null"), "?")
