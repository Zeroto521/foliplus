"""Verify JS files contain valid Jinja2 template tags and render correctly."""

from __future__ import annotations

import sys
from unittest.mock import patch

import folium
import pytest
from conftest import render

from foliplus import (
    ExportControl,
    FullscreenControl,
    HeatmapControl,
    LayerControl,
    LocateControl,
    MeasureControl,
    ScaleControl,
    SearchControl,
)
from foliplus.base_control import _build_component_template

# All controls with their CONST.name value
_CONTROLS = {
    "ExportControl": ExportControl,
    "FullscreenControl": FullscreenControl,
    "HeatmapControl": HeatmapControl,
    "LayerControl": LayerControl,
    "LocateControl": LocateControl,
    "SearchControl": SearchControl,
    "MeasureControl": MeasureControl,
    "ScaleControl": ScaleControl,
}


class TestJinjaIntegrity:
    """Verify BaseControl templates contain valid Jinja2 template tags."""

    def test_real_template_source_is_valid_jinja(self):
        """Compile the template production compiles, not a hand-copied stand-in.

        The captured source is the one ``_asset.py`` hands to Jinja for each
        control; a broken delimiter or an unbalanced tag fails the compile here
        instead of at render time. There is deliberately no second, hand-built
        template copy: it would drift from the builder it claims to validate.
        """
        module = sys.modules[_build_component_template.__module__]
        env = module._TEMPLATE_ENV
        original = env.from_string
        for name in _CONTROLS:
            captured: list[str] = []

            def capture(source: str, *args, **kwargs):
                captured.append(source)
                return original(source, *args, **kwargs)

            with patch.object(env, "from_string", capture):
                module._build_component_template_cached.cache_clear()
                _build_component_template(name)
            assert captured, f"{name}: Jinja never compiled a template source"

    def test_all_components_render(self):
        m = folium.Map()
        components = [
            SearchControl(),
            LayerControl(),
            FullscreenControl(),
            ScaleControl(),
            MeasureControl(),
            HeatmapControl(),
            ExportControl(),
            LocateControl(),
        ]
        try:
            for comp in components:
                comp.add_to(m)
            m.get_root().render()
        except Exception as e:
            pytest.fail(f"Render failed: {e}")

    def test_locale_injection(self):
        m = folium.Map()
        SearchControl(locale="zh").add_to(m)
        html = render(m)
        # The translated value, not just the key or the locale code: a partial
        # locale table that ships the key but drops the message fails here.
        assert "请输入：经度,纬度" in html

    def test_all_components_render_with_zh(self):
        """All components must render without error with Chinese locale."""
        m = folium.Map()
        components = [
            SearchControl(locale="zh"),
            LayerControl(locale="zh"),
            FullscreenControl(locale="zh"),
            ScaleControl(locale="zh"),
            MeasureControl(locale="zh"),
            HeatmapControl(locale="zh"),
            ExportControl(locale="zh"),
            LocateControl(locale="zh"),
        ]
        try:
            for comp in components:
                comp.add_to(m)
            html = m.get_root().render()
        except Exception as e:
            pytest.fail(f"zh render failed: {e}")

        assert isinstance(html, str)
        assert len(html) > 0

    def test_const_name_consistency(self):
        """Each component's CONST.name matches its Python _name."""
        for expected_name, cls in _CONTROLS.items():
            instance = cls()
            assert instance._name == expected_name, (
                f"{cls.__name__}._name expected '{expected_name}', "
                f"got '{instance._name}'"
            )
