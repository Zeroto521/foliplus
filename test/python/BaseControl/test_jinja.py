"""Verify JS files contain valid Jinja2 template tags and render correctly."""

from __future__ import annotations

import re
import sys
from pathlib import Path
from textwrap import dedent
from unittest.mock import patch

import folium
import pytest
from conftest import render
from jinja2 import Environment
from jinja2 import Template as JinjaTemplate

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
from foliplus.BaseControl import (
    _build_component_template,
    _load_asset,
    control_assets,
)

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

    @pytest.fixture
    def template_sources(self) -> dict[str, str]:
        """Build template source strings for all controls."""
        sources = {}
        for name in _CONTROLS:
            js_artifact, css_artifact = control_assets(name)
            js = _load_asset(js_artifact)
            css = _load_asset(css_artifact)
            sources[name] = dedent(f"""
    {{% macro html(this, kwargs) %}}
    <style>
    {css}
    </style>
    {{% endmacro %}}

    {{% macro script(this, kwargs) %}}
    (() => {{
    const map = {{{{ this._parent.get_name() }}}};
    const CONFIG = {{{{ this._config_block | safe }}}};
    {js}
    }})();
    {{% endmacro %}}
""")
        return sources

    def test_no_broken_jinja_tags(self, template_sources: dict[str, str]):
        broken = [
            (r"\{ \{", "{{"),
            (r"\{% -", "{%-"),
            (r"% \}", "%}"),
            (r"\{ %", "{%"),
        ]
        errors = []
        for name, source in template_sources.items():
            for pattern, correct in broken:
                if re.search(pattern, source):
                    errors.append(
                        f"Broken Jinja2 tag matching '{pattern}' in {name}. "
                        f"Should be '{correct}'."
                    )
        if errors:
            pytest.fail("\n".join(errors))

    def test_brace_balance(self, template_sources: dict[str, str]):
        errors = []
        for name, source in template_sources.items():
            opens = source.count("{")
            closes = source.count("}")
            if opens != closes:
                errors.append(
                    f"{name}: {{ {opens} vs }} {closes} (diff={opens - closes})"
                )
        if errors:
            pytest.fail("Brace imbalance:\n" + "\n".join(errors))

    def test_real_template_source_is_valid_jinja(self):
        """Validate the template production compiles, not a hand-copied stand-in.

        ``template_sources`` above rebuilds the Jinja shape by interpolating the
        bundled JS/CSS into this file's own string. A change to the real builder
        in ``_asset.py`` would leave that fixture checking a different template.
        Capture the source Jinja actually receives for every control and parse
        it with Jinja, so a broken delimiter or unbalanced brace in the
        production template fails here instead of at render time.
        """
        module = sys.modules[_build_component_template.__module__]
        for name in _CONTROLS:
            captured: list[str] = []

            def capture(source: str, *args, **kwargs):
                captured.append(source)
                return JinjaTemplate(source, *args, **kwargs)

            with patch.object(module, "Template", capture):
                module._build_component_template_cached.cache_clear()
                _build_component_template(name)
            assert captured, f"{name}: Jinja never compiled a template source"
            source = captured[-1]
            # Parse the real source rather than counting braces in a copy.
            try:
                Environment().parse(source)
            except Exception as exc:
                pytest.fail(f"{name}: production template is not valid Jinja: {exc}")
            assert source.count("{") == source.count("}"), (
                f"{name}: production template source has unbalanced braces"
            )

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
        assert "SearchControl.coord_placeholder" in html
        assert '"zh"' in html
        # The translated value, not just its key: a partial locale table that
        # ships the key but drops the message must fail this assertion.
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
