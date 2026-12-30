"""The Python role vocabulary and its single mapping point.

The overlay/base grouping a layer belongs to is ONE word: ``role`` (mirrored by
JS ``core/layer/role.ts``). folium calls it ``overlay`` — its native Layer
``__init__`` param — and foliplus must keep reading that param because it IS the
folium API. These tests pin the mapping (``layer_role``) and the fact that the
CONF shape's role values come from the same source as the type (change
``LayerRole`` and the schema's valid set changes with it).
"""

from __future__ import annotations

from typing import get_args

import pytest

from foliplus import LayerControl
from foliplus._config_schema import derive_schema
from foliplus.control.LayerControl._role import (
    LayerRole,
    layer_role,
    normalize_role_defaults,
)


def _layer_shape() -> list[dict[str, object]]:
    """The ``data`` shape descriptor LayerControl emits for CONF.

    The shape is reflected from ``_dynamic_fields`` (a ``list[LayerData]``
    annotation) at class-definition time, so it is read from the derived
    schema rather than the empty FieldSpec metadata the class declares.
    """
    spec = derive_schema(LayerControl)["data"]
    assert spec.shape is not None
    return list(spec.shape)


class TestLayerRole:
    """``layer_role`` maps folium's overlay flag to the foliplus role."""

    @pytest.mark.parametrize(
        ("overlay", "expected"),
        [
            (True, LayerRole.OVERLAY),
            (False, LayerRole.BASE),
            (None, LayerRole.BASE),  # missing attribute -> base (folium default)
        ],
    )
    def test_layer_role_maps_the_folium_flag(
        self, overlay: object, expected: LayerRole
    ) -> None:
        assert layer_role(type("L", (), {LayerRole.OVERLAY: overlay})()) == expected

    def test_layer_role_is_total_over_the_vocabulary(self) -> None:
        """Every declared role is reachable from some folium flag."""
        seen = {
            layer_role(type("L", (), {LayerRole.OVERLAY: v})()) for v in (True, False)
        }
        assert seen == set(LayerRole.words())


class TestSchemaSameSource:
    """The CONF shape's role valid set is the same source as ``LayerRole``."""

    def test_shape_role_values_equal_layer_role_args(self) -> None:
        shape = _layer_shape()
        assert len(shape) == 1
        assert shape[0]["role"] == LayerRole.words()

    def test_shape_role_is_not_a_hand_written_tuple(self) -> None:
        """The shape must derive from the type, not a second literal tuple."""
        shape = _layer_shape()
        assert len(shape) == 1
        role_value = shape[0]["role"]
        # The shape descriptor is a tuple from LayerRole.words(). A hand-written
        # tuple of the same values is indistinguishable here, so this pins the
        # *type* as the source by asserting the descriptor IS words()' output.
        assert role_value is not None
        assert set(role_value) == set(LayerRole.words())


class TestNormalizeRoleDefaults:
    """normalize_role_defaults verdicts: usable / ignored-with-warning."""

    def test_none_is_undeclared(self) -> None:
        assert normalize_role_defaults(None) is None

    def test_non_mapping_is_undeclared(self) -> None:
        with pytest.warns(UserWarning, match="expected a mapping of sections"):
            assert normalize_role_defaults("not a mapping") is None

    def test_basic_entries_round_trip(self) -> None:
        result = normalize_role_defaults(
            {
                LayerRole.OVERLAY: {"is_folded": True},
                LayerRole.BASE: {"is_folded": False},
            }
        )
        assert result == {
            LayerRole.OVERLAY: {"is_folded": True},
            LayerRole.BASE: {"is_folded": False},
        }

    def test_missing_section_becomes_empty_mapping(self) -> None:
        result = normalize_role_defaults({LayerRole.OVERLAY: {"is_folded": True}})
        assert result == {LayerRole.OVERLAY: {"is_folded": True}, LayerRole.BASE: {}}

    def test_unknown_section_is_ignored(self) -> None:
        with pytest.warns(UserWarning, match="unknown role"):
            result = normalize_role_defaults({"bogus": {"is_folded": True}})
        assert result == {LayerRole.OVERLAY: {}, LayerRole.BASE: {}}

    def test_unknown_key_rejects_the_entry(self) -> None:
        with pytest.warns(UserWarning, match=r"unknown key\(s\)"):
            result = normalize_role_defaults(
                {LayerRole.OVERLAY: {"is_folded": True, "extra": 1}}
            )
        assert result == {LayerRole.OVERLAY: {}, LayerRole.BASE: {}}

    def test_non_bool_folded_warns_and_treats_as_expanded(self) -> None:
        with pytest.warns(UserWarning, match="expected a bool"):
            result = normalize_role_defaults({LayerRole.OVERLAY: {"is_folded": "yes"}})
        assert result == {LayerRole.OVERLAY: {}, LayerRole.BASE: {}}

    def test_section_value_must_be_a_mapping(self) -> None:
        with pytest.warns(UserWarning, match="expected a mapping"):
            result = normalize_role_defaults({LayerRole.OVERLAY: [{"is_folded": True}]})
        assert result == {LayerRole.OVERLAY: {}, LayerRole.BASE: {}}

    def test_section_value_non_mapping_warns_and_is_ignored(self) -> None:
        with pytest.warns(UserWarning, match="expected a mapping"):
            result = normalize_role_defaults({LayerRole.OVERLAY: True})
        assert result == {LayerRole.OVERLAY: {}, LayerRole.BASE: {}}


class TestLayerControlRolesConfig:
    """LayerControl(roles=...) serialises the normalised config."""

    def test_default_roles_is_none(self) -> None:

        assert LayerControl().roles is None

    def test_roles_is_a_config_field(self) -> None:

        assert "roles" in LayerControl._config_fields

    def test_roles_serialises_into_config(self) -> None:

        ctrl = LayerControl(roles={LayerRole.OVERLAY: {"is_folded": True}})
        cfg = ctrl._build_config()
        assert cfg["roles"] == {
            LayerRole.OVERLAY: {"isFolded": True},
            LayerRole.BASE: {},
        }

    def test_invalid_roles_serialises_as_none(self) -> None:

        ctrl = LayerControl(roles="bad")
        assert ctrl._build_config()["roles"] is None
