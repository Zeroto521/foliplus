"""Zoom-button visibility browser tests for foliplus.FullscreenControl."""

from __future__ import annotations

from conftest import _js, use_page

from .helper import (
    _enter_fullscreen,
    _exit_fullscreen,
    _make_page,
    _zoom_displays,
)


class TestFullscreenZoomBrowser:
    """Browser-level zoom/+/- visibility checks around fullscreen."""

    def test_zoom_hidden_in_fullscreen(self, browser, tmp_path):
        """is_self_hidden=true: zoom +/- are hidden while in fullscreen."""
        with use_page(
            _make_page, browser, tmp_path, is_self_hidden=True, is_others_hidden=False
        ) as (page, errors):
            page.wait_for_selector(
                ".foliplus-fullscreen-toggle", state="attached", timeout=10000
            )
            _enter_fullscreen(page, is_self_hidden=True)
            displays = _zoom_displays(page)
            assert displays["zoomIn"] == "none", displays
            assert displays["zoomOut"] == "none", displays
            assert not errors, f"JS errors: {errors}"

    def test_zoom_visible_with_is_self_hidden_false(self, browser, tmp_path):
        """is_self_hidden=false: zoom +/- stay visible while in fullscreen,
        together with the fullscreen button."""
        with use_page(
            _make_page, browser, tmp_path, is_self_hidden=False, is_others_hidden=False
        ) as (page, errors):
            page.wait_for_selector(
                ".foliplus-fullscreen-toggle", state="attached", timeout=10000
            )
            _enter_fullscreen(page, is_self_hidden=False)
            displays = _zoom_displays(page)
            assert displays["zoomIn"] == "flex", displays
            assert displays["zoomOut"] == "flex", displays
            assert not errors, f"JS errors: {errors}"

    def test_zoom_visible_after_exit_fullscreen(self, browser, tmp_path):
        """is_self_hidden=true: zoom +/- are visible again after exit."""
        with use_page(
            _make_page, browser, tmp_path, is_self_hidden=True, is_others_hidden=False
        ) as (page, errors):
            page.wait_for_selector(
                ".foliplus-fullscreen-toggle", state="attached", timeout=10000
            )
            _enter_fullscreen(page, is_self_hidden=True)
            _exit_fullscreen(page)
            displays = _zoom_displays(page)
            assert displays["zoomIn"] == "flex", displays
            assert displays["zoomOut"] == "flex", displays
            assert not errors, f"JS errors: {errors}"

    def test_is_others_hidden_overrides_inline_display(self, browser, tmp_path):
        """is_others_hidden hides sibling controls even with inline display styles.

        `.foliplus-hidden` uses `display: none !important` so it
        wins over inline `display` set by third-party Leaflet plugins.
        """
        with use_page(
            _make_page, browser, tmp_path, is_self_hidden=False, is_others_hidden=True
        ) as (page, errors):
            page.wait_for_selector(
                ".foliplus-fullscreen-toggle", state="attached", timeout=10000
            )
            # Inject a sibling control with inline display:block (like a
            # third-party Leaflet plugin would set).
            page.evaluate(_js("FullscreenControl/inject_sibling_control"))
            page.wait_for_selector(".custom-ctrl", state="attached", timeout=10000)
            _enter_fullscreen(page, is_self_hidden=False)
            hidden = page.evaluate(
                _js("FullscreenControl/read_sibling_hidden_by_is_others_hidden")
            )
            assert hidden, "sibling control with inline display was not hidden"
            assert not errors, f"JS errors: {errors}"
