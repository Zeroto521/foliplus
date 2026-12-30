"""The icon / marker face declaration readers
(foliplus.control.LayerControl._face).

The shared normalizer owns the spelling rule and the per-value shape; this
reader owns the layer channel: it reads the face off one layer's
`foliplus={...}` namespace and warns once, the same single read point the
other declared* readers use.
"""

from __future__ import annotations

import json
import re
import warnings

import folium
import pytest
from conftest import feature_collection

from foliplus import LayerControl
from foliplus.control.LayerControl._face import (
    declared_icon,
    declared_marker,
)


def _render(*layers: folium.Layer) -> str:
    m = folium.Map(location=[26.08, 119.30], zoom_start=12)
    for layer in layers:
        layer.add_to(m)
    LayerControl().add_to(m)
    return m.get_root().render()


def _declared_namespace(html: str) -> dict:
    match = re.search(r"[\'\"]?foliplus[\'\"]?\s*:\s*\{", html)
    if match is None:
        raise AssertionError("foliplus namespace not found in the rendered HTML")
    start = match.end() - 1
    depth = 0
    for index in range(start, len(html)):
        char = html[index]
        if char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                block = html[start : index + 1]
                return json.loads(re.sub(r",(\s*[}\]])", r"\1", block))
    raise AssertionError("unterminated foliplus namespace in rendered HTML")


def _geo(name: str = "Declared", **options: object) -> folium.GeoJson:
    return folium.GeoJson(feature_collection(), name=name, **options)


def test_declared_icon_is_read() -> None:
    layer = _geo(name="IconA", foliplus={"icon": {"glyph": "star", "color": "#FF0000"}})
    assert declared_icon(layer, "IconA") == {"glyph": "star", "color": "#ff0000"}


def test_the_alpha_spelling_is_read() -> None:
    layer = _geo(name="IconB", foliplus={"icon": {"color_opacity": 60}})
    assert declared_icon(layer, "IconB") == {"color_opacity": 60}


def test_an_undeclared_icon_is_none() -> None:
    assert declared_icon(_geo(name="IconC"), "IconC") is None
    assert declared_icon(_geo(name="IconD", foliplus={}), "IconD") is None


def test_a_non_mapping_icon_is_none_and_warns() -> None:
    with pytest.warns(UserWarning, match="expected a mapping") as record:
        assert (
            declared_icon(_geo(name="IconE", foliplus={"icon": "red"}), "IconE") is None
        )
    # The face reader owns this warning: the namespace gate only reports the
    # namespace, so one mistake is reported exactly once.
    assert len(record) == 1, [str(w.message) for w in record]


def test_an_unknown_icon_sub_key_warns_with_the_layer_name() -> None:
    layer = _geo(name="IconF", foliplus={"icon": {"glyph": "star", "colour": "#fff"}})
    # The message must NAME the layer: a warning that only says "unknown
    # sub-key" leaves the author grepping every layer in the map.
    with pytest.warns(
        UserWarning, match=r"layer 'IconF'.*unknown icon sub-key 'colour'"
    ):
        assert declared_icon(layer, "IconF") == {"glyph": "star"}


def test_declared_marker_is_read() -> None:
    layer = _geo(name="MarkerA", foliplus={"marker": {"color_opacity": 40}})
    assert declared_marker(layer, "MarkerA") == {"color_opacity": 40}


def test_an_unknown_marker_sub_key_warns() -> None:
    layer = _geo(name="MarkerB", foliplus={"marker": {"glyph": "star"}})
    with pytest.warns(UserWarning, match="unknown marker sub-key 'glyph'"):
        assert declared_marker(layer, "MarkerB") == {}


def test_the_declaration_reaches_the_rendered_layer_options() -> None:
    # The live Python object (what the Python declaration reader sees) always
    # keeps the author's snake spelling. The rendered wire is VERSION-DEPENDENT:
    # folium 0.16+ recursively camelizes the nested dict keys (`colorOpacity`),
    # 0.15.x keeps them snake (`color_opacity`) — so the JS panel reader must
    # accept both. This test pins that the wire carries the alpha under exactly
    # one of the two spellings, never a third and never both.
    layer = _geo(
        name="IconG",
        foliplus={"icon": {"glyph": "star", "color": "#00ff00", "color_opacity": 30}},
    )
    assert layer.options["foliplus"] == {
        "icon": {"glyph": "star", "color": "#00ff00", "color_opacity": 30},
    }
    icon = _declared_namespace(_render(layer))["icon"]
    assert icon["glyph"] == "star"
    assert icon["color"] == "#00ff00"
    snake = icon.get("color_opacity")
    camel = icon.get("colorOpacity")
    assert (snake is None) != (camel is None), f"the wire icon face is {icon!r}"
    assert (snake if snake is not None else camel) == 30


def test_two_layers_with_the_same_bad_sub_key_each_warn() -> None:
    # The warn-once dedupe is per (layer, face, key), never process-wide: two
    # authors' layers carrying the same typo are two authoring errors, and a
    # process-wide set would hide the second one behind the first.
    first = _geo(name="DedupeA", foliplus={"icon": {"colour": "#fff"}})
    second = _geo(name="DedupeB", foliplus={"icon": {"colour": "#fff"}})
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        declared_icon(first, "DedupeA")
        declared_icon(second, "DedupeB")
    notes = [
        str(warning.message)
        for warning in caught
        if "unknown icon sub-key 'colour'" in str(warning.message)
    ]
    assert len(notes) == 2
    assert "layer 'DedupeA'" in notes[0]
    assert "layer 'DedupeB'" in notes[1]


def test_one_layer_read_twice_warns_once() -> None:
    layer = _geo(name="DedupeC", foliplus={"icon": {"colour": "#fff"}})
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        declared_icon(layer, "DedupeC")
        declared_icon(layer, "DedupeC")
    notes = [
        str(warning.message)
        for warning in caught
        if "unknown icon sub-key 'colour'" in str(warning.message)
    ]
    assert len(notes) == 1
