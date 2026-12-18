"""Browser tests: the layer list's registry-level contract.

The list is a read-only view over the registry: unregister removes a layer,
direct array mutation throws, dynamic registration inserts one item instead of
rebuilding the list, and toggling stays inside its latency budget. The leak
probe is the control group for the listener-drift gate.
"""

from __future__ import annotations

import folium
from conftest import _js, leaflet_path, panel_ready, use_page

from ..helper_browser import LayerControlBrowserBase


class TestListBrowser(LayerControlBrowserBase):
    def test_probe_leak_listener_control_group_grows(self, browser, tmp_path):
        """A single bare map.on() must register as a +1 in the listener sum.

        Control group for the drift gate above: if this control fails, the
        sumMapEvents measure is measuring nothing and the drift assertion
        in test_remove_readd_leaves_no_listener_residue has no teeth.
        """
        overlay = folium.FeatureGroup(name="Overlay A", overlay=True, show=True)
        with use_page(self._make_page, browser, tmp_path, overlay) as (page, errors):
            panel_ready(page)
            result = page.evaluate(_js("LayerControl/probe_leak_listener"))
            assert result["delta"] > 0, (
                f"Leak control group: expected a positive delta, got {result!r}"
            )
            assert not errors, f"JS errors: {errors}"

    def test_unregister_layer_in_browser(self, browser, tmp_path):
        """unregisterLayer removes a dynamically registered layer."""
        with use_page(self._make_page, browser, tmp_path) as (page, _):
            result = page.evaluate(
                _js("LayerControl/unregister_layer_flow"),
                {"line": leaflet_path("common", "line_fuzhou_diag")},
            )
            assert result is not None
            assert result["before"] is True
            assert result["after"] is False

    def test_layers_view_is_readonly(self, browser, tmp_path):
        """api.view().rows and api.layerIds are read-only views - direct mutation is blocked.

        External callers must go through LayerAPI (registerLayer/unregisterLayer
        etc.) so the registry index can never be bypassed or drift from the list.
        """
        with use_page(self._make_page, browser, tmp_path) as (page, _):
            result = page.evaluate(_js("LayerControl/layers_view_readonly"))
            assert result is not None, "LayerAPI not found"
            assert result["length"] > 0, "read length failed"
            assert result["firstId"], "read index failed"
            assert result["mapped"] == result["length"], "read map failed"
            assert result["pushThrew"] is True, "push should throw"
            assert result["spliceThrew"] is True, "splice should throw"
            assert result["assignThrew"] is True, "index assign should throw"
            assert result["shiftThrew"] is True, "shift should throw"
            assert result["idsPushThrew"] is True, "layerIds push should throw"
            assert result["idsSpliceThrew"] is True, "layerIds splice should throw"
            assert result["idsAssignThrew"] is True, "layerIds assign should throw"
            assert result["idsShiftThrew"] is True, "layerIds shift should throw"


class TestListPerformanceBrowser(LayerControlBrowserBase):
    def test_render_initial_list_incremental(self, browser, tmp_path):
        """registerLayer on an existing UI must not rebuild the whole list.

        renderInitialList currently wipes innerHTML and re-creates every item,
        which is O(n) per registration (O(n^2) for n registrations). A
        registered layer should insert a single DOM item instead.
        """
        with use_page(self._make_page, browser, tmp_path) as (page, _):
            result = page.evaluate(
                _js("LayerControl/render_initial_list_incremental"),
                {"line": leaflet_path("common", "line_fuzhou_diag")},
            )
            assert result is not None, "LayerAPI not found"
            # After the initial attachUI render (1 call), dynamic registrations
            # must not trigger additional full rebuilds.
            assert result["afterSecond"] <= 1, (
                f"registerLayer triggered full rebuilds: {result['afterSecond']}"
            )

    def test_toggle_performance(self, browser, tmp_path):
        """Layer toggle and toggle-all operations complete within 100ms."""
        overlay1 = folium.FeatureGroup(name="Overlay A", overlay=True, show=True)
        overlay2 = folium.FeatureGroup(name="Overlay B", overlay=True, show=True)
        with use_page(self._make_page, browser, tmp_path, overlay1, overlay2) as (
            page,
            _,
        ):
            page.evaluate(_js("LayerControl/open_panel"))
            page.wait_for_selector(
                ".foliplus-layer-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=5000,
            )
            page.wait_for_timeout(300)
            results = page.evaluate(_js("LayerControl/performance_toggle"))
            assert results is not None, "performance_toggle failed"
            for r in results:
                assert r["ms"] < 100, f"{r['op']} took {r['ms']}ms (threshold: 100ms)"

    def test_count_cache_baseline(self, browser, tmp_path):
        """Cached count reads beat forced re-walks across a 20x1k-leaf panel."""
        with use_page(self._make_page, browser, tmp_path, slug="countcache") as (
            page,
            errors,
        ):
            panel_ready(page)
            result = page.evaluate(_js("LayerControl/count_cache_baseline"))
            assert result is not None, "count_cache_baseline probe failed"
            assert "error" not in result, result.get("error", "probe error")
            # Both states must actually have counted all leaves.
            assert result["warmTotal"] == result["totalLeaves"]
            assert result["coldTotal"] == result["totalLeaves"]
            # A cache hit is an O(1) map read; a forced content-version bump
            # re-walks each 1000-leaf tree. The warm read must be an order of
            # magnitude cheaper. A speedup factor (not an absolute ms threshold)
            # makes this FAIL when the cache is disabled: both states then
            # re-walk 20k leaves and the ratio collapses to ~1.
            assert result["ratio"] >= 5, (
                f"count cache speedup {result['ratio']}x < 5x — "
                f"warm {result['warmMs']}ms vs cold {result['coldMs']}ms; "
                "cache not serving hits"
            )
            assert not errors, f"JS errors: {errors}"
        print("COUNT_CACHE_BASELINE", result)
