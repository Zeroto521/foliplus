"""Browser tests for the one-instance-per-map owner policy (double IIFE).

Every Python control instance renders its own IIFE around the component
bundle, so two HeatmapControls on one map are two module evaluations sharing
one Leaflet map and one ``window.foliplus`` runtime. That is exactly the
multi-owner shape the policy must refuse: the second instance is rejected in
``BaseControl.onAdd`` before it builds DOM, a manager or a persistence record,
and the user gets the common hint. After the first instance is removed, the
namespace is released and the second instance must mount for real.
"""

from __future__ import annotations

import json
import re

import folium
from conftest import (
    _js,
    feature_collection,
    heatmap_ready,
    make_browser_page,
    point_feature,
    use_page,
)

from foliplus import HeatmapControl, LayerControl
from foliplus.locale import _LOCALE_DIR

from .helper import _stub_html

# The expected hint is read from the locale table, never re-typed here.
_SINGLE_CONTROL_HINT = json.loads(
    (_LOCALE_DIR / "common.en.json").read_text(encoding="utf-8")
)["foliplus.single_control"]

# Errors that would mean the second instance got past the owner gate and
# collided in the kernel/DOM instead of being refused. Kept beside the plain
# "no errors" assertion: the blacklist names the failure mode even if a future
# change downgrades it from an exception to a warning.
_FORBIDDEN_ERRORS = (
    "multi-owner",
    "codec conflict",
    "already has a mounted instance",
)


def _expose_all_ctrls(html: str) -> str:
    """Expose every ``<var>.addTo(map);`` control as ``window.__allCtrls``.

    The rendered entry statements are matched at line start, then a tail script
    filters by ``CONFIG.name`` so the test does not depend on bundle order or on
    LayerControl's entry shape: only real HeatmapControl instances end up in
    ``window.__heatmapCtrls`` (the first one stays ``window.__heatmapCtrl`` for
    the existing probes). The replacement count is only a lower bound; the
    filtered-length assertion is the real non-vacuity check.
    """

    def expose(match: re.Match[str]) -> str:
        indent, var = match.group(1), match.group(2)
        return (
            f"{indent}window.__allCtrls = window.__allCtrls || []; "
            f"window.__allCtrls.push({var}); {var}.addTo(map);"
        )

    html, replaced = re.subn(r"(?m)^(\s*)([A-Za-z0-9_$]+)\.addTo\(map\);", expose, html)
    assert replaced >= 2, (
        f"expected at least two control addTo statements, replaced {replaced}: "
        "the entry shape changed, update this injection"
    )
    tail = (
        "<script>window.__heatmapCtrls = (window.__allCtrls || []).filter("
        'c => c && c.config && c.config.name === "HeatmapControl"); '
        "window.__heatmapCtrl = window.__heatmapCtrls[0];</script>"
    )
    return html.replace("</html>", f"{tail}</html>")


def _make_multiplicity_page(browser, tmp_path):
    """Minimal double-IIFE fixture: map + point layer + LayerControl + 2 Heatmaps."""
    m = folium.Map(location=[26.08, 119.30], zoom_start=12)
    fg = folium.FeatureGroup(name="Points", show=True)
    folium.GeoJson(
        json.dumps(feature_collection(point_feature(119.30, 26.08, {"val": 26.08})))
    ).add_to(fg)
    fg.add_to(m)
    # LayerControl registers the point layer with the LayerAPI the Heatmap scan
    # reads; without it the stub exists but the layer is not registered.
    LayerControl().add_to(m)
    HeatmapControl().add_to(m)
    HeatmapControl().add_to(m)

    html = _stub_html(m.get_root().render())
    html = _expose_all_ctrls(html)
    page, errors = make_browser_page(
        browser,
        tmp_path,
        html,
        "heatmap-multiplicity",
        # Installed before the page's scripts: the hint is inserted (and may
        # auto-dismiss 2.5 s later) while the second IIFE runs.
        prelude=_js("_probe/hint_probe"),
        page_options={"locale": "en-US"},
        page_errors=True,
    )
    page.wait_for_selector(".foliplus-heatmap-ctrl", state="attached", timeout=10000)
    heatmap_ready(page, timeout=10000)
    return page, errors


class TestHeatmapMultiplicityBrowser:
    """One HeatmapControl mounts; a second is refused and can mount later."""

    def test_second_instance_is_refused_before_it_builds(self, browser, tmp_path):
        with use_page(_make_multiplicity_page, browser, tmp_path) as (
            page,
            errors,
        ):
            states = page.evaluate(_js("HeatmapControl/read_mount_state"))
            assert len(states) == 2, states
            first, second = states
            assert first["hasManager"] is True, first
            assert first["refused"] is False, first
            assert first["hidden"] is False, first
            assert first["mountedClass"] is True, first
            assert first["childCount"] > 0, first
            # No half mount: no manager, no panel root, no class, inert hidden
            # container with no children.
            assert second == {
                "hasManager": False,
                "refused": True,
                "hidden": True,
                "childCount": 0,
                "mountedClass": False,
            }, second
            assert page.locator(".foliplus-heatmap-ctrl").count() == 1
            hint_log = page.evaluate(_js("_probe/hint_log"))
            assert _SINGLE_CONTROL_HINT in hint_log, hint_log
            assert not errors, f"JS errors: {errors}"
            for forbidden in _FORBIDDEN_ERRORS:
                assert not any(forbidden in error for error in errors), errors

    def test_first_instance_still_works(self, browser, tmp_path):
        with use_page(_make_multiplicity_page, browser, tmp_path) as (
            page,
            errors,
        ):
            page.evaluate(_js("HeatmapControl/click_toggle_button"))
            page.wait_for_selector(
                ".foliplus-heatmap-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=10000,
            )
            heatmap_ready(page, timeout=10000)
            assert page.evaluate(_js("HeatmapControl/read_layer_option_count")) >= 2
            options = page.evaluate(_js("HeatmapControl/read_layer_options"))
            assert options, "no real layer option in the heatmap dropdown"
            page.evaluate(_js("HeatmapControl/select_layer"), options[0])
            page.wait_for_function(
                _js("HeatmapControl/read_manager_cached_features_set")
            )
            assert page.evaluate(_js("HeatmapControl/read_canvas_display_visible"))
            assert not errors, f"JS errors: {errors}"

    def test_refused_instance_mounts_after_the_first_is_removed(
        self, browser, tmp_path
    ):
        with use_page(_make_multiplicity_page, browser, tmp_path) as (
            page,
            errors,
        ):
            state = page.evaluate(_js("HeatmapControl/release_first_and_readd_second"))
            assert state["before"] == 1, state
            assert state["afterRemove"] == 0, state
            assert state["afterReadd"] == 1, state
            assert state["hasManager"] is True, state
            assert state["refused"] is False, state
            heatmap_ready(page, timeout=10000)
            assert not errors, f"JS errors: {errors}"


def test_two_controls_render_two_iifes():
    """The fixture is two bundle evaluations, not one shared module.

    Non-browser: it only counts the rendered wrapper. If this drops to one, the
    refusal test above stops proving anything about a second IIFE.
    """
    m = folium.Map(location=[26.08, 119.30], zoom_start=12)
    HeatmapControl().add_to(m)
    HeatmapControl().add_to(m)
    html = m.get_root().render()
    assert len(re.findall(r"\(\(\) => \{\s*const map = ", html)) == 2
    assert html.count('CONFIG = {"name": "HeatmapControl"') == 2
