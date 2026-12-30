"""Shared helpers for MeasureControl browser tests."""

from __future__ import annotations

import folium
from conftest import _capture_controls, _js, make_browser_page, snippet

from foliplus import LayerControl, MeasureControl
from foliplus._cdn_loader import load_cdn

# CDN stubs keyed by the entry name returned by ``load_cdn``. Browser tests
# block all network, so the blocking CDN <script> tags the rendered HTML
# emits must be replaced with these inline stubs or the page never boots.
# Kept here so the two _make_page variants (with / without LayerControl)
# share one source of truth.
_TURF_STUB = f"<script>{snippet('MeasureControl/turf_stub').strip()}</script>"


def _stub_cdn(html: str, stubs: dict[str, str]) -> str:
    """Replace CDN <script> tags with inline stubs.

    ``load_cdn('MeasureControl')`` yields (name, url) pairs; each URL tag in
    the rendered HTML is swapped for ``stubs.get(name, "")``. Empty-string
    entries remove the tag entirely (nothing depends on that CDN).
    """
    for _name, url in load_cdn("MeasureControl"):
        html = html.replace(f'<script src="{url}"></script>', stubs.get(_name, ""))
    return html


def _make_page(browser, tmp_path, is_bearing_shown=True, export_format="geojson"):
    """Build a page with MeasureControl and return (page, errors).

    Injects the test hooks that every browser test reads back:
    ``window.__measureCtrl`` (the control instance), ``window.__measureManager``
    (its lazily-created manager) and ``window.__map``.
    """
    m = folium.Map(location=[26.08, 119.30], zoom_start=12)
    LayerControl().add_to(m)
    MeasureControl(
        is_bearing_shown=is_bearing_shown, export_format=export_format
    ).add_to(m)

    html = m.get_root().render()
    html = _stub_cdn(html, {"turf": _TURF_STUB})
    # The manager is created lazily by the control's getter, so the expose
    # script resolves the mounted control by CONFIG.name and reads `mgr`.
    html = _capture_controls(html)
    html = html.replace(
        "</html>", f"<script>{_js('_probe/_expose_measure_ctrl')}</script></html>"
    )
    page, errors = make_browser_page(browser, tmp_path, html, "measure")
    page.wait_for_selector(".foliplus-measure-ctrl", state="attached", timeout=10000)
    return page, errors
