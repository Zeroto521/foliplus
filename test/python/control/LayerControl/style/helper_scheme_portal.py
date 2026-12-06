"""Shared portal-open sequence for LayerControl style scheme browser tests."""

from __future__ import annotations

from conftest import _js


def open_scheme_portal_list(page):
    """Prepare the ramp mode, press its trigger and wait for the portal."""
    ready = page.evaluate(_js("LayerControl/style/style_scheme_portal_prepare"))
    assert ready["ok"], ready
    page.mouse.click(ready["triggerX"], ready["triggerY"])
    page.wait_for_selector(
        ".foliplus-scheme-picker-portal", state="attached", timeout=3000
    )
    return ready


def open_scheme_portal(page):
    """Open the picker and return (ready, rows) snapshots.

    The shared four-step sequence (prepare -> real press -> portal attach ->
    row snapshot) keeps each case about what it asserts after the list opens,
    not about how the list was opened."""
    ready = open_scheme_portal_list(page)
    rows = page.evaluate(_js("LayerControl/style/style_scheme_portal_rows"))
    assert rows["ok"], rows
    return ready, rows


def portal_state(page):
    """Read the drawer + portalled list state in one snapshot."""
    return page.evaluate(_js("LayerControl/style/style_scheme_portal_state"))
