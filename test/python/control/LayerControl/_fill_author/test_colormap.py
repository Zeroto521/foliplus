"""Split of test__fill_author.py by dimension."""

from __future__ import annotations

import importlib

import pytest
from conftest import (
    _js,
    panel_ready,
)

from ..helper import _ARM

_layer_control_mod = importlib.import_module(
    "foliplus.control.LayerControl._fill_author"
)

_scale_mod = importlib.import_module("foliplus.control.LayerControl._fill_author.scale")

_colormap_mod = importlib.import_module(
    "foliplus.control.LayerControl._fill_author.colormap"
)

_payload_mod = importlib.import_module(
    "foliplus.control.LayerControl._fill_author.payload"
)


def _open_author_style_panel(page):
    """Open the row's style drawer: the more menu, then the style entry."""
    page.evaluate(_js("LayerControl/open_panel"))
    opened = page.evaluate(_ARM)
    assert opened["ok"], f"style panel did not open: {opened}"
    page.wait_for_selector(".foliplus-layer-style-panel", state="visible", timeout=5000)


def _open_declared_style_panel(page) -> None:
    page.evaluate(_js("LayerControl/open_panel"))
    page.wait_for_selector(
        ".foliplus-layer-ctrl.foliplus-is-expanded",
        state="attached",
        timeout=5000,
    )
    panel_ready(page)
    opened = page.evaluate(_ARM)
    assert opened["ok"], f"style panel did not open: {opened}"
    page.wait_for_selector(".foliplus-layer-style-panel", state="visible", timeout=5000)


def test_numeric_values_cover_booleans_numpy_integers_and_nan():
    np = pytest.importorskip("numpy")
    numeric = _layer_control_mod.numeric_value

    assert numeric(True) is None
    assert numeric(np.int64(7)) == 7.0
    assert numeric(float("nan")) is None
    assert numeric("7") is None


def test_color_helpers_degrade_on_bad_input():
    module = _layer_control_mod

    assert module.rgb("#12") is None
    assert module.rgb("not-a-color") is None
    # A non-sequence and a channel that is not a float both yield no color
    # instead of raising inside a render.
    assert module.rgba_hex(5) is None
    assert module.rgba_hex("not-a-color") is None
    assert module.rgba_hex([1.0, 2.0]) is None


def test_palette_hex_reads_hex_strings_and_stops():
    module = _layer_control_mod

    assert module.palette_hex("#abc") == "#aabbcc"
    assert module.palette_hex("#AABBCCFF") == "#aabbcc"
    assert module.palette_hex("nope") is None
    assert module.palette_hex((0.0, 0.0, 1.0, 1.0)) == "#0000ff"


def test_author_rows_skips_malformed_and_uncolored_features():
    features = [
        None,
        {"properties": {}},
        *[{"properties": {"__folium_color": "#0d0887"}} for _ in range(20)],
    ]

    rows = _layer_control_mod.author_rows(features)

    assert len(rows) == _layer_control_mod.FILL_AUTHOR_SAMPLE
    assert all(color == "#0d0887" for _, color in rows)


def test_rgb_reads_short_hex_and_rejects_broken_hex():
    module = _layer_control_mod

    assert module.rgb("#abc") == (170, 187, 204)
    assert module.rgb("#zzzzzz") is None
    assert module.rgb("#12345") is None
    assert module.same_color("nope", "#0d0887") is False


def test_colormap_sample_returns_none_for_a_broken_scale():
    # A scale that raises on call yields no sample instead of a failed render.
    assert _layer_control_mod.colormap_sample(object(), 1.0) is None


def test_continuous_stops_falls_back_to_interpolation_without_a_palette():
    class Scale:
        index = [0.0, 50.0, 100.0]

        def __call__(self, value: float) -> str:
            if value == 50:
                raise ValueError("no sample")
            return "#0d0887ff" if value < 50 else "#f0f921ff"

    # The middle sample fails: the fallback drops that stop and keeps the rest.
    assert _layer_control_mod.continuous_stops(Scale()) == ["#0d0887", "#f0f921"]
