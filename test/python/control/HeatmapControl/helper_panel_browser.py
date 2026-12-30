"""Shared page fixtures for HeatmapControl panel browser tests."""

from __future__ import annotations

import json
from pathlib import Path

import folium
from conftest import (
    _js,
    feature_collection,
    inject_fullscreen_stub,
    load_geojson,
    make_browser_page,
    point_feature,
    snippet,
)

from foliplus import FullscreenControl, HeatmapControl, LayerControl


def _method_labels() -> tuple[str, str]:
    """The method row label for each built-in language, read from the
    common locale table (single source — never pin the string twice)."""
    base = Path(__file__).resolve().parents[4] / "foliplus" / "locale"
    en = json.loads((base / "common.en.json").read_text(encoding="utf-8"))
    zh = json.loads((base / "common.zh.json").read_text(encoding="utf-8"))
    return en["foliplus.classification_method"], zh["foliplus.classification_method"]


def _stub_native_fullscreen(html: str) -> str:
    """Disable the Fullscreen API before the page scripts run, so
    FullscreenControl takes its pseudo-fullscreen fallback."""
    return inject_fullscreen_stub(html)


def _dropdown_make_page(browser, tmp_path, *, pseudo: bool = False):
    m = folium.Map(location=[26.08, 119.30], zoom_start=12)
    for i, (lat, lng) in enumerate([(26.08, 119.30), (26.09, 119.31), (26.07, 119.29)]):
        fg = folium.FeatureGroup(name=f"Points {i}", show=True)
        features = feature_collection(point_feature(lng, lat, {"val": lat}))
        folium.GeoJson(json.dumps(features)).add_to(fg)
        fg.add_to(m)
    LayerControl().add_to(m)
    HeatmapControl().add_to(m)
    FullscreenControl(is_self_hidden=True, is_others_hidden=False).add_to(m)
    html = m.get_root().render()
    if pseudo:
        html = _stub_native_fullscreen(html)
    return make_browser_page(
        browser,
        tmp_path,
        html,
        "heatmap_dropdown_pseudo" if pseudo else "heatmap_dropdown",
    )


def _hexbin_panel_ready(page) -> None:
    """Expand the panel and put it in the aggregation state the user reported:
    one layer selected, numeric aggregation, so all five controls are visible."""
    page.wait_for_selector(".foliplus-heatmap-ctrl", state="attached", timeout=10000)
    page.evaluate(_js("HeatmapControl/click_toggle_button"))
    page.wait_for_selector(
        ".foliplus-heatmap-ctrl.foliplus-is-expanded", state="attached"
    )
    page.evaluate(snippet("HeatmapControl/panel_ready_watch"))
    page.wait_for_timeout(400)
    page.evaluate(snippet("HeatmapControl/panel_set_agg_sum"))
    page.wait_for_timeout(400)


def _polygon_layer() -> folium.GeoJson:
    """Overlay layer with a numeric property, for the style drawer ramp mode."""
    return folium.GeoJson(
        json.dumps(load_geojson("common", "polygons_fuzhou_3offset")),
        name="Polygon data",
    )


def _points_group() -> folium.FeatureGroup:
    """One point layer, so the heatmap auto-selects it and opens its config."""
    fg = folium.FeatureGroup(name="Points", show=True)
    folium.GeoJson(json.dumps(load_geojson("common", "points_fuzhou_3offset"))).add_to(
        fg
    )
    return fg


def _centre(page, selector: str) -> dict:
    return page.evaluate(_js("platform/read_element_centre"), selector)


def _outside_press_make_page(browser, tmp_path):
    m = folium.Map(location=[26.08, 119.30], zoom_start=12)
    _polygon_layer().add_to(m)
    _points_group().add_to(m)
    LayerControl(position="topright").add_to(m)
    HeatmapControl(position="bottomleft").add_to(m)
    return make_browser_page(
        browser, tmp_path, m.get_root().render(), "picker_outside_press"
    )


def _make_geometry_page(browser, tmp_path):
    m = folium.Map(location=[26.08, 119.30], zoom_start=12)
    for i, (lat, lng) in enumerate([(26.08, 119.30), (26.09, 119.31), (26.07, 119.29)]):
        fg = folium.FeatureGroup(name=f"Points {i}", show=True)
        features = feature_collection(point_feature(lng, lat, {"val": lat}))
        folium.GeoJson(json.dumps(features)).add_to(fg)
        fg.add_to(m)
    LayerControl().add_to(m)
    HeatmapControl().add_to(m)
    return make_browser_page(
        browser, tmp_path, m.get_root().render(), "heatmap_classes_row_geometry"
    )
