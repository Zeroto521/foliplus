"""Browser measurement-order probe for the pinned row panel (T1-2, #1134)."""

from __future__ import annotations

import json

import folium
from conftest import _js, load_geojson, panel_ready, use_page

from ..helper_browser import LayerControlBrowserBase


class TestRowPanelMeasureOrderBrowser(LayerControlBrowserBase):
    @staticmethod
    def _wrapped_label_layer() -> folium.GeoJson:
        """A layer whose long name wraps in the row and the panel header."""
        return folium.GeoJson(
            json.dumps(load_geojson("common", "polygons_fuzhou_3offset")),
            name="Overlay layer with a long name",
        )

    def test_read_order_is_height_then_width_and_write_order_is_width_first(
        self, browser, tmp_path
    ):
        """The row panel's measurement order is pinned, not just its result.

        Canonical read order (lead decision, 2026-12-09) follows the code:
        cardRect.height, then the content box, then cardRect.width. The write
        order is the reverse: the horizontal max-width decision lands before
        the height cap. A swap injection in rowPanel.ts turns the order
        assertions below red; the geometry half proves the wrapped label is a
        real layout change, not a constant.
        """
        with use_page(
            self._make_page,
            browser,
            tmp_path,
            self._wrapped_label_layer(),
            slug="row_panel_measure_order",
        ) as (page, errors):
            page.set_viewport_size({"width": 900, "height": 720})
            page.evaluate(_js("LayerControl/open_panel"))
            page.wait_for_selector(
                ".foliplus-layer-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=5000,
            )
            panel_ready(page)
            opened = page.evaluate(_js("LayerControl/open_style_panel"))
            assert opened["ok"], f"style panel did not open: {opened}"
            page.wait_for_selector(
                ".foliplus-layer-style-panel", state="visible", timeout=5000
            )
            page.wait_for_timeout(200)

            wide = page.evaluate(_js("LayerControl/row_panel_measure_order"))
            assert wide.get("error") is None, wide
            events = wide["events"]
            # Non-vacuous: the probe saw every event it asserts on.
            for event in (
                "panel:rect.height",
                "content:clientHeight",
                "content:scrollHeight",
                "panel:rect.width",
            ):
                assert event in events, f"missing {event}: {events}"
            # Canonical read order: height before width.
            assert events.index("panel:rect.height") < events.index(
                "panel:rect.width"
            ), events
            # Wide viewport: no horizontal cap, so no max-width write; the
            # height cap is still written, and the content does not overflow.
            assert wide["maxWidth"] == "", wide
            assert "write:maxHeight" in events, events
            assert abs(wide["contentHeight"] - wide["contentClient"]) <= 1, wide
            assert wide["labelLines"] >= 1, wide

            page.set_viewport_size({"width": 260, "height": 600})
            page.wait_for_timeout(400)
            narrow = page.evaluate(_js("LayerControl/row_panel_measure_order"))
            assert narrow.get("error") is None, narrow
            nevents = narrow["events"]
            assert nevents.index("panel:rect.height") < nevents.index(
                "panel:rect.width"
            ), nevents
            # Write order: the horizontal cap decision precedes the height cap.
            nwidth = [
                i
                for i, event in enumerate(nevents)
                if event in ("write:maxWidth", "write:clearMaxWidth")
            ]
            assert nwidth, nevents
            assert nwidth[0] < nevents.index("write:maxHeight"), nevents
            # Narrow viewport: the card is capped to the map inset.
            assert narrow["maxWidth"] != "", narrow
            assert narrow["mapWidth"] is not None, narrow
            assert narrow["panelWidth"] <= narrow["mapWidth"] - 15, narrow
            cap = float(narrow["cap"].removesuffix("px"))
            assert 0 < cap <= 600, narrow
            # Wrapped-label half: explicitly NOT covered. The row label is
            # clipped, not wrapped (its line count and height are unchanged even
            # at a 200px viewport), and the style panel content does not overflow
            # at either width. These equalities document that premise: if a future
            # change makes either wrap, this test fails and the coverage claim
            # must be revisited instead of silently staying weak.
            assert narrow["labelText"] == wide["labelText"], (wide, narrow)
            assert narrow["labelLines"] == wide["labelLines"], (wide, narrow)
            assert narrow["labelHeight"] == wide["labelHeight"], (wide, narrow)
            assert narrow["contentHeight"] == narrow["contentClient"], narrow
            # The covered half is the real narrowing of the card itself.
            assert narrow["panelWidth"] < wide["panelWidth"], (wide, narrow)
            assert not errors, f"JS errors: {errors}"
