"""Python-side property and validation tests for foliplus.MeasureControl."""

from __future__ import annotations

import pytest
from conftest import (
    assert_config_value,
    render_control,
)

from foliplus import MeasureControl


class TestMeasureControlConstructor:
    """Python-side property tests."""

    def test_name(self):
        assert MeasureControl()._name == "MeasureControl"

    def test_default_position(self):
        assert MeasureControl().position == "bottomright"

    def test_custom_position(self):
        assert MeasureControl(position="topleft").position == "topleft"

    def test_default_locale(self):
        assert MeasureControl()._locale_code == ""

    def test_custom_locale(self):
        assert MeasureControl(locale="zh")._locale_code == "zh"

    def test_default_is_bearing_shown(self):
        assert MeasureControl().is_bearing_shown is True

    def test_custom_is_bearing_shown(self):
        assert MeasureControl(is_bearing_shown=False).is_bearing_shown is False

    def test_default_is_label_shown(self):
        assert MeasureControl().is_label_shown is True

    def test_custom_is_label_shown(self):
        assert MeasureControl(is_label_shown=False).is_label_shown is False

    def test_is_label_shown_in_config_fields(self):
        assert "is_label_shown" in MeasureControl._config_fields

    def test_is_label_shown_false_renders_false(self):
        """is_label_shown=False renders false so the JS side hides labels on load."""
        html = render_control(MeasureControl(is_label_shown=False))
        assert_config_value(html, "isLabelShown", False)

    def test_default_is_label_collision_avoided(self):
        assert MeasureControl().is_label_collision_avoided is True

    def test_custom_is_label_collision_avoided(self):
        assert (
            MeasureControl(is_label_collision_avoided=False).is_label_collision_avoided
            is False
        )

    def test_is_label_collision_avoided_in_config_fields(self):
        assert "is_label_collision_avoided" in MeasureControl._config_fields

    def test_default_export_format(self):
        assert MeasureControl().export_format == "geojson"

    def test_custom_export_format_csv(self):
        assert MeasureControl(export_format="csv").export_format == "csv"

    def test_export_format_in_config_fields(self):
        assert "export_format" in MeasureControl._config_fields

    def test_export_format_combined_with_other_params(self):
        mc = MeasureControl(
            position="topleft",
            is_bearing_shown=False,
            export_format="csv",
        )
        assert mc.position == "topleft"
        assert mc.is_bearing_shown is False
        assert mc.export_format == "csv"

    def test_invalid_export_format_raises(self):
        """Unsupported export_format raises ValueError."""
        with pytest.raises(ValueError, match="export_format"):
            MeasureControl(export_format="invalid")

    def test_export_format_geojson_is_valid(self):
        MeasureControl(export_format="geojson")

    def test_export_format_csv_is_valid(self):
        MeasureControl(export_format="csv")

    def test_declared_folder_serializes(self):
        """A folder declaration reaches CONFIG for the JS registration path."""
        html = render_control(MeasureControl(folder="工具图层"))
        assert_config_value(html, "folder", "工具图层")

    def test_declared_folder_defaults_to_null(self):
        """No declaration serializes as null (root layer), never a fake name."""
        html = render_control(MeasureControl())
        assert_config_value(html, "folder", None)

    def test_declared_folder_normalizes_whitespace(self):
        """A padded declaration normalises (trim + internal-whitespace fold)."""
        html = render_control(MeasureControl(folder="  工具图层  "))
        assert_config_value(html, "folder", "工具图层")

    def test_invalid_folder_warns_and_stays_none(self):
        """A non-string folder warns once and stays None (root layer)."""
        ctrl = MeasureControl(folder=123)  # type: ignore[arg-type]
        assert ctrl.folder is None
        assert ctrl._build_config()["folder"] is None
