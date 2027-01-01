"""Tile snap guard: tile boxes land on the device-pixel grid without overlap.

At a fractional effective scale (browser zoom × display scale, e.g. 110% ×
200% = 2.2) a tile edge falls between device pixels. Each tile image is drawn
separately with its own anti-aliased edge, so the shared edge pixel is only
partially covered and the surface behind the tile layer can show through as a
one-device-pixel seam. The fractional offset is `tile position × scale` mod 1,
so it varies per tile and with panning -- no fixed clip can remove it.

The fix (core/leaflet/tileSnap.ts) snaps every tile box to the device grid once
the map settles, with both edges on integer device pixels and no overlap: each
boundary pixel is owned by exactly one tile, and semi-transparent tiles are not
darkened by double coverage. The snap is recomputed from Leaflet's native
geometry on every pass, so repeated snaps are idempotent and an integer scale
restores the native boxes. It converts width by the tile's full screen-to-layout
scale (own transform × ancestors) and margins by the ancestors' scale only, so
a scaled tile level (fractional map zoom, or zoom above maxNativeZoom) is not
scaled twice.

This guard pins the geometry in device pixels (after the snap every tile edge
is an integer, and with the snap's inline adjustment cleared at least one edge
is not, so the guard is not vacuous), the pixel flatness of the boundary with
normal blending (opaque and semi-transparent tiles), and the scoped CSS: only
maps where the snap is installed switch tiles to `mix-blend-mode: normal`,
other maps keep Leaflet's default.
"""

from __future__ import annotations

import base64
import io
import re
from urllib.parse import quote

import folium
import pytest
from conftest import _inject_window_map, _js, snippet
from PIL import Image

from foliplus import LayerControl


def _tile_data_uri(color=(0, 0, 0)) -> str:
    """A 256x256 PNG of *color* as a data URI.

    Tile-sized on purpose: a 1x1 image is stretched 256x and samples outside
    its single texel, which is not how a real tile rasterizes. A 4-tuple color
    produces an RGBA tile (semi-transparent, for the alpha-compositing guard).
    """
    mode = "RGBA" if len(color) == 4 else "RGB"
    buffer = io.BytesIO()
    Image.new(mode, (256, 256), color).save(buffer, "PNG")
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode()


def _make_page(
    browser,
    tmp_path,
    device_scale_factor,
    *,
    zoom_start=3,
    css_zoom=None,
    tile_color=(0, 0, 0),
    tile_options=None,
    min_tiles=9,
    name="tile_snap",
    init_js=None,
    query="",
):
    """A folium map with solid tiles at *device_scale_factor*.

    ``zoom_start`` may be fractional (with ``zoomSnap=0.5``), which makes
    Leaflet scale the whole tile-level container; ``tile_options`` can set
    ``max_native_zoom`` to make the level scale above the native zoom.
    """
    m = folium.Map(location=[20, 0], zoom_start=zoom_start, tiles=None, zoomSnap=0.5)
    folium.TileLayer(
        tiles=_tile_data_uri(tile_color),
        attr="solid",
        **(tile_options or {}),
    ).add_to(m)
    # The snap lives in the shared runtime, which ships with the control
    # header, so the page needs a foliplus control even though tiles are not a
    # control concern.
    LayerControl().add_to(m)
    html_path = tmp_path / f"{name}_{device_scale_factor}_{zoom_start}_{css_zoom}.html"
    # window.map lets the guard fire a settled map event to force a fresh snap.
    html_path.write_text(_inject_window_map(m.get_root().render()), encoding="utf-8")
    page = browser.new_page(
        device_scale_factor=device_scale_factor,
        viewport={"width": 1400, "height": 1000},
    )
    if init_js:
        page.add_init_script(init_js)
    page.goto(f"file://{html_path}{query}", wait_until="domcontentloaded")
    # No tile fade in the fixture: a tile at opacity < 1 lets the surface behind
    # it show through, which is a different defect from the edge seam (and it
    # would make pixel sampling time-dependent).
    page.add_style_tag(content="img.leaflet-tile { transition: none !important; }")
    page.wait_for_function(
        _js("BaseControl/tile_seam_tiles_loaded"), arg=min_tiles, timeout=10_000
    )
    # Wait for the fade-in to finish: a tile at opacity < 1 lets the surface
    # behind the layer show through, which is not the seam under test.
    page.wait_for_function(_js("BaseControl/tile_seam_tiles_opaque"), timeout=10_000)
    if css_zoom:
        # CSS zoom is a second scale factor on top of dpr: the snap must convert
        # its screen-space measurement back to layout units (a write in screen
        # units would be zoomed twice).
        page.evaluate(_js("BaseControl/tile_seam_set_zoom"), str(css_zoom))
    page.evaluate(snippet("common/fire_moveend"))
    page.wait_for_timeout(200)
    return page


def _make_two_map_page(browser, tmp_path, device_scale_factor):
    """Two folium maps on one page: the first has a foliplus control (and thus
    the snap), the second is a plain Leaflet map without it.

    Folium's page loads Leaflet 1.9.3 CSS, which has no tile blend rule at all;
    the snap's CSS is scoped to the map container class, so the baseline the
    test compares against is Leaflet 1.9.4's own rule, injected here for both
    maps. The snapped map must override it to normal, the plain map must keep
    it.
    """
    m1 = folium.Map(location=[20, 0], zoom_start=3, tiles=None)
    folium.TileLayer(tiles=_tile_data_uri(), attr="solid").add_to(m1)
    LayerControl().add_to(m1)
    m2 = folium.Map(location=[20, 0], zoom_start=3, tiles=None)
    folium.TileLayer(tiles=_tile_data_uri(), attr="solid").add_to(m2)

    html1 = _inject_window_map(m1.get_root().render())
    html2 = m2.get_root().render()
    body2 = re.search(r"<body[^>]*>(.*?)</body>", html2, re.S).group(1)
    tail2 = html2.split("</body>", 1)[1].rsplit("</html>", 1)[0]
    html = html1.replace("</body>", f"{body2}\n</body>", 1)
    html = html.replace("</html>", f"{tail2}</html>", 1)
    html_path = tmp_path / f"tile_snap_two_maps_{device_scale_factor}.html"
    html_path.write_text(html, encoding="utf-8")
    page = browser.new_page(
        device_scale_factor=device_scale_factor,
        viewport={"width": 1400, "height": 1000},
    )
    page.goto(f"file://{html_path}", wait_until="domcontentloaded")
    page.add_style_tag(content="img.leaflet-tile { transition: none !important; }")
    # Leaflet 1.9.4's own rule, which the 1.9.3 CSS loaded by folium lacks.
    page.add_style_tag(
        content=".leaflet-container img.leaflet-tile { mix-blend-mode: plus-lighter; }"
    )
    page.wait_for_function(_js("BaseControl/tile_seam_maps_ready"), timeout=10_000)
    page.wait_for_function(_js("BaseControl/tile_seam_tiles_opaque"), timeout=10_000)
    return page


#: Blink quantizes layout to 1/64 CSS px (LayoutUnit), so a snapped edge can
#: still miss the device grid by one LayoutUnit -- 0.0156 CSS px, 0.034 device
#: px at dsf 2.2. The probe reconstructs the visible box from the clip inset
#: (computed values are rounded to 6 decimals), which adds a little noise;
#: 0.1 device px still pins every edge to the device pixel for practical
#: purposes and is far below the old fractional seam.
_LAYOUT_UNIT_DEVICE = 0.1


def _fractional_edges(geometry, tolerance=_LAYOUT_UNIT_DEVICE):
    """Tile edges that are not on the device grid, and the tiles measured."""
    edges = []
    for tile in geometry["tiles"]:
        for side in ("left", "top", "right", "bottom"):
            offset = abs(tile[side] - round(tile[side]))
            if offset > tolerance:
                edges.append((side, round(tile[side], 2), round(offset, 2)))
    return edges


def _assert_no_gap_or_overlap(geometry, tolerance):
    """Every neighbouring pair is adjacent: no gap and no overlap band."""
    assert geometry["gaps"], "no neighbouring tile pair measured"
    worst_gap = max(geometry["gaps"])
    worst_overlap = min(geometry["gaps"])
    assert worst_gap <= tolerance, (
        f"neighbours must not leave a gap: {sorted(geometry['gaps'], reverse=True)[:6]}"
    )
    assert worst_overlap >= -tolerance, (
        f"neighbours must not overlap (alpha would stack): "
        f"{sorted(geometry['gaps'])[:6]}"
    )


def _edge_profiles(page):
    """Boundary-pixel luminance profiles between tile neighbours.

    One (device edge x, fractional phase, seven luminances centred on the
    shared edge) per adjacent pair that lies fully inside the screenshot.
    """
    page.wait_for_function(_js("BaseControl/tile_seam_tiles_opaque"), timeout=10_000)
    geometry = page.evaluate(_js("BaseControl/tile_seam_probe"), {})
    dpr = geometry["dpr"]
    img = Image.open(io.BytesIO(page.screenshot())).convert("RGB")
    tiles = sorted(geometry["tiles"], key=lambda t: (round(t["top"]), round(t["left"])))
    out = []
    for a in tiles:
        for b in tiles:
            if a is b:
                continue
            if abs(a["top"] - b["top"]) < 1 and abs(b["left"] - a["right"]) < 8:
                # Probe coordinates are already device px (rect x dpr); the
                # screenshot is device px too, so no second dpr multiply.
                y = int(round((a["top"] + a["bottom"]) / 2))
                x = int(round(a["right"]))
                if not (3 <= x < img.width - 4 and 0 <= y < img.height):
                    continue
                prof = [
                    round(
                        0.2126 * img.getpixel((xx, y))[0]
                        + 0.7152 * img.getpixel((xx, y))[1]
                        + 0.0722 * img.getpixel((xx, y))[2]
                    )
                    for xx in range(x - 3, x + 4)
                ]
                out.append((x, round(a["right"] - round(a["right"]), 3), prof))
    return out


class TestTileSnapBrowser:
    def test_fractional_scale_snaps_every_tile_edge(self, browser, tmp_path):
        page = _make_page(browser, tmp_path, 2.2)
        try:
            geometry = page.evaluate(_js("BaseControl/tile_seam_probe"), {})
            assert abs(geometry["dpr"] - 2.2) < 0.01, geometry
            assert len(geometry["tiles"]) >= 9, geometry

            # RED control: without the snap's adjustment some edge is off-grid.
            page.evaluate(_js("BaseControl/tile_seam_probe"), {"clear": True})
            raw = page.evaluate(_js("BaseControl/tile_seam_probe"), {})
            assert _fractional_edges(raw), (
                f"expected off-grid tile edges without the snap, got {raw}"
            )

            # GREEN: a fresh snap puts every edge back on the grid.
            page.evaluate(snippet("common/fire_moveend"))
            page.wait_for_timeout(100)
            snapped = page.evaluate(_js("BaseControl/tile_seam_probe"), {})
            sample = [
                (round(t["left"], 2), t["marginLeft"], t["width"])
                for t in snapped["tiles"][:4]
            ]
            assert _fractional_edges(snapped) == [], (
                f"every tile edge must be a device pixel after the snap, got "
                f"{_fractional_edges(snapped)[:6]}; sample {sample}"
            )
            # Pure snap: adjacent tiles meet exactly at the shared device-pixel
            # boundary, with no uncovered surface and no overlap band.
            _assert_no_gap_or_overlap(snapped, _LAYOUT_UNIT_DEVICE)
        finally:
            page.close()


class TestTileSnapIntegerScaleBrowser:
    def test_integer_scale_is_a_no_op(self, browser, tmp_path):
        """At an integer scale the tiles are already on the grid: the snap must
        not move or resize them (a clip or shift there would open a gap)."""
        page = _make_page(browser, tmp_path, 2)
        try:
            page.evaluate(snippet("common/fire_moveend"))
            page.wait_for_timeout(100)
            geometry = page.evaluate(_js("BaseControl/tile_seam_probe"), {})
            assert geometry["dpr"] == 2, geometry
            for tile in geometry["tiles"]:
                assert tile["marginLeft"] in ("", "0px"), tile
                assert tile["width"] in ("", "256px"), tile
        finally:
            page.close()


class TestTileSeamOwnScaleBrowser:
    """A custom tile with its own scaled transform: the snap keeps the
    transform and still lands the visible (clipped) edges on the device grid
    for every transform-origin form (default 50% 50%, 0 0, a custom percentage
    and a px origin), with neighbours adjacent.

    The fixture gives each tile `transform: translate3d(x * s, y * s, 0)
    scale(s)` and `transform-origin: <origin>`, so a tile with own scale s
    covers s * 256 CSS px and neighbours share an edge. Changing the width of
    such a tile moves its visible box around the transform-origin: the guard
    fails if the snap only places the layout box.
    """

    @pytest.mark.parametrize(
        "scale, origin",
        [
            (2, "50% 50%"),
            (0.5, "50% 50%"),
            (2, "0 0"),
            (0.5, "0 0"),
            (2, "25% 75%"),
            (0.5, "10px 20px"),
        ],
    )
    def test_own_scaled_tiles_snap_their_visible_edges(
        self, browser, tmp_path, scale, origin
    ):
        page = _make_page(
            browser,
            tmp_path,
            2.2,
            min_tiles=2,
            name=f"tile_own_scale_{scale}",
            init_js=_js("BaseControl/tile_seam_own_scale"),
            query=f"?tileScale={scale}&tileOrigin={quote(origin)}",
        )
        try:
            geometry = page.evaluate(_js("BaseControl/tile_seam_probe"), {})
            assert abs(geometry["dpr"] - 2.2) < 0.01, geometry
            assert len(geometry["tiles"]) >= 2, geometry
            # The own transform is kept: the snap must not rewrite a scaled tile
            # as a pure translation.
            expected = f"matrix({scale}, 0, 0, {scale},"
            for tile in geometry["tiles"]:
                assert tile["transform"].startswith(expected), tile
            # Every visible edge is a device pixel, and neighbours neither gap
            # nor overlap.
            edges = _fractional_edges(geometry, tolerance=0.2)
            assert edges == [], f"own scale {scale} origin {origin}: {edges[:6]}"
            _assert_no_gap_or_overlap(geometry, 0.2)
        finally:
            page.close()

    def test_own_scaled_tiles_snap_at_integer_effective_scale(self, browser, tmp_path):
        """Own scale 1.5 at dpr 2 is an integer effective scale (3), but the
        33% 33% origin puts the native visible edges between device pixels.
        The integer effective scale must not skip the grow/clip path for
        own-scaled tiles; regular own-scale-1 tiles at dpr 2 stay untouched
        (covered by TestTileSnapIntegerScaleBrowser)."""
        origin = "33% 33%"
        page = _make_page(
            browser,
            tmp_path,
            2,
            min_tiles=2,
            name="tile_own_scale_integer",
            init_js=_js("BaseControl/tile_seam_own_scale"),
            query=f"?tileScale=1.5&tileOrigin={quote(origin)}",
        )
        try:
            geometry = page.evaluate(_js("BaseControl/tile_seam_probe"), {})
            assert geometry["dpr"] == 2, geometry
            assert len(geometry["tiles"]) >= 2, geometry
            for tile in geometry["tiles"]:
                assert tile["transform"].startswith("matrix(1.5, 0, 0, 1.5,"), tile
            assert _fractional_edges(geometry, tolerance=0.2) == [], (
                f"own scale 1.5 at dpr 2 must snap visible edges, got "
                f"{_fractional_edges(geometry, tolerance=0.2)[:6]}"
            )
            _assert_no_gap_or_overlap(geometry, 0.2)

            # RED control: clearing the snap's inline adjustment leaves the
            # native visible edges between device pixels.
            page.evaluate(_js("BaseControl/tile_seam_probe"), {"clear": True})
            raw = page.evaluate(_js("BaseControl/tile_seam_probe"), {})
            assert _fractional_edges(raw, tolerance=0.2), (
                f"expected off-grid native edges without the snap, got {raw}"
            )
        finally:
            page.close()

    def test_rotate_x_matrix3d_is_left_at_native_geometry(self, browser, tmp_path):
        """A rotateX(45deg) own transform computes to a matrix3d with a zero
        perspective row but a non-identity z row/column. The snap must reject
        it as a 3D transform: no resize, no margin, no clip, transform kept."""
        page = _make_page(
            browser,
            tmp_path,
            2.2,
            min_tiles=2,
            name="tile_own_rotate_x",
            init_js=_js("BaseControl/tile_seam_own_scale"),
            query="?tileRotateX=45&tileOrigin=50%25%2050%25",
        )
        try:
            geometry = page.evaluate(_js("BaseControl/tile_seam_probe"), {})
            assert len(geometry["tiles"]) >= 2, geometry
            for tile in geometry["tiles"]:
                # Chromium computes translate3d(...) rotateX(...) as matrix3d.
                assert tile["transform"].startswith("matrix3d("), tile
                assert tile["marginLeft"] in ("", "0px"), tile
                assert tile["width"] in ("", "256px"), tile
                assert tile["clipPath"] in ("", "none"), tile
        finally:
            page.close()


class TestTileSnapCssZoomBrowser:
    def test_css_zoom_snaps_in_layout_units(self, browser, tmp_path):
        """A CSS-zoomed page still lands on the device grid.

        `getBoundingClientRect` reports screen px (zoom applied) while margins
        and width are layout px (zoom applied again by the browser), so the
        snap must divide its deltas by the scale. Without that the boxes drift
        every pass.
        """
        page = _make_page(browser, tmp_path, 2, css_zoom=1.1)
        try:
            geometry = page.evaluate(_js("BaseControl/tile_seam_probe"), {})
            assert geometry["dpr"] == 2, geometry
            assert len(geometry["tiles"]) >= 9, geometry
            assert _fractional_edges(geometry, tolerance=0.2) == [], (
                f"every tile edge must be a device pixel under CSS zoom, got "
                f"{_fractional_edges(geometry, tolerance=0.2)[:6]}"
            )
            _assert_no_gap_or_overlap(geometry, 0.2)
        finally:
            page.close()


class TestTileSnapScaledLevelBrowser:
    def test_fractional_map_zoom_is_not_double_scaled(self, browser, tmp_path):
        """A fractional map zoom (10.5) scales the tile-level container by
        2^-0.5. Width must be divided by that scale, or the visual tile size
        doubles/shrinks, and the boundary must still be flat."""
        page = _make_page(
            browser,
            tmp_path,
            2.2,
            zoom_start=10.5,
            tile_color=(128, 128, 128),
            name="tile_fractional_zoom",
        )
        try:
            geometry = page.evaluate(_js("BaseControl/tile_seam_probe"), {})
            assert abs(geometry["dpr"] - 2.2) < 0.01, geometry
            assert len(geometry["tiles"]) >= 9, geometry
            level_scale = 2**-0.5
            expected = 256 * level_scale * 2.2
            for tile in geometry["tiles"]:
                # Visual width stays the native tile size times the level scale,
                # not squared by it (the old code wrote screen px as layout px).
                assert abs((tile["right"] - tile["left"]) - expected) < 12, (
                    f"tile width must not be double-scaled: expected ~{expected:.1f} "
                    f"device px, got {tile['right'] - tile['left']}"
                )
            assert _fractional_edges(geometry, tolerance=0.2) == [], (
                f"tile edges off-grid at fractional map zoom: "
                f"{_fractional_edges(geometry, tolerance=0.2)[:6]}"
            )
            _assert_no_gap_or_overlap(geometry, 0.2)
            profiles = _edge_profiles(page)
            assert profiles, "no neighbouring tile pair measured"
            for x, phase, prof in profiles:
                assert max(prof) - min(prof) <= 2, (x, phase, prof)
        finally:
            page.close()

    def test_zoom_above_max_native_zoom_is_not_double_scaled(self, browser, tmp_path):
        """At map zoom 18 over maxNativeZoom 16 the tile-level container is
        scaled 4x. The measured rect width is already 1024 CSS px; the snap must
        write ~256 layout px, not ~1024 (which would render 4096)."""
        page = _make_page(
            browser,
            tmp_path,
            2.2,
            zoom_start=18,
            tile_color=(128, 128, 128),
            tile_options={"max_native_zoom": 16, "max_zoom": 18},
            # A 4x level scale makes each tile 1024 CSS px, so a 1400x1000
            # viewport holds only a handful of tiles (far fewer than 9).
            min_tiles=2,
            name="tile_max_native_zoom",
        )
        try:
            geometry = page.evaluate(_js("BaseControl/tile_seam_probe"), {})
            assert abs(geometry["dpr"] - 2.2) < 0.01, geometry
            assert len(geometry["tiles"]) >= 2, geometry
            expected = 256 * 4 * 2.2
            for tile in geometry["tiles"]:
                assert abs((tile["right"] - tile["left"]) - expected) < 20, (
                    f"tile width must not be double-scaled above maxNativeZoom: "
                    f"expected ~{expected:.1f} device px, got "
                    f"{tile['right'] - tile['left']}"
                )
            assert _fractional_edges(geometry, tolerance=0.2) == [], (
                f"tile edges off-grid above maxNativeZoom: "
                f"{_fractional_edges(geometry, tolerance=0.2)[:6]}"
            )
            _assert_no_gap_or_overlap(geometry, 0.2)
            profiles = _edge_profiles(page)
            assert profiles, "no neighbouring tile pair measured"
            for x, phase, prof in profiles:
                assert max(prof) - min(prof) <= 2, (x, phase, prof)
        finally:
            page.close()


class TestTileBlendScopeBrowser:
    def test_css_override_is_scoped_to_snapped_maps(self, browser, tmp_path):
        """Only the map where the snap is installed switches tiles to normal
        blending; a plain Leaflet map on the same page keeps its default."""
        page = _make_two_map_page(browser, tmp_path, 2.2)
        try:
            maps = page.evaluate(_js("BaseControl/tile_seam_map_scope"))
            assert len(maps) == 2, maps
            snapped, plain = maps
            assert snapped["snapped"] is True, snapped
            assert plain["snapped"] is False, plain
            assert snapped["modes"] and set(snapped["modes"]) == {"normal"}, snapped
            assert plain["modes"] and set(plain["modes"]) == {"plus-lighter"}, plain
        finally:
            page.close()


class TestTileBlendSeamBrowser:
    def test_no_bright_line_between_tiles(self, browser, tmp_path):
        """The shared edge pixel composites to the tile colour, not a seam.

        With the snap, both edges of a shared boundary land on the same device
        pixel, so each boundary pixel is fully owned by one tile; normal
        blending keeps it at the tile colour. This pins the steady-state
        flatness and the computed blend mode.
        """
        page = _make_page(
            browser, tmp_path, 2, css_zoom=1.1, tile_color=(128, 128, 128)
        )
        try:
            page.evaluate(snippet("common/fire_moveend"))
            page.wait_for_timeout(200)
            clean = _edge_profiles(page)
            assert clean, "no neighbouring tile pair measured"
            for edge, phase, prof in clean:
                assert max(prof) - min(prof) <= 2, (
                    f"tile boundary must stay the tile colour, got {prof} "
                    f"at device x={edge} (phase {phase})"
                )
            blends = page.evaluate(_js("BaseControl/tile_seam_blend_modes"))
            assert blends and set(blends) == {"normal"}, blends
        finally:
            page.close()


class TestTileSeamPixelDeathBrowser:
    """The shared edge pixel must be flat, and the geometry guard must bite.

    GREEN: after the snap every boundary pixel reads the tile colour. The two
    RED controls each restore a defect the mechanism removes: the un-snapped
    fractional phase, and the old fixed clip (which opens the edge it tried to
    hide).
    """

    def _span(self, profiles):
        return max((max(p) - min(p) for _, _, p in profiles), default=0)

    def test_the_shared_edge_pixel_has_one_owner(self, browser, tmp_path):
        # Grey tiles: a seam is visibly brighter/darker than the tile colour,
        # while black-on-black would hide the RED.
        page = _make_page(browser, tmp_path, 2.2, tile_color=(128, 128, 128))

        def inject(css):
            page.evaluate(snippet("common/inject_style"), css)

        def clear_style():
            page.evaluate(snippet("common/clear_injected_style"))

        def resnap():
            page.evaluate(snippet("common/fire_moveend"))
            page.wait_for_timeout(600)

        try:
            resnap()
            green = _edge_profiles(page)
            assert green, "no neighbouring tile pair measured"
            assert self._span(green) <= 2, f"GREEN boundary must be flat: {green[:3]}"

            # RED 1: without the snap the phases are fractional.
            page.evaluate(_js("BaseControl/tile_seam_probe"), {"clear": True})
            red1 = _edge_profiles(page)
            resnap()
            assert self._span(red1) > 2, f"clearing the snap must be RED: {red1[:3]}"

            # RED 2: the old fixed clip opens the edge it tried to hide.
            page.evaluate(_js("BaseControl/tile_seam_probe"), {"clear": True})
            inject("img.leaflet-tile { clip-path: inset(0.5px 0 0 0.5px) !important; }")
            red2 = _edge_profiles(page)
            clear_style()
            resnap()
            assert self._span(red2) > 2, f"fixed clip must be RED: {red2[:3]}"

            green_again = _edge_profiles(page)
            assert self._span(green_again) <= 2, (
                f"re-snap must return to GREEN: {green_again[:3]}"
            )
        finally:
            page.close()


class TestTileSeamAlphaBrowser:
    """Semi-transparent tiles must not darken at their shared boundary.

    The snap leaves neighbours adjacent (no overlap band), so each boundary
    pixel is covered once: 50% alpha over the background reads the same there
    as inside a tile. If a later tile overlapped the earlier one, the boundary
    pixel would be covered twice (alpha 0.75) and read darker.
    """

    def _span(self, profiles):
        return max((max(p) - min(p) for _, _, p in profiles), default=0)

    def test_semi_transparent_tiles_have_no_dark_boundary(self, browser, tmp_path):
        page = _make_page(
            browser, tmp_path, 2.2, tile_color=(0, 0, 0, 128), name="tile_alpha"
        )

        def resnap():
            page.evaluate(snippet("common/fire_moveend"))
            page.wait_for_timeout(600)

        try:
            resnap()
            geometry = page.evaluate(_js("BaseControl/tile_seam_probe"), {})
            _assert_no_gap_or_overlap(geometry, _LAYOUT_UNIT_DEVICE)
            green = _edge_profiles(page)
            assert green, "no neighbouring tile pair measured"
            assert self._span(green) <= 2, f"alpha boundary must be flat: {green[:3]}"

            # RED: drop the clip, so each grown box paints over its neighbours
            # and the boundary pixel is covered by two 50% tiles (alpha 0.75).
            page.evaluate(
                snippet("common/inject_style"),
                "img.leaflet-tile { clip-path: inset(0) !important; }",
            )
            red = _edge_profiles(page)
            page.evaluate(snippet("common/clear_injected_style"))
            resnap()
            assert self._span(red) > 8, (
                f"overlapping alpha tiles must darken the boundary: {red[:3]}"
            )
            green_again = _edge_profiles(page)
            assert self._span(green_again) <= 2, (
                f"re-snap must return to flat: {green_again[:3]}"
            )
        finally:
            page.close()


class TestTileSeamPhaseScanBrowser:
    @pytest.mark.parametrize("dsf", [2.2, 1.1, 2.5, 2, 1])
    def test_every_measured_phase_is_flat(self, browser, tmp_path, dsf):
        """All neighbouring pairs (each at its own phase) stay the tile colour."""
        page = _make_page(browser, tmp_path, dsf, tile_color=(128, 128, 128))
        try:
            page.evaluate(snippet("common/fire_moveend"))
            page.wait_for_timeout(600)
            profiles = _edge_profiles(page)
            assert profiles, "no neighbouring tile pair measured"
            for x, phase, prof in profiles:
                assert max(prof) - min(prof) <= 2, (dsf, x, phase, prof)
        finally:
            page.close()
