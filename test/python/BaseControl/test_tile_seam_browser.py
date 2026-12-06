"""Tile edge guard: one device pixel is clipped off every tile's top/left edge.

Adjacent Leaflet tiles are positioned at fractional device pixels whenever the
effective scale is not an integer (browser zoom × display scale, e.g. 110% ×
200% = 2.2). Each tile is rasterized as its own layer, so its top/left edge
pixel is only partially covered and composites toward the surface behind the
layer -- the one-device-pixel seam users see across every tile boundary. The
shared stylesheet (foliplus/css/common/tile.css) removes it by clipping exactly
one device pixel off those two edges, and the shared runtime
(core/leaflet/devicePixel.ts) publishes that length as
--foliplus-device-pixel -- but only at a fractional ratio: at an integer ratio
the neighbouring tile already covers the edge pixel, so a clip would cut an
uncovered strip instead.

This is a pixel guard for the mechanism: one tile is painted red above a black
map, and the red channel of the screenshot equals that tile's coverage. Summed
across an edge, the difference between the unclipped and the clipped state is
the length the clip removed, in device pixels. It cannot assert the visible
seam itself -- a synthetic tile layer has no texture-edge sampling to colour
the line (the flat tile paints the same value on both sides) -- so the visible
seam was verified on real tiles and this guard pins the geometry that removes
it, plus the geometry that must NOT be removed at an integer ratio.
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


def _make_page(browser, tmp_path, device_scale_factor):
    """A folium map whose tiles are solid colour, at *device_scale_factor*."""
    m = folium.Map(location=[20, 0], zoom_start=3, tiles=None)
    folium.TileLayer(tiles=_tile_data_uri(), attr="solid").add_to(m)
    # The shared runtime (which publishes the device pixel) and the shared
    # stylesheet (which reads it) ship with the control header, so the page
    # needs a foliplus control even though the seam is a tile-layer concern.
    LayerControl().add_to(m)
    html_path = tmp_path / f"tile_seam_{device_scale_factor}.html"
    html_path.write_text(m.get_root().render(), encoding="utf-8")
    page = browser.new_page(
        device_scale_factor=device_scale_factor,
        viewport={"width": 1400, "height": 1000},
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


def _published_device_pixels(geometry):
    """The published custom property, converted back to device pixels."""
    value = geometry["devicePixel"]
    assert value.endswith("px"), geometry
    return float(value[: -len("px")]) * geometry["dpr"]


class TestTileSeamBrowser:
    def test_fractional_ratio_clips_one_device_pixel(self, browser, tmp_path):
        page = _make_page(browser, tmp_path, 2.2)
        try:
            geometry = page.evaluate(_js("BaseControl/tile_seam_probe"), {})
            page.wait_for_timeout(300)
            assert abs(geometry["dpr"] - 2.2) < 0.01, geometry
            assert abs(_published_device_pixels(geometry) - 1) < 0.01, (
                f"a fractional ratio must publish exactly one device pixel: {geometry}"
            )
            assert geometry["clipPath"].startswith("inset("), geometry
            assert geometry["clipPath"] != "inset(0px)", geometry

            # RED control: without the clip the target paints its full edge.
            page.evaluate(_js("BaseControl/tile_seam_probe"), {"devicePixel": "0px"})
            base_horizontal, base_vertical = _edge_coverage(page, geometry)
            assert 3.0 < base_horizontal < 5.0 and 3.0 < base_vertical < 5.0, (
                f"the target must paint four of the six sampled device pixels "
                f"per edge: {(base_horizontal, base_vertical)}"
            )

            # GREEN: the published clip removes one device pixel.
            page.evaluate(
                _js("BaseControl/tile_seam_probe"),
                {"devicePixel": geometry["devicePixel"]},
            )
            clip_horizontal, clip_vertical = _edge_coverage(page, geometry)
            removed = (
                base_horizontal - clip_horizontal,
                base_vertical - clip_vertical,
            )
            # One device pixel in total across the two edges; how it splits
            # depends on the subpixel phase of each edge.
            assert 0.7 <= sum(removed) <= 1.3, (
                f"the published clip must remove one device pixel from the "
                f"left+top edges, removed {removed}"
            )
        finally:
            page.close()


class TestTileSeamIntegerScaleBrowser:
    def test_integer_ratio_publishes_no_clip(self, browser, tmp_path):
        """At dpr 2 the tile edge is fully covered, so the clip must be 0px.

        A clip here would cut away a full pixel that no neighbour overlaps --
        the guard measures that the target's edge coverage is unchanged.
        """
        page = _make_page(browser, tmp_path, 2)
        try:
            geometry = page.evaluate(_js("BaseControl/tile_seam_probe"), {})
            page.wait_for_timeout(300)
            assert geometry["dpr"] == 2, geometry
            assert geometry["devicePixel"] == "0px", (
                f"an integer ratio must publish no clip: {geometry}"
            )
            assert geometry["clipPath"] == "inset(0px)", geometry

            base_horizontal, base_vertical = _edge_coverage(page, geometry)
            page.evaluate(_js("BaseControl/tile_seam_probe"), {"devicePixel": "0px"})
            no_clip_horizontal, no_clip_vertical = _edge_coverage(page, geometry)
            assert abs(base_horizontal - no_clip_horizontal) < 0.01, (
                f"the integer-ratio clip must be a no-op: {base_horizontal} "
                f"vs {no_clip_horizontal}"
            )
            assert abs(base_vertical - no_clip_vertical) < 0.01, (
                f"the integer-ratio clip must be a no-op: {base_vertical} "
                f"vs {no_clip_vertical}"
            )
        finally:
            page.close()


class TestTileSeamFallbackBrowser:
    def test_stylesheet_fallback_without_runtime(self, browser, tmp_path):
        """Without the published property the stylesheet clips nothing.

        The fallback is the only thing left on a stylesheet-only page: it must
        be the safe 0px (no clip), never a guessed device length.
        """
        page = _make_page(browser, tmp_path, 2.2)
        try:
            page.evaluate(
                "() => document.documentElement.style.removeProperty("
                "'--foliplus-device-pixel')"
            )
            fallback = page.evaluate(_js("BaseControl/tile_seam_probe"), {})
            assert fallback["devicePixel"] == "", fallback
            assert fallback["clipPath"] == "inset(0px)", (
                f"the fallback must be no clip: {fallback}"
            )
        finally:
            page.close()
