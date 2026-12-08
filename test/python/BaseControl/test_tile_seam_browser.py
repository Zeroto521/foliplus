"""Tile snap guard: tile boxes land on the device-pixel grid.

At a fractional effective scale (browser zoom × display scale, e.g. 110% ×
200% = 2.2) a tile edge falls between device pixels. Each tile image is drawn
separately with its own anti-aliased edge, so the shared edge pixel is only
partially covered and the surface behind the tile layer can show through as a
one-device-pixel seam. The fractional offset is `tile position × scale` mod 1,
so it varies per tile and with panning -- no fixed clip can remove it.

The fix (core/leaflet/tileSnap.ts) snaps every tile box to the device grid once
the map settles, then grows the later-painted tile one device pixel over each
shared edge so its opaque interior owns the boundary pixel. This guard pins
that invariant in device pixels: after the snap every tile edge is an integer,
and with the snap's inline adjustment cleared at least one edge is not (so the
guard is not vacuous).

The page is rendered at device scale factor 2.2, which models the user's
110% browser zoom × 200% display scale: browser zoom is already part of
`devicePixelRatio`, so this is the ratio the runtime actually reads. CSS zoom
is deliberately not used -- it changes the rendered scale without changing
`devicePixelRatio`, so the snap cannot see it (that mismatch was the bug in
the earlier clip attempt).

It cannot assert the visible seam itself: in this Chromium the tile edge is
composited fully opaque at every measured phase (the boundary device pixel
reads pure tile colour, single and stacked tile layers alike), so a
seam-visibility assertion would pass with or without the fix. The seam was
observed in the user's own browser on the RTD quickstart page; this guard pins
the geometry the fix enforces.
"""

from __future__ import annotations

import base64
import io

import folium
import pytest
from conftest import _inject_window_map, _js, snippet

from foliplus import LayerControl


def _tile_data_uri(color=(0, 0, 0)) -> str:
    """An opaque 256x256 PNG of *color* as a data URI.

    Tile-sized on purpose: a 1x1 image is stretched 256x and samples outside
    its single texel, which is not how a real tile rasterizes.
    """
    from PIL import Image

    buffer = io.BytesIO()
    Image.new("RGB", (256, 256), color).save(buffer, "PNG")
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode()


def _make_page(browser, tmp_path, device_scale_factor, zoom=None, tile_color=(0, 0, 0)):
    """A folium map with solid tiles, at *device_scale_factor* and *zoom*."""
    m = folium.Map(location=[20, 0], zoom_start=3, tiles=None)
    folium.TileLayer(tiles=_tile_data_uri(tile_color), attr="solid").add_to(m)
    # The snap lives in the shared runtime, which ships with the control
    # header, so the page needs a foliplus control even though tiles are not a
    # control concern.
    LayerControl().add_to(m)
    html_path = tmp_path / f"tile_snap_{device_scale_factor}_{zoom}.html"
    # window.map lets the guard fire a settled map event to force a fresh snap.
    html_path.write_text(_inject_window_map(m.get_root().render()), encoding="utf-8")
    page = browser.new_page(
        device_scale_factor=device_scale_factor,
        viewport={"width": 1400, "height": 1000},
    )
    page.goto(f"file://{html_path}", wait_until="domcontentloaded")
    # No tile fade in the fixture: a tile at opacity < 1 lets the surface behind
    # it show through, which is a different defect from the edge seam (and it
    # would make pixel sampling time-dependent).
    page.add_style_tag(content="img.leaflet-tile { transition: none !important; }")
    page.wait_for_function(
        "() => [...document.querySelectorAll('img.leaflet-tile')].filter("
        "t => t.complete && t.naturalWidth > 0).length >= 9",
        timeout=10_000,
    )
    # Wait for the fade-in to finish: a tile at opacity < 1 lets the surface
    # behind the layer show through, which is not the seam under test.
    page.wait_for_function(
        "() => [...document.querySelectorAll('img.leaflet-tile')].every("
        "t => t.complete && getComputedStyle(t).opacity === '1')",
        timeout=10_000,
    )
    if zoom:
        # CSS zoom is a second scale factor on top of dpr: the snap must convert
        # its screen-space measurement back to layout units (a write in screen
        # units would be zoomed twice).
        page.evaluate(f"() => {{ document.documentElement.style.zoom = '{zoom}'; }}")
    page.evaluate(snippet("common/fire_moveend"))
    page.wait_for_timeout(200)
    return page


#: Blink quantizes layout to 1/64 CSS px (LayoutUnit), so a snapped edge can
#: still miss the device grid by one LayoutUnit -- 0.0156 CSS px, 0.034 device
#: px at dsf 2.2. That is 3% of a pixel of coverage, far below visibility.
_LAYOUT_UNIT_DEVICE = 0.05


def _fractional_edges(geometry, tolerance=_LAYOUT_UNIT_DEVICE):
    """Tile edges that are not on the device grid, and the tiles measured."""
    edges = []
    for tile in geometry["tiles"]:
        for side in ("left", "top", "right", "bottom"):
            offset = abs(tile[side] - round(tile[side]))
            if offset > tolerance:
                edges.append((side, round(tile[side], 2), round(offset, 2)))
    return edges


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
            # Outward rounding can only make neighbours overlap: a positive
            # gap (uncovered surface) is the exact defect the snap removes.
            assert snapped["gaps"], "no neighbouring tile pair measured"
            # Nearest rounding puts both tiles of a pair on the SAME device
            # pixel boundary (no uncovered surface), and the later tile is
            # then grown one device pixel over it (so the pair distance is
            # -1, plus the LayoutUnit residual).
            assert max(snapped["gaps"]) <= _LAYOUT_UNIT_DEVICE, (
                f"neighbours must not leave a gap: "
                f"{sorted(snapped['gaps'], reverse=True)[:6]}"
            )
            assert min(snapped["gaps"]) >= -3 - 0.2, (
                f"overlap must stay within one source pixel (3 device px at "
                f"2.2): {sorted(snapped['gaps'])[:6]}"
            )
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


class TestTileSnapCssZoomBrowser:
    def test_css_zoom_snaps_in_layout_units(self, browser, tmp_path):
        """A CSS-zoomed page still lands on the device grid.

        `getBoundingClientRect` reports screen px (zoom applied) while margins
        and width are layout px (zoom applied again by the browser), so the
        snap must divide its deltas by the zoom. Without that the boxes drift
        by `(zoom - 1) x offset` every pass.

        The conversion itself is pinned by the unit test "converts the measured
        delta from screen to layout units" (test/js/core/leaflet/tileSnap.test.ts):
        forcing the scale to 1 there turns it RED. This guard only checks the
        end-to-end result, because a pixel-level clear/re-snap comparison under
        CSS zoom is phase-dependent and would not be a reliable RED control.
        """
        page = _make_page(browser, tmp_path, 2, zoom=1.1)
        try:
            geometry = page.evaluate(_js("BaseControl/tile_seam_probe"), {})
            assert geometry["dpr"] == 2, geometry
            assert len(geometry["tiles"]) >= 9, geometry
            # The zoom is estimated from integer-rounded layout widths, so
            # the residual is one device pixel at most (0.11 measured); the
            # production path (browser zoom folded into dpr) is pinned to one
            # LayoutUnit by TestTileSnapBrowser.
            assert _fractional_edges(geometry, tolerance=0.2) == [], (
                f"every tile edge must be a device pixel under CSS zoom, got "
                f"{_fractional_edges(geometry, tolerance=0.2)[:6]}"
            )
            assert geometry["gaps"], "no neighbouring tile pair measured"
            # The zoom is estimated from integer-rounded layout widths, so the
            # residual can be a fraction of a device pixel larger than one
            # LayoutUnit here; 0.14 measured. The pair distance itself is -1
            # device pixel (the later tile covers the shared edge).
            assert max(geometry["gaps"]) <= 0.2, (
                f"neighbours must not leave a gap: "
                f"{sorted(geometry['gaps'], reverse=True)[:6]}"
            )
            assert min(geometry["gaps"]) >= -3 - 0.2, (
                f"overlap must stay within one source pixel (3 device px at "
                f"2.2): {sorted(geometry['gaps'])[:6]}"
            )
        finally:
            page.close()


def _edge_profiles(page):
    """Boundary-pixel luminance profiles between horizontal tile neighbours.

    One (device edge x, fractional phase, seven luminances centred on the
    shared edge) per adjacent pair that lies fully inside the screenshot.
    """
    from PIL import Image

    page.wait_for_function(
        "() => [...document.querySelectorAll('img.leaflet-tile')].every("
        "t => getComputedStyle(t).opacity === '1')",
        timeout=10_000,
    )
    geometry = page.evaluate(_js("BaseControl/tile_seam_probe"), {})
    dpr = geometry["dpr"]
    img = Image.open(io.BytesIO(page.screenshot())).convert("RGB")
    tiles = sorted(geometry["tiles"], key=lambda t: (round(t["top"]), t["left"]))
    out = []
    for a in tiles:
        for b in tiles:
            if a is b:
                continue
            if abs(a["top"] - b["top"]) < 1 and abs(b["left"] - a["right"]) < 5:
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


class TestTileBlendSeamBrowser:
    def test_no_bright_line_between_tiles(self, browser, tmp_path):
        """The shared edge pixel composites to the tile colour, not their sum.

        Leaflet's CSS gives tiles `mix-blend-mode: plus-lighter` (a Chromium
        tile-fade workaround). At a fractional device scale two neighbours can
        each cover the boundary pixel partially, and additive blending sums
        their brightness into a one-device-pixel light line. foliplus overrides
        the blend to normal; this pins both the computed mode and the boundary
        pixel.

        The pixel-level RED controls (additive blend, cleared snap, fixed clip)
        live in TestTileSeamPixelDeathBrowser; this class keeps the steady-state
        flatness and the computed blend mode.
        """
        page = _make_page(browser, tmp_path, 2, zoom=1.1, tile_color=(128, 128, 128))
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
            # The RED-able half: Leaflet's additive mode must not come back
            # (a Leaflet upgrade or a dropped override would restore it).
            blends = page.evaluate(
                "() => [...document.querySelectorAll('img.leaflet-tile')]"
                ".map(t => getComputedStyle(t).mixBlendMode)"
            )
            assert blends and set(blends) == {"normal"}, blends
        finally:
            page.close()


class TestTileSeamPixelDeathBrowser:
    """The shared edge pixel must be owned by one opaque tile.

    GREEN: the later-painted tile is grown one source pixel over the shared
    edge, so the boundary pixel is covered by its opaque interior. The three
    RED controls each restore a defect the mechanism removes: Leaflet's
    additive blend, the un-snapped fractional phase, and the old fixed clip.
    """

    def _span(self, profiles):
        return max((max(p) - min(p) for _, _, p in profiles), default=0)

    def test_the_shared_edge_pixel_has_one_owner(self, browser, tmp_path):
        # Grey tiles: an additive blend of two edges is visibly brighter, while
        # black-on-black would hide the RED.
        page = _make_page(browser, tmp_path, 2.2, tile_color=(128, 128, 128))

        def inject(css):
            page.evaluate(
                "(css) => { let s = document.getElementById('injected');"
                " if (!s) { s = document.createElement('style');"
                " s.id = 'injected'; document.head.appendChild(s); }"
                " s.textContent = css; }",
                css,
            )

        def clear_style():
            page.evaluate("() => document.getElementById('injected')?.remove()")

        def resnap():
            page.evaluate(snippet("common/fire_moveend"))
            page.wait_for_timeout(600)

        try:
            resnap()
            green = _edge_profiles(page)
            assert green, "no neighbouring tile pair measured"
            assert self._span(green) <= 2, f"GREEN boundary must be flat: {green[:3]}"

            # RED 1: Leaflet's additive blend must brighten the overlap.
            inject(
                ".leaflet-container img.leaflet-tile "
                "{ mix-blend-mode: plus-lighter !important; }"
            )
            red1 = _edge_profiles(page)
            clear_style()
            assert self._span(red1) > 8, (
                f"dropping the blend override must be RED: {red1[:3]}"
            )

            # RED 2: without the snap the phases are fractional.
            page.evaluate(_js("BaseControl/tile_seam_probe"), {"clear": True})
            red2 = _edge_profiles(page)
            resnap()
            assert self._span(red2) > 2, f"clearing the snap must be RED: {red2[:3]}"

            # RED 3: the old fixed clip opens the edge it tried to hide.
            page.evaluate(_js("BaseControl/tile_seam_probe"), {"clear": True})
            inject("img.leaflet-tile { clip-path: inset(0.5px 0 0 0.5px) !important; }")
            red3 = _edge_profiles(page)
            clear_style()
            resnap()
            assert self._span(red3) > 2, f"fixed clip must be RED: {red3[:3]}"

            green_again = _edge_profiles(page)
            assert self._span(green_again) <= 2, (
                f"re-snap must return to GREEN: {green_again[:3]}"
            )
        finally:
            page.close()


class TestTileSeamPhaseScanBrowser:
    @pytest.mark.parametrize("dsf", [2.2, 2.5])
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
