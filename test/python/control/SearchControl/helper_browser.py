"""Shared browser fixtures and geometry assertions for SearchControl tests."""

from __future__ import annotations

import folium
from conftest import _js, make_browser_page

from foliplus import SearchControl


def make_search_page(browser, tmp_path, slug="search", **kwargs):
    """Render one SearchControl map and open a browser page for it."""
    m = folium.Map(location=[26.08, 119.30], zoom_start=12)
    SearchControl(**kwargs).add_to(m)
    html = m.get_root().render()
    page, errors = make_browser_page(browser, tmp_path, html, slug)
    page.wait_for_selector(".foliplus-search", state="attached", timeout=10000)
    return page, errors


def expand(page) -> None:
    """Click the toggle button and wait for the expanded state."""
    page.evaluate(_js("SearchControl/click_toggle_btn"))
    page.wait_for_selector(
        ".foliplus-search.foliplus-is-expanded", state="attached", timeout=5000
    )


def open_history_panel(page, count=1, seed="SearchControl/seed_many_history") -> None:
    """Seed history, reload, then expand to mount the floating result panel."""
    page.evaluate(_js(seed), count)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_selector(".foliplus-search", state="attached", timeout=10000)
    page.evaluate(_js("SearchControl/click_toggle_btn"))
    page.wait_for_selector(
        ".foliplus-search-result-item", state="attached", timeout=5000
    )


def wait_panel_settled(page) -> None:
    """Wait for the entrance animation before the panel rect is read."""
    page.wait_for_function(_js("SearchControl/read_result_panel_settled"), timeout=8000)


def placement_geometry(page) -> dict:
    """Read the panel / control / viewport geometry as one snapshot."""
    return page.evaluate(_js("SearchControl/read_placement_geometry"))


def panel_up(geom: dict) -> bool:
    """True when the panel carries the up class (the class-list form).

    The null assertion matters: `panelUp == panelUp` would false-pass when the
    panel is fully dropped (None == None), so reading the class name forces the
    empty-panel case to fail loudly instead."""
    cls = geom["panelClass"]
    assert cls is not None, "placement panel missing: panelClass is None"
    return "foliplus-search-result-panel-up" in cls.split()


def measure_row_highlight(page) -> dict:
    """Read the result-row wash / gutter geometry."""
    return page.evaluate(_js("SearchControl/measure_result_row_highlight"))
