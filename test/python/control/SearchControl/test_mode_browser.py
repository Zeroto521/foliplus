"""Mode-specific browser scenarios for SearchControl."""

from __future__ import annotations

import folium
from conftest import _js, make_browser_page, use_page

from foliplus import SearchControl
from foliplus.control.SearchControl import MODE_ADDR, MODE_COORD, MODE_LAYER


def _make_page(browser, tmp_path, **kwargs):
    m = folium.Map(location=[26.08, 119.30], zoom_start=12)
    SearchControl(**kwargs).add_to(m)
    html = m.get_root().render()
    page, errors = make_browser_page(browser, tmp_path, html, "search")
    page.wait_for_selector(".foliplus-search", state="attached", timeout=10000)
    return page, errors


def _expand(page):
    page.evaluate(_js("SearchControl/click_toggle_btn"))
    page.wait_for_selector(
        ".foliplus-search.foliplus-is-expanded", state="attached", timeout=5000
    )


class TestSearchModeIconsBrowser:
    """Each segmented button owns one icon and one pressed state."""

    def test_initial_mode_addr(self, browser, tmp_path):
        """Verify that mode='addr' renders the address-search UI on first open."""
        with use_page(_make_page, browser, tmp_path, mode="addr") as (page, errors):
            _expand(page)
            icons = page.evaluate(
                _js("SearchControl/read_mode_icons"),
                [MODE_COORD, MODE_ADDR, MODE_LAYER],
            )
            assert icons["coord"]["globe"], "coord button must use ICON_GLOBE"
            assert icons["addr"]["pin"], "addr button must use ICON_LOCATION_PIN"
            assert icons["layer"]["info"], "layer button must use ICON_INFO"
            assert [icons[k]["pressed"] for k in ("coord", "addr", "layer")] == [
                False,
                True,
                False,
            ]
            placeholder = page.evaluate(_js("SearchControl/read_input_placeholder"))
            assert "address" in placeholder.lower() or "地址" in placeholder, (
                f"Expected address placeholder, got: {placeholder}"
            )
            assert not errors, f"JS errors: {errors}"

    def test_initial_mode_coord_default(self, browser, tmp_path):
        """Verify default mode='coord' shows coordinate placeholder."""
        with use_page(_make_page, browser, tmp_path) as (page, errors):
            _expand(page)
            placeholder = page.evaluate(_js("SearchControl/read_input_placeholder"))
            assert any(
                kw in placeholder.lower()
                for kw in (
                    "lat",
                    "lng",
                    "coord",
                    "坐标",
                    "latitude",
                    "longitude",
                    "经度",
                    "纬度",
                )
            ), f"Expected coordinate placeholder, got: {placeholder}"
            assert not errors, f"JS errors: {errors}"

    def test_mode_switch_icon(self, browser, tmp_path):
        """Toggling mode switches ICON_GLOBE to ICON_LOCATION_PIN."""
        with use_page(_make_page, browser, tmp_path, mode="coord") as (page, errors):
            _expand(page)
            icons = page.evaluate(
                _js("SearchControl/read_mode_icons"),
                [MODE_COORD, MODE_ADDR, MODE_LAYER],
            )
            assert icons["coord"]["globe"] and icons["coord"]["pressed"], (
                "Expected pressed globe icon for coord mode"
            )
            assert icons["layer"]["info"], "layer button must keep ICON_INFO"
            page.evaluate(_js("SearchControl/click_mode_btn"), MODE_ADDR)
            page.wait_for_timeout(500)
            icons = page.evaluate(
                _js("SearchControl/read_mode_icons"),
                [MODE_COORD, MODE_ADDR, MODE_LAYER],
            )
            assert icons["addr"]["pin"] and icons["addr"]["pressed"], (
                "Expected pressed pin icon after mode switch to address"
            )
            assert not icons["coord"]["pressed"], (
                "coord button must be unpressed after switching"
            )
            placeholder = page.evaluate(_js("SearchControl/read_input_placeholder"))
            assert "address" in placeholder.lower() or "地址" in placeholder, (
                f"Expected address placeholder after switch, got: {placeholder}"
            )
            assert not errors, f"JS errors: {errors}"

    def test_input_switches_placeholder(self, browser, tmp_path):
        """Input event restores the placeholder for the current mode."""
        with use_page(_make_page, browser, tmp_path, mode="addr") as (page, errors):
            _expand(page)
            page.evaluate(_js("SearchControl/fire_input_text"))
            page.wait_for_timeout(200)
            placeholder = page.evaluate(_js("SearchControl/read_input_placeholder"))
            assert placeholder, f"Placeholder should not be empty, got: {placeholder!r}"
            assert not errors, f"JS errors: {errors}"


class TestSearchModeUiBrowser:
    """The mode row and the announcer are layout-neutral."""

    def test_mode_group_layout_and_live_region_are_stable(self, browser, tmp_path):
        """Computed styles prove the row stacks sideways and the live text is hidden."""
        with use_page(_make_page, browser, tmp_path) as (page, errors):
            _expand(page)
            metrics = page.evaluate(_js("SearchControl/read_mode_ui_metrics"))
            assert metrics is not None, "mode group or live region not found"
            assert (
                metrics["groupDisplay"],
                metrics["groupDirection"],
                metrics["groupShrink"],
            ) == ("flex", "row", "0"), metrics
            assert len(set(metrics["tops"])) == 1, metrics
            assert metrics["lefts"] == sorted(metrics["lefts"]), metrics
            assert len(set(metrics["lefts"])) == 3, metrics
            assert metrics["groupHeight"] <= metrics["buttonHeight"] + 2, metrics
            assert metrics["liveAriaLive"] == "polite", metrics
            assert metrics["liveHasHiddenClass"] is True, metrics
            assert metrics["livePosition"] == "absolute", metrics
            assert metrics["liveWidth"] <= 1, metrics
            assert metrics["liveHeight"] <= 1, metrics
            assert metrics["liveDisplay"] != "none", metrics
            assert metrics["layoutDelta"] == 0, metrics
            assert not errors, f"JS errors: {errors}"
