"""Split of test__fill_author.py by dimension."""

from __future__ import annotations

import importlib
import json
from typing import get_args

import folium
from conftest import (
    _js,
    feature_collection,
    panel_ready,
)

from foliplus._config_schema import FieldSpec
from foliplus.control.LayerControl._spec import LAYER_DATA_FIELDS

from ..helper import _ARM, _collection, _conf, _geo, _linear, _meta, _render, _stepped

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


def test_single_color_layer_is_not_per_feature():
    meta = _meta(_geo(["#0d0887", "#0d0887"]))

    assert meta["per_feature"] is False
    assert meta["distinct"] == 1
    assert "scale" not in meta


def test_json_string_data_is_parsed():
    data = json.dumps(_collection(["#0d0887", "#f0f921"]))
    meta = _meta(folium.GeoJson(data))

    assert meta["per_feature"] is True


def test_invalid_json_string_is_ignored():
    layer = _geo(["#0d0887", "#f0f921"])
    # folium parses the data at construction, so the broken payload has to be
    # injected afterwards — the control's own read is what must degrade.
    layer.data = "{not json"
    assert _conf(_render(layer))["data"][0].get("fill_author") is None


def test_missing_features_list_is_ignored():
    layer = folium.GeoJson(feature_collection())
    assert _conf(_render(layer))["data"][0].get("fill_author") is None


def test_feature_without_properties_is_skipped():
    layer = _geo(["#0d0887", "#f0f921"])
    layer.data["features"].insert(0, None)
    meta = _meta(layer)

    assert meta["distinct"] == 2


def test_a_caption_sample_skips_features_without_the_value():
    scale = _linear()
    values = [10.0, 40.0, 90.0]
    colors = [str(scale(value))[:7] for value in values]
    layer = _geo(colors, values=values)
    # A feature missing the caption's property contributes no sample: the
    # agreement is measured on the features that do carry a value.
    del layer.data["features"][1]["properties"]["score"]
    meta = _meta(layer, scale)

    assert meta["scale"]["column"] == "score"


def test_scale_payload_without_a_column_omits_it():
    scale = _linear()

    scale_payload, stops = _layer_control_mod.scale_payload(scale, None)

    assert "column" not in scale_payload
    assert len(stops) == 64


def test_a_missing_value_in_the_first_feature_does_not_drop_the_scale():
    scale = _linear()
    values = [float("nan"), 40.0, 90.0]
    colors = ["lightgrey", *(str(scale(value))[:7] for value in values[1:])]
    # missing_kwds paints the NaN feature, so the sample opens on a row the
    # scale cannot sample. The caption still names the layer's column: one
    # missing value must not cost the whole layer its scale (it did before the
    # caption check looked past the first sampled row).
    meta = _meta(_geo(colors, values=values), scale)

    assert meta["scale"]["kind"] == "continuous"
    assert meta["scale"]["column"] == "score"
    assert len(meta["stops"]) == 64


def _declared_scale_keys() -> set[str]:
    """The ``fill_author.scale`` keys ``LAYER_DATA_FIELDS`` declares."""
    field_spec = get_args(LAYER_DATA_FIELDS["data"])[1]
    assert isinstance(field_spec, FieldSpec)
    scale_shape = field_spec.shape[0]["fill_author"][0]["scale"][0]
    return set(scale_shape)


def test_stepped_scale_payload_keys_are_all_declared():
    """Every key the stepped scale emits is declared in the LayerData shape."""
    scale = _stepped()
    values = (10.0, 30.0, 60.0, 90.0)
    colors = [str(scale(value))[:7] for value in values]
    meta = _meta(_geo(colors, values=list(values)), scale)

    assert meta["scale"]["kind"] == "stepped"
    assert "breaks" in meta["scale"]
    assert set(meta["scale"]) <= _declared_scale_keys()


def test_continuous_fallback_payload_keys_are_all_declared():
    """The discovery-order fallback emits ``ordered``, declared in the shape."""
    colors = [f"#{index:02x}0000" for index in range(10)]
    meta = _meta(_geo(colors))

    assert meta["scale"] == {"kind": "continuous", "ordered": False}
    assert {"ordered", "breaks"} <= _declared_scale_keys()
    assert set(meta["scale"]) <= _declared_scale_keys()
