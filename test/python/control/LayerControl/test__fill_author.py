"""Split of test__fill_author.py by dimension."""

from __future__ import annotations

import importlib

import folium

from foliplus import LayerControl

from .helper import _conf, _geo, _linear, _render

_scale_mod = importlib.import_module("foliplus.control.LayerControl._fill_author.scale")

_colormap_mod = importlib.import_module(
    "foliplus.control.LayerControl._fill_author.colormap"
)

_payload_mod = importlib.import_module(
    "foliplus.control.LayerControl._fill_author.payload"
)


def test_scale_controls_are_reachable_through_a_feature_group():
    # A control attached to a FeatureGroup sits one level below the map; the
    # scale walk must climb, or the declaration is silently lost.
    scale = _linear()
    values = [10.0, 40.0, 90.0]
    layer = _geo([str(scale(value))[:7] for value in values], values=values)

    m = folium.Map(location=[26.08, 119.30], zoom_start=12)
    scale.add_to(m)  # type: ignore[attr-defined]
    group = folium.FeatureGroup(name="group")
    layer.add_to(group)
    control = LayerControl()
    group.add_child(control)
    m.add_child(group)
    html = m.get_root().render()
    entry = _conf(html)["data"][0]

    assert entry["fill_author"]["scale"]["column"] == "score"


def test_scale_does_not_read_a_map_it_is_not_attached_to():
    scale = _linear()
    values = [10.0, 40.0, 90.0]
    colors = [str(scale(value))[:7] for value in values]
    layer = _geo(colors, values=values)
    # The scale lives on another map entirely: nothing may pair.
    other = folium.Map()
    scale.add_to(other)  # type: ignore[attr-defined]
    html = _render(layer)
    entry = _conf(html)["data"][0]

    assert "scale" not in entry["fill_author"]
