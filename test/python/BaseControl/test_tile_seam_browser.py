"""Tile edge guard: one device pixel is clipped off every tile's top/left edge.

Adjacent Leaflet tiles are positioned at fractional device pixels whenever the
effective scale is not an integer (browser zoom × display scale, e.g. 110% ×
200% = 2.2). Each tile is rasterized as its own layer, so its top/left edge
pixel is only partially covered and composites toward the surface behind the
layer -- the one-device-pixel seam users see across every tile boundary. The
shared stylesheet (foliplus/css/common/tile.css) removes it by clipping exactly
one device pixel off those two edges, and the shared runtime
(core/leaflet/devicePixel.ts) publishes that length as
--foliplus-device-pixel.

This is a pixel guard for the mechanism: one tile is painted red above a black
map, and the red channel of the screenshot equals that tile's coverage. Summed
across an edge, the difference between the unclipped and the clipped state is
the length the clip removed, in device pixels. It cannot assert the visible
seam itself -- a synthetic tile layer has no texture-edge sampling to colour
the line (the flat tile paints the same value on both sides) -- so the visible
seam was verified on real tiles and this guard pins the geometry that removes
it. The device scale factor is 2 and the page is zoomed to 150%: a fractional
effective scale (3.0) puts both tile edges between device pixels so both
phases cross a pixel boundary (at 110% one edge can land exactly on one and
read as unchanged). CSS zoom is the test vehicle for a fractional effective
scale; in production browser zoom is already part of devicePixelRatio.
"""

from __future__ import annotations

import base64
import io

import folium
from conftest import _js

from foliplus import LayerControl


def _tile_data_uri() -> str:
    """A transparent 256x256 PNG as a data URI.

    The probe paints each tile with a background colour; the image only has to
    keep the tile element's natural size. Tile-sized on purpose -- a 1x1 image
    is stretched 256x and samples outside its single texel.
    """
    from PIL import Image

    buffer = io.BytesIO()
    Image.new("RGBA", (256, 256), (0, 0, 0, 0)).save(buffer, "PNG")
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode()


def _make_page(browser, tmp_path):
    """A folium map whose tiles are solid colour, at device scale factor 2."""
    m = folium.Map(location=[20, 0], zoom_start=3, tiles=None)
    folium.TileLayer(tiles=_tile_data_uri(), attr="solid").add_to(m)
    # The shared runtime (which publishes the device pixel) and the shared
    # stylesheet (which reads it) ship with the control header, so the page
    # needs a foliplus control even though the seam is a tile-layer concern.
    LayerControl().add_to(m)
    html_path = tmp_path / "tile_seam.html"
    html_path.write_text(m.get_root().render(), encoding="utf-8")
    page = browser.new_page(
        device_scale_factor=2, viewport={"width": 1400, "height": 1000}
    )
    page.goto(f"file://{html_path}", wait_until="domcontentloaded")
    page.wait_for_function(
        "() => [...document.querySelectorAll('img.leaflet-tile')].filter("
        "t => t.complete && t.naturalWidth > 0).length >= 9",
        timeout=10_000,
    )
    return page


def _edge_coverage(page, geometry):
    """Painted coverage, in device pixels, of the target tile's left/top edges.

    The map and every tile are black except the target, which is pure red, so
    a pixel's red channel equals its coverage by the target. Summing the red
    channel over a window across an edge measures how much of it the tile
    paints, independent of the subpixel phase of that edge.
    """
    from PIL import Image

    image = Image.open(io.BytesIO(page.screenshot())).convert("RGB")
    pixels = image.load()
    dpr = geometry["dpr"]
    target = geometry["target"]
    left = round(target["left"] * dpr)
    top = round(target["top"] * dpr)
    middle_y = round((target["top"] + target["height"] / 2) * dpr)
    middle_x = round((target["left"] + target["width"] / 2) * dpr)
    horizontal = sum(pixels[x, middle_y][0] for x in range(left - 2, left + 4)) / 255
    vertical = sum(pixels[middle_x, y][0] for y in range(top - 2, top + 4)) / 255
    return horizontal, vertical


class TestTileSeamBrowser:
    def test_tile_edge_clipped_one_device_pixel(self, browser, tmp_path):
        page = _make_page(browser, tmp_path)
        try:
            geometry = page.evaluate(
                _js("BaseControl/tile_seam_probe"), {"zoom": "1.5"}
            )
            page.wait_for_timeout(300)
            assert geometry["dpr"] == 2, geometry
            assert geometry["devicePixel"] == "0.5px", (
                f"the runtime must publish one device pixel for dpr 2: {geometry}"
            )
            assert geometry["clipPath"] == "inset(0.5px 0px 0px 0.5px)", (
                f"the shared stylesheet must clip one device pixel off the "
                f"top/left edge: {geometry}"
            )

            # RED control: without the clip the target paints its full edge.
            unclipped = page.evaluate(
                _js("BaseControl/tile_seam_probe"), {"devicePixel": "0px"}
            )
            assert unclipped["clipPath"] == "inset(0px)", unclipped
            base_horizontal, base_vertical = _edge_coverage(page, geometry)
            assert 3.0 < base_horizontal < 5.0 and 3.0 < base_vertical < 5.0, (
                f"the target must paint four of the six sampled device pixels "
                f"per edge: {(base_horizontal, base_vertical)}"
            )

            # GREEN: the published clip removes exactly one device pixel --
            # 0.5 CSS px at dpr 2 times the 110% page zoom = 1.1 device px.
            page.evaluate(
                _js("BaseControl/tile_seam_probe"),
                {"devicePixel": geometry["devicePixel"]},
            )
            clip_horizontal, clip_vertical = _edge_coverage(page, geometry)
            removed = (
                base_horizontal - clip_horizontal,
                base_vertical - clip_vertical,
            )
            for axis, length in zip(("left", "top"), removed):
                assert 0.8 <= length <= 2.0, (
                    f"the published clip must remove one device pixel from the "
                    f"{axis} edge (1.5 at dpr 2 and 150% zoom), removed "
                    f"{length:.2f}: {removed}"
                )
        finally:
            page.close()


class TestTileSeamFallbackBrowser:
    def test_stylesheet_fallback_without_runtime(self, browser, tmp_path):
        """Without the published property the stylesheet still clips 0.5px.

        The runtime always publishes the property on a foliplus page, so the
        fallback is the only thing left on a stylesheet-only page: dropping
        the property must leave a sane dpr-2 clip instead of no clip at all.
        """
        page = _make_page(browser, tmp_path)
        try:
            geometry = page.evaluate(
                _js("BaseControl/tile_seam_probe"), {"zoom": "1.5"}
            )
            page.evaluate(
                "() => document.documentElement.style.removeProperty("
                "'--foliplus-device-pixel')"
            )
            fallback = page.evaluate(_js("BaseControl/tile_seam_probe"), {"zoom": ""})
            assert fallback["devicePixel"] == "", fallback
            assert fallback["clipPath"] == "inset(0.5px 0px 0px 0.5px)", (
                f"the 0.5px fallback (one device pixel at dpr 2) must apply "
                f"when the runtime did not publish: {fallback}"
            )
            assert geometry["clipPath"] == fallback["clipPath"], (
                f"the fallback must match the published dpr-2 clip: "
                f"{geometry} vs {fallback}"
            )
        finally:
            page.close()
