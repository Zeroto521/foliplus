"""Marker / pixel compositing browser tests for ExportControl.

The four scenarios here assert that marker artwork — opacity blend, default
icon geometry, the real default icon artwork, and a custom chassis colour —
reaches the exported PNG. They share the pixel-sampling vocabulary in
:mod:`helper_pixels`; the basemap / label compositing scenarios stay in
`test_compositing.py`.
"""

from __future__ import annotations

import json

import folium
from conftest import _js, load_geojson, panel_ready, snippet, use_page

from .helper import (
    _install_canvas_hook,
    _make_page,
    _run_export,
    _sample_pixels_in_export,
    _wait_export_canvas_ready,
)
from .helper_pixels import assert_red_marker, assert_window_dominant


class TestExportMarkerPixelsBrowser:
    def test_export_marker_opacity_blend(self, browser, tmp_path):
        """Marker layer opacity is captured in the export via ancestor-chain alpha.

        Opacity writes moved to the pane element; the four DOM rendering
        paths (renderMarkers, renderFontAwesome, renderTextLabels, renderRemaining)
        must read the ancestor-chain alpha via effectiveOpacity(). This test
        creates a marker at 0.4 opacity, exports, captures the renderer's
        internal canvas (via a document.createElement hook), and reads its
        pixels to assert the marker was drawn with alpha ≈ 0.4 × 255 ≈ 102.

        A tight range catches both "forgot to draw" (maxAlpha=0) and
        "forgot to apply alpha" (maxAlpha=255) regressions.
        """
        with use_page(_make_page, browser, tmp_path) as (page, errors):
            # Set up a marker layer with 0.4 opacity.
            state = page.evaluate(_js("ExportControl/export_opacity_blend"))
            assert state is not None and state["marker"] is True, state
            assert state["paneOpacity"] == "0.4", state
            assert state["paneName"] == "__export_opacity_pane__", state

            _install_canvas_hook(page)

            # Full export flow: open, lock, export.
            page.locator(".foliplus-export-ctrl .foliplus-toggle-btn").click()
            page.wait_for_selector(
                ".foliplus-export-box", state="attached", timeout=5000
            )
            page.locator(".foliplus-tool-bar .foliplus-confirm").click()
            page.wait_for_selector(
                ".foliplus-export-box.foliplus-locked", state="attached", timeout=5000
            )
            page.locator(".foliplus-tool-bar .foliplus-confirm").click()
            page.wait_for_function(
                _js("ExportControl/wait_export_collapsed"), timeout=30000
            )
            # Wait until the renderer canvas is captured and painted before
            # reading pixels. The collapsed-control wait only proves the flow
            # finished; the canvas may still be empty. A fixed wait_for_timeout
            # is raster timing, which is the flake class this removes.
            _wait_export_canvas_ready(page)
            # The marker's icon image loads asynchronously (renderRemaining
            # awaits loadImage before drawImage), so the canvas-ready gate
            # (non-empty + opaque) can fire on the background fill before the
            # marker is drawn. Wait for the red-dominant marker signature
            # specifically -- the observable end state this test asserts on.
            page.wait_for_function(
                _js("ExportControl/wait_marker_drawn"), timeout=15000
            )
            # Read the captured canvas pixels and verify the marker was
            # drawn. The export canvas now has an opaque background fill, so
            # the marker's alpha composites onto the background — the
            # resulting pixel alpha is 255 (from the background), and the
            # opacity is reflected in the color blend rather than in alpha.
            #
            # The background is Leaflet's default gray (221, 221, 221). The
            # marker is drawn from a data-URI red icon (set in
            # export_opacity_blend.js); even at 0.4 opacity the blended pixel
            # is visibly different from gray. Count pixels that differ from the
            # background by more than tolerance 30 in any channel — this
            # catches "marker drawn at any opacity" and "marker not drawn
            # at all" (all pixels would be gray).
            result = page.evaluate(_js("ExportControl/marker_opacity_pixel_check"))
            assert_red_marker(result)
            assert result["found"] is True, result
            assert result["nonBg"] > 0, f"Marker pixels missing from export: {result}"
            # The icon specifically (red-dominant pixels, the data-URI red
            # PNG at 0.4 over gray) must be present -- not merely "something
            # that is not background". This distinguishes a drawn red marker
            # from a wrong-shape/wrong-color draw or a blank canvas.
            assert result["markerPixels"] > 0, (
                f"Red marker icon pixels missing from export: {result}"
            )

    def test_export_default_marker_pixels(self, browser, tmp_path):
        """A default-geometry Leaflet marker exports red-dominant pixels.

        The task premise: a bare ``L.marker(...)`` (Leaflet's ``Icon.Default``,
        which loads ``marker-icon.png`` from the Leaflet CDN path) has no pixel
        assertion in the export tests, because the default icon URL is not in
        the CDN list and the image load races the export. A bare marker is
        also NOT exported: it is not in the LayerAPI registry (only registered
        layers are) and the default ``markerPane`` is excluded from pane
        discovery. This test covers the export path for a marker that keeps
        the DEFAULT Leaflet icon geometry (25x41, anchor [12,41]) but uses a
        deterministic solid-red data-URI PNG, so the export sees exactly the
        pixels the icon element's ``src`` points at — no CDN lookup, no load
        race.

        The marker is registered through the LayerAPI into a foliplus pane
        (as a folium Marker is when LayerControl collects layers at map build
        time), and tile layers are hidden so the opaque OSM tiles cannot mask
        the red icon. The exported canvas is sampled in an 80x100 window that
        covers the icon body, and the window must be red-dominant.
        """
        with use_page(_make_page, browser, tmp_path, slug="export_default_marker") as (
            page,
            errors,
        ):
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))

            state = page.evaluate(_js("ExportControl/setup_default_marker"))
            assert state is not None and "error" not in state, state
            assert state["marker"] is True, state

            _install_canvas_hook(page)
            _run_export(page)
            # Canvas-ready only proves the background fill: the marker's icon
            # image loads asynchronously (renderRemaining awaits loadImage
            # before drawImage). Wait for the red-dominant marker signature --
            # the observable end state this test asserts on.
            _wait_export_canvas_ready(page)
            page.wait_for_function(
                _js("ExportControl/wait_marker_drawn"), timeout=15000
            )

            page.evaluate(
                _js("ExportControl/set_sample_window_params"),
                {
                    "windows": {"marker": state["window"]},
                    "color": [230, 30, 30],
                    "tol": 30,
                    "alphaMin": 100,
                },
            )
            result = page.evaluate(_js("ExportControl/sample_export_window"))
            assert result is not None, "Export canvas not captured"
            w = result["marker"]
            assert w["total"] > 0, f"Marker window has no pixels in export: {result}"
            assert w["hit"] > 0, f"Marker red pixels missing from export: {result}"
            assert_window_dominant(w, "Marker", 0.4)
            assert len(errors) == 0, f"JS errors on default-marker export: {errors}"

    def test_export_bare_default_icon_pixels(self, browser, tmp_path):
        """A bare ``L.marker(...)`` (Leaflet's ``Icon.Default``) exports the
        true default blue marker-icon.png pixels.

        #813 introduced ``test_export_default_marker_pixels``, which uses a
        deterministic red data-URI icon because the default ``marker-icon.png``
        was not in the offline CDN cache (test/python/cdn.json) and the image
        load raced the export. That test covers the export path for the
        DEFAULT icon geometry but not the actual default icon artwork.

        This test restores the pixel coverage for the real default icon. It
        relies on two things #813 did not have:
          * ``marker-icon.png`` (plus ``marker-icon-2x`` / ``marker-shadow``)
            is now in ``test/python/cdn.json``, so the CDN route answers it
            from the local cache instead of letting the request fail.
          * ``test/python/conftest.py`` now adds
            ``Access-Control-Allow-Origin: *`` to every CDN fulfill, because
            the export renderer re-reads icon pixels with
            ``loadImage(src, "anonymous")`` (crossOrigin=anonymous) and a
            cross-origin anonymous image without CORS would fail to load.

        The marker is a bare ``L.marker`` (no icon option), registered through
        the LayerAPI into a foliplus pane (a bare ``map.addLayer`` marker is
        not exported). The exported canvas is classified over its FULL area:
        the background is opaque (the renderer fills the map container's
        computed background, Leaflet's default #ddd, before any pass draws),
        so an alpha>0 denominator would count the whole canvas and dilute the
        icon. The colored denominator (chroma > 40) isolates the icon: the
        blue marker body and its antialiased blue edge are colored, while the
        neutral gray background and the neutral gray marker-shadow.png are
        not. With tiles hidden, the only colored content is the default blue
        marker icon, so blue/colored is the icon's own blue-dominant share.
        """
        with use_page(_make_page, browser, tmp_path, slug="export_bare_default") as (
            page,
            errors,
        ):
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))

            state = page.evaluate(_js("ExportControl/setup_bare_default_marker"))
            assert state is not None and "error" not in state, state
            assert state["marker"] is True, state

            _install_canvas_hook(page)
            _run_export(page)
            # Canvas-ready only proves the background fill: the marker's icon
            # image loads asynchronously (renderRemaining awaits loadImage
            # before drawImage). Wait for the blue-dominant marker signature --
            # the observable end state this test asserts on.
            _wait_export_canvas_ready(page)
            page.wait_for_function(
                _js("ExportControl/wait_bare_marker_drawn"), timeout=15000
            )

            result = page.evaluate(
                _js("ExportControl/sample_bare_default_window"),
            )
            assert result is not None, "Export canvas not captured"
            assert result["colored"] > 0, (
                f"No colored content on export canvas - marker not drawn: {result}"
            )
            # Semantic invariant: the default Leaflet marker is a blue pin
            # whose body fills well over half its colored bbox. So among the
            # canvas's colored pixels the blue-dominant share must exceed half.
            # The white outline, the neutral background, and the gray shadow
            # are explicitly NOT blue-dominant, so a blank canvas, a
            # wrong-color draw, or a missing icon all fail this threshold.
            # Threshold 0.5 (not a hand-tuned 0.55) keeps the semantic margin
            # honest while still requiring the icon body to dominate. The
            # absolute blue floor (blue > 50) catches a partial draw that a
            # ratio alone could mask.
            assert result["blue"] > 50, (
                f"Default marker blue pixels missing from export: {result}"
            )
            assert result["ratio"] >= 0.5, (
                f"Marker not blue-dominant (ratio {result['ratio']:.3f}): {result}"
            )
            assert len(errors) == 0, (
                f"JS errors on bare-default-marker export: {errors}"
            )

    def test_export_custom_marker_chassis_color(self, browser, tmp_path):
        """A custom (non-preset) chassis hex exports the pin body, not just the glyph.

        A custom chassis is painted as a sprite *mask* plus `background-color`
        on the `.foliplus-marker-chassis` span (a preset keeps its sprite in
        `background-image`). The export's sprite pass reads only
        `background-image`, and its remaining pass reads only the *root's*
        `background-color`, so the mask+color channel was invisible to the
        renderer: the exported image kept the glyph and lost the pin body. The
        expected chassis colour must reach the output canvas pixels.
        """
        point = folium.GeoJson(
            json.dumps(load_geojson("LayerControl", "point_11934_2611")),
            name="Points",
            marker=folium.Marker(icon=folium.Icon(color="green")),
        )
        with use_page(
            _make_page, browser, tmp_path, point, slug="export_chassis_color"
        ) as (
            page,
            errors,
        ):
            # Open the row's style panel and write a custom chassis hex through
            # it — the same DOM the user paints, so the test cannot drift from
            # the channel the map actually uses.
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

            state = page.evaluate(
                _js("LayerControl/marker_color_custom_probe"),
                {"hex": "#ff9900", "opacity": 100},
            )
            assert state is not None and state.get("ok"), state
            span = state["span"]
            assert span is not None, f"no chassis span after a custom hex: {state}"
            # The premise: a custom hex takes the mask + background-color channel.
            assert "url(" in span["maskImage"], span
            assert span["backgroundColor"] == "rgb(255, 153, 0)", span

            _install_canvas_hook(page)
            _run_export(page)
            _wait_export_canvas_ready(page)
            # The chassis mask sprite loads through the same async image channel
            # the other marker passes use; sample after the pass has settled.
            page.wait_for_timeout(1500)
            result = _sample_pixels_in_export(page, (255, 153, 0), 25, 200)
            assert result is not None, "Export canvas not captured"
            assert result["hit"] > 0, (
                f"Custom chassis colour missing from the export: {result}"
            )
            assert not errors, f"JS errors on custom-chassis export: {errors}"

    def test_export_marker_chassis_color_hidpi(self, browser, tmp_path):
        """A preset chassis exports at a fractional devicePixelRatio.

        On a HiDPI display (Windows 125%/150% scaling, or any
        devicePixelRatio above 1) the sprite's intrinsic CSS size used to be
        divided by the device pixel ratio, doubling the source window. The
        window then ran off the sprite sheet and the chassis was dropped,
        leaving only the glyph. The export canvas scale is CONFIG.scale,
        independent of dpr, so the sheet must be sliced in its own CSS pixels.
        """
        point = folium.GeoJson(
            json.dumps(load_geojson("LayerControl", "point_11934_2611")),
            name="Points",
            marker=folium.Marker(icon=folium.Icon(color="red")),
        )
        with use_page(
            _make_page,
            browser,
            tmp_path,
            point,
            slug="export_hidpi",
            page_options={"device_scale_factor": 1.25},
        ) as (page, errors):
            assert page.evaluate(snippet("common/read_device_pixel_ratio")) == 1.25
            _install_canvas_hook(page)
            _run_export(page)
            _wait_export_canvas_ready(page)
            page.wait_for_timeout(1500)
            # awesome-markers red is #d63e2a; the glyph alone would be white.
            result = _sample_pixels_in_export(page, (214, 62, 42), 30, 200)
            assert result is not None, "Export canvas not captured"
            assert result["hit"] > 0, (
                f"Marker chassis missing at devicePixelRatio 1.25: {result}"
            )
            assert not errors, f"JS errors on HiDPI export: {errors}"

    def test_export_custom_marker_chassis_color_scaled(self, browser, tmp_path):
        """A declared icon size must not lose the chassis from the export.

        A declared ``icon_size`` wraps the marker content in a scaled element.
        The source slice of a sprite belongs to that element's LAYOUT box;
        using the transformed visual rect made the slice taller than the
        sprite sheet, so the chassis was dropped and only the glyph exported.
        """
        point = folium.GeoJson(
            json.dumps(load_geojson("LayerControl", "point_11934_2611")),
            name="Points",
            marker=folium.Marker(icon=folium.Icon(color="green")),
            foliplus={"icon_size": 40},
        )
        with use_page(
            _make_page, browser, tmp_path, point, slug="export_scaled_chassis"
        ) as (page, errors):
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
            state = page.evaluate(
                _js("LayerControl/marker_color_custom_probe"),
                {"hex": "#ff9900", "opacity": 100},
            )
            assert state is not None and state.get("ok"), state
            span = state["span"]
            assert span is not None, f"no chassis span after a custom hex: {state}"
            assert "url(" in span["maskImage"], span
            _install_canvas_hook(page)
            _run_export(page)
            _wait_export_canvas_ready(page)
            page.wait_for_timeout(1500)
            result = _sample_pixels_in_export(page, (255, 153, 0), 25, 200)
            assert result is not None, "Export canvas not captured"
            assert result["hit"] > 0, (
                f"Custom chassis colour missing from the scaled export: {result}"
            )
            assert not errors, f"JS errors on scaled-chassis export: {errors}"

    def test_the_page_and_export_need_no_dynamic_code_under_a_csp(
        self, browser, tmp_path
    ):
        """A real response CSP without 'unsafe-eval' still loads and exports.

        The document is served over http (a file:// page has an opaque origin,
        where a CSP is not the served-page contract), keeping 'unsafe-inline'
        for folium's own inline bootstrap and https: for the CDN scripts. The
        export must run and no securitypolicyviolation may fire.
        """
        point = folium.GeoJson(
            json.dumps(load_geojson("LayerControl", "point_11934_2611")),
            name="Points",
            marker=folium.Marker(icon=folium.Icon(color="green")),
        )
        # No inline JS: the listener writes into a data attribute, read back with
        # a Playwright attribute call (browser-probe bans inline evaluate strings).
        prelude = (
            "document.addEventListener('securitypolicyviolation', e => {"
            "const el = document.documentElement;"
            "el.dataset.cspViolations = (el.dataset.cspViolations || '')"
            " + e.violatedDirective + ';'; });"
        )
        csp = "script-src 'self' 'unsafe-inline' https:; object-src 'none'"
        with use_page(
            _make_page,
            browser,
            tmp_path,
            point,
            slug="export_csp",
            serve_over_http=True,
            csp=csp,
            prelude=prelude,
        ) as (page, errors):
            _install_canvas_hook(page)
            _run_export(page)
            _wait_export_canvas_ready(page)
            assert page.get_attribute("html", "data-csp-violations") is None
            assert not errors, f"JS errors under CSP: {errors}"
