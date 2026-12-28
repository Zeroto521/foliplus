"""Shared helpers for LayerControl tests."""

from __future__ import annotations

import json
from pathlib import Path

import branca.colormap as branca_cm
import folium
from conftest import (
    _inject_layer_ctrl,
    _inject_window_map,
    _js,
    feature_collection,
    load_geojson,
    point_feature,
)
from folium import Element

from foliplus import LayerControl

_geo_mixed = load_geojson("LayerControl", "mixed")
# A single polygon with name/value properties: the style and filter
# panels need one geometry kind and at least one field, which the
# mixed-geometry, property-less fixture cannot provide.
_geo_zone = load_geojson("LayerControl", "polygon_zone_a")

_tiny_png = (
    "data:image/png;base64,"
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)

# The fill-author family's fixtures: the scores the author paints with and the
# declared layer the read-back tests drive. Every dimension suite of that family
# reads them from here instead of restating them.
_SCORES = [10.0, 11.0, 12.0, 13.0, 14.0, 15.0]

_DECLARED_NAME = "Facility Points"

_DECLARED_SCORES = [10, 20, 30, 40, 50, 60]

# The panel driver every family test opens the style drawer with.
_ARM = _js("LayerControl/fill_author_variant")


def _write_html(m: folium.Map, path) -> None:
    """Render *m* to *path*, exposing ``window.map`` and ``window.__layerCtrl``.

    Snippets run in ``page.evaluate`` and reach per-map state through
    ``window.map.foliplus``. ``use_raw_page`` does not apply the probe
    injection (only ``make_browser_page`` does), so both tags are placed here;
    the JS itself lives in ``test/js/browser/_probe`` and Python only wraps it
    in a tag. The map variable is declared by a script at the end of
    ``</body>``, so the assignment has to come after it -- appending to
    ``m.get_root().html`` lands inside ``</head>``, which is too early.
    """
    html = m.get_root().render()
    if "data-foliplus-map-var" not in html:
        html = _inject_window_map(html)
    # Browser probes that need controller-internal test support read
    # window.__layerCtrl; the public map.foliplus.LayerAPI is a narrow facade.
    # Unlike make_browser_page this helper renders raw pages, so the injection
    # has to happen here too - and it asserts instead of silently no-oping when
    # the page does instantiate LayerControl.
    if "new LayerControl(" in html:
        html = _inject_layer_ctrl(html)
        assert "window.__layerCtrl" in html, "LayerControl injection failed"
    path.write_text(html, encoding="utf-8")


def _expand_panel(m: folium.Map) -> None:
    """Expand the LayerControl panel on load.

    The panel ships collapsed, and the map's inline script (LayerControl's
    own IIFE) runs before ``DOMContentLoaded`` -- so the click has to be
    scheduled after it. Needed for reload tests: after a reload there is no
    interaction left in the test to expand it, and the rows are not rendered
    until the panel opens.
    """
    script = _js("LayerControl/expand_panel_on_load")
    m.get_root().html.add_child(Element(f"<script>{script}</script>"))


# -- Fill-author declaration fixtures -----------------------------------
def _collection(
    colors: list[str | None],
    *,
    column: str = "score",
    values: list[float] | None = None,
) -> dict:
    features: list[dict] = []
    for i, color in enumerate(colors):
        props: dict[str, object] = {
            column: float(i) if values is None else values[i],
        }
        if color is not None:
            props["__folium_color"] = color
        features.append(point_feature(119.30 + i * 0.01, 26.08, props))
    return feature_collection(*features)


def _geo(
    colors: list[str | None],
    *,
    column: str = "score",
    values: list[float] | None = None,
    style: bool = True,
    name: str = "Facility Points",
) -> folium.GeoJson:
    layer = folium.GeoJson(_collection(colors, column=column, values=values), name=name)
    if style:
        layer.style_function = lambda feature: {
            "fillColor": feature["properties"].get("__folium_color", "#3388ff"),
        }
    return layer


def _linear(
    colors: tuple[str, ...] = ("#0d0887", "#f0f921"),
    *,
    vmin: float = 0,
    vmax: float = 100,
    caption: str = "score",
) -> branca_cm.LinearColormap:
    """A continuous scale with the 256-point resolution explore produces."""
    base = branca_cm.LinearColormap(list(colors), vmin=vmin, vmax=vmax)
    # branca emits #rrggbbaa on call and only parses #rrggbb at construction.
    dense = [str(base(vmin + (vmax - vmin) * step / 255))[:7] for step in range(256)]
    return branca_cm.LinearColormap(dense, vmin=vmin, vmax=vmax, caption=caption)


def _stepped(
    colors: tuple[str, ...] = ("#440154", "#3b528b", "#21918c", "#fde725"),
    *,
    index: tuple[float, ...] = (0, 25, 50, 75, 100),
    caption: str = "score",
) -> branca_cm.StepColormap:
    return branca_cm.StepColormap(list(colors), index=list(index), caption=caption)


def _render(*layers: folium.Layer, scales: tuple[object, ...] = ()) -> str:
    # No tiles= default: CONF.data is in writing order (the contract), so the
    # auto-added basemap would be the first row and the declared layer the one
    # under test is data[0] only without it. These tests are about the
    # declared layer's fill-author record, not the basemap row.
    m = folium.Map(location=[26.08, 119.30], zoom_start=12, tiles=None)
    for scale in scales:
        scale.add_to(m)  # type: ignore[attr-defined]
    for layer in layers:
        layer.add_to(m)
    LayerControl().add_to(m)
    return m.get_root().render()


def _conf(html: str) -> dict:
    marker = "CONFIG = "
    start = html.index(marker) + len(marker)
    end = html.index(";", start)
    return json.loads(html[start:end])


def _meta(layer: folium.GeoJson, *scales: object) -> dict:
    html = _render(layer, scales=tuple(scales))
    return _conf(html)["data"][0]["fill_author"]


def _scale() -> branca_cm.LinearColormap:
    """A continuous scale with the 256-point resolution explore produces."""
    base = branca_cm.LinearColormap(["#0d0887", "#f0f921"], vmin=10, vmax=15)
    dense = [str(base(10 + 5 * step / 255))[:7] for step in range(256)]
    return branca_cm.LinearColormap(dense, vmin=10, vmax=15, caption="score")


def _layer(scale: branca_cm.LinearColormap) -> folium.GeoJson:
    colors = [str(scale(score))[:7] for score in _SCORES]
    data = load_geojson("common", "polygons_fuzhou_6offset")
    for i, (feat, color, score) in enumerate(
        zip(data["features"], colors, _SCORES, strict=True)
    ):
        feat["properties"] = {"__folium_color": color, "cat": f"c{i}", "score": score}
    return folium.GeoJson(
        json.dumps(data),
        name="Facility Points",
        style_function=lambda f: {
            "fillColor": f["properties"]["__folium_color"],
            "fillOpacity": 0.8,
            "color": "none",
        },
    )


def _declared_layer() -> folium.GeoJson:
    data = load_geojson("common", "polygons_fuzhou_6offset")
    for feat, score in zip(data["features"], _DECLARED_SCORES, strict=True):
        feat["properties"] = {"score": score}
    return folium.GeoJson(
        json.dumps(data),
        name=_DECLARED_NAME,
        style_function=lambda _feature: {
            "fillColor": "#808080",
            "fillOpacity": 0.8,
            "color": "none",
        },
        foliplus={
            "fill": {
                "field": "score",
                "scheme": "Reds",
                "method": "equal",
                "classes": 3,
            }
        },
    )


def _method_labels() -> tuple[str, str]:
    """The method row label for each built-in language, read from the locale
    table (single source — never pin the string twice)."""
    base = Path(__file__).resolve().parents[4] / "foliplus" / "locale"
    en = json.loads((base / "common.en.json").read_text(encoding="utf-8"))
    zh = json.loads((base / "common.zh.json").read_text(encoding="utf-8"))
    return en["foliplus.classification_method"], zh["foliplus.classification_method"]
