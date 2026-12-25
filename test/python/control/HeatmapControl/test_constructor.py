"""Python-side property and validation tests for foliplus.HeatmapControl."""

from __future__ import annotations

import pytest
from conftest import (
    assert_config_value,
    render_control,
)

from foliplus import HeatmapControl


class TestHeatmapControlConstructor:
    """Python-side property tests."""

    def test_name(self):
        assert HeatmapControl()._name == "HeatmapControl"

    def test_default_position(self):
        assert HeatmapControl().position == "topleft"

    def test_custom_position(self):
        assert HeatmapControl(position="bottomright").position == "bottomright"

    def test_default_locale(self):
        assert HeatmapControl()._locale_code == ""

    def test_custom_locale(self):
        assert HeatmapControl(locale="zh")._locale_code == "zh"

    def test_default_params(self):
        """Default params produce correct CONFIG JSON."""
        html = render_control(HeatmapControl())
        assert_config_value(html, "color_scheme", "Reds")
        assert_config_value(html, "method", "jenks")
        assert_config_value(html, "num_classes", 6)
        assert_config_value(html, "agg", "count")
        assert_config_value(html, "border_weight", 1.5)
        assert_config_value(html, "label_show", True)
        assert_config_value(html, "label_color", "#fff")
        assert_config_value(html, "label_size", 11)
        assert_config_value(html, "label_format", "auto")

    def test_declared_layer_and_field_serialize(self):
        """layer/field declarations reach CONFIG for the JS startup path."""
        html = render_control(HeatmapControl(layer="Facility Points", field="score"))
        assert_config_value(html, "layer", "Facility Points")
        assert_config_value(html, "field", "score")

    def test_declared_layer_and_field_default_to_null(self):
        """Undecided declarations serialize as null, never as a fake name."""
        html = render_control(HeatmapControl())
        assert_config_value(html, "layer", None)
        assert_config_value(html, "field", None)

    def test_custom_params(self):
        """Custom params produce correct CONFIG JSON."""
        html = render_control(
            HeatmapControl(
                color_scheme="Reds",
                method="quantile",
                num_classes=4,
                agg="sum",
                schemes=["Reds", "Blues"],
                border_weight=2.0,
                label_show=False,
                label_format="percent",
            )
        )
        assert_config_value(html, "color_scheme", "Reds")
        assert_config_value(html, "method", "quantile")
        assert_config_value(html, "num_classes", 4)
        assert_config_value(html, "agg", "sum")
        assert_config_value(html, "border_weight", 2.0)
        assert_config_value(html, "label_show", False)
        assert_config_value(html, "label_format", "percent")

    def test_invalid_label_format_raises(self):
        with pytest.raises(ValueError, match="label_format must be one of"):
            HeatmapControl(label_format="invalid")

    def test_invalid_method_raises(self):
        """Invalid method raises ValueError."""
        with pytest.raises(ValueError, match="method must be one of"):
            HeatmapControl(method="invalid")

    @pytest.mark.parametrize("weight", [float("nan"), float("inf"), float("-inf")])
    def test_non_finite_border_weight_raises(self, weight):
        """The open high end used to admit an infinity as a stroke width."""
        with pytest.raises(ValueError, match="border_weight must be a number >= 0.0"):
            HeatmapControl(border_weight=weight)

    @pytest.mark.parametrize("opacity", [float("nan"), float("inf"), float("-inf")])
    def test_non_finite_fill_opacity_raises(self, opacity):
        """``nan`` compares False against every bound, so it used to slip past."""
        with pytest.raises(
            ValueError, match="fill_opacity must be a number between 0.0 and 1.0"
        ):
            HeatmapControl(fill_opacity=opacity)

    @pytest.mark.parametrize("opacity", [float("nan"), float("inf"), float("-inf")])
    def test_non_finite_border_opacity_raises(self, opacity):
        with pytest.raises(
            ValueError, match="border_opacity must be a number between 0.0 and 1.0"
        ):
            HeatmapControl(border_opacity=opacity)

    def test_border_weight_huge_int_is_still_accepted(self):
        """The open high end accepted this before, so it still must."""
        assert HeatmapControl(border_weight=10**400).border_weight == 10**400

    def test_fill_opacity_huge_int_raises_the_ordinary_value_error(self):
        """A finite value beyond float range is out of range, not an overflow."""
        with pytest.raises(
            ValueError, match="fill_opacity must be a number between 0.0 and 1.0"
        ):
            HeatmapControl(fill_opacity=10**400)

    def test_num_classes_huge_int_raises_the_ordinary_value_error(self):
        with pytest.raises(
            ValueError, match="num_classes must be an int between 2 and 9"
        ):
            HeatmapControl(num_classes=10**400)

    def test_invalid_agg_raises(self):
        """Invalid agg raises ValueError."""
        with pytest.raises(ValueError, match="agg must be one of"):
            HeatmapControl(agg="invalid")

    def test_invalid_num_classes_raises_too_low(self):
        """num_classes below 2 raises ValueError."""
        with pytest.raises(
            ValueError, match="num_classes must be an int between 2 and 9"
        ):
            HeatmapControl(num_classes=1)

    def test_invalid_num_classes_raises_too_high(self):
        """num_classes above 9 raises ValueError."""
        with pytest.raises(
            ValueError, match="num_classes must be an int between 2 and 9"
        ):
            HeatmapControl(num_classes=10)

    def test_invalid_num_classes_raises_not_int(self):
        """Non-int num_classes raises ValueError."""
        with pytest.raises(
            ValueError, match="num_classes must be an int between 2 and 9"
        ):
            HeatmapControl(num_classes=6.5)

    def test_invalid_fill_opacity_raises(self):
        """Opacity outside 0.0-1.0 raises ValueError."""
        with pytest.raises(
            ValueError, match="fill_opacity must be a number between 0.0 and 1.0"
        ):
            HeatmapControl(fill_opacity=1.5)

    def test_invalid_border_opacity_raises(self):
        with pytest.raises(
            ValueError, match="border_opacity must be a number between 0.0 and 1.0"
        ):
            HeatmapControl(border_opacity=-0.1)

    def test_negative_border_weight_raises(self):
        with pytest.raises(ValueError, match="border_weight must be a number >= 0.0"):
            HeatmapControl(border_weight=-1.0)

    def test_zero_label_size_raises(self):
        with pytest.raises(ValueError, match="label_size must be a positive int"):
            HeatmapControl(label_size=0)

    def test_declared_folder_serializes(self):
        """A folder declaration reaches CONFIG for the JS registration path."""
        html = render_control(HeatmapControl(folder="数据分析"))
        assert_config_value(html, "folder", "数据分析")

    def test_declared_folder_defaults_to_null(self):
        """No declaration serializes as null (root layer), never a fake name."""
        html = render_control(HeatmapControl())
        assert_config_value(html, "folder", None)

    def test_declared_folder_normalizes_whitespace(self):
        """A padded declaration normalises (trim + internal-whitespace fold)."""
        html = render_control(HeatmapControl(folder="  数据分析  "))
        assert_config_value(html, "folder", "数据分析")

    def test_invalid_folder_warns_and_stays_none(self):
        """A non-string folder warns once and stays None (root layer)."""
        ctrl = HeatmapControl(folder=123)  # type: ignore[arg-type]
        assert ctrl.folder is None
        assert ctrl._build_config()["folder"] is None
