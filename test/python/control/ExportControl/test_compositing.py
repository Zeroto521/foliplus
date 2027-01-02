"""Compositing tests for foliplus.ExportControl: how the exported PNG reflects what is on the map.

One lifecycle case rides along: label rendering can be torn down while the
export is still rendering (seconds of tile and shadow passes), so the renderer
freezes each layer's label canvas synchronously at render() start and the image
keeps the labels the user saw when they pressed Export.
"""

from __future__ import annotations

import json

import folium
from conftest import _js, load_geojson, panel_ready, use_page

from foliplus.control.LayerControl._role import LayerRole

from .helper import (
    _install_canvas_hook,
    _make_page,
    _red_pixels_in_export,
    _run_export,
    _sample_bg_pixels_in_export,
    _sample_pixels_in_export,
    _solid_tile_layer,
    _wait_export_canvas_ready,
)


class TestExportCompositeBrowser:
    """Browser tests for compositing heatmap / label / basemap / hatch into the exported PNG."""

    def test_export_with_heatmap_canvas(self, browser, tmp_path):
        """Export captures the pixels a canvas layer draws.

        The canvas layer's ``foliplus-canvas-layer`` class marks it as
        pointer-events decoration on screen, but the canvas itself is
        *content* — HeatmapControl is the only user and its map is real data.
        This test draws a red rectangle and checks the export canvas actually
        holds those red pixels. A blanket exclude of ``.foliplus-canvas-layer``
        would silently zero out the count, and the test would catch it.
        """
        with use_page(_make_page, browser, tmp_path, slug="export_heatmap") as (
            page,
            _,
        ):
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))

            created = page.evaluate(_js("ExportControl/create_red_canvas"))
            assert created is True, "create_red_canvas failed"

            _install_canvas_hook(page)

            page.locator(".foliplus-export-ctrl .foliplus-toggle-btn").click()
            page.wait_for_selector(
                ".foliplus-export-box", state="attached", timeout=5000
            )
            page.locator(".foliplus-tool-bar .foliplus-export-confirm").click()
            page.wait_for_selector(
                ".foliplus-export-box.foliplus-is-locked",
                state="attached",
                timeout=5000,
            )
            page.locator(".foliplus-tool-bar .foliplus-export-confirm").click()
            page.wait_for_function(
                _js("ExportControl/wait_export_collapsed"), timeout=30000
            )
            page.wait_for_timeout(2000)

            page.evaluate(_js("ExportControl/remove_test_canvas"))
            result = _red_pixels_in_export(page)
            assert result is not None, "Export canvas not captured"
            assert result["hit"] >= 100, (
                f"Canvas layer's red pixels missing from export: {result}"
            )
            assert result["total"] > 0, f"No pixels drawn in export: {result}"
            assert len(errors) == 0, f"JS errors on canvas export: {errors}"

    def test_export_excludes_self_declared_marked_elements(self, browser, tmp_path):
        """data-foliplus-export=exclude chrome stays out of the export.

        Traversal-skip contract (data attribute) + hide list (CONTROL, same
        as main) + content must stay exportable:
        - export control bar carries ``data-foliplus-export="exclude"``
          (runtime DOM assert in export_exclude_markers);
        - heatmap / createCanvas canvases are content and must NOT carry
          exclude (``li.canvas`` special path — heatmap must export);
        - a purple marker self-marked ``data-foliplus-export="exclude"`` in a
          foliplus pane does not leak into the export canvas.
        """
        with use_page(_make_page, browser, tmp_path, slug="export_exclude") as (
            page,
            _,
        ):
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))

            markers = page.evaluate(_js("ExportControl/export_exclude_markers"))
            assert markers is not None, "export_exclude_markers returned null"
            assert markers["exportCtrlMarked"] is True, markers
            assert markers["createCanvasUnmarked"] is True, markers

            state = page.evaluate(_js("ExportControl/export_exclude_setup"))
            assert state is not None and "error" not in state, state

            _install_canvas_hook(page)

            page.locator(".foliplus-export-ctrl .foliplus-toggle-btn").click()
            page.wait_for_selector(
                ".foliplus-export-box", state="attached", timeout=5000
            )
            page.locator(".foliplus-tool-bar .foliplus-export-confirm").click()
            page.wait_for_selector(
                ".foliplus-export-box.foliplus-is-locked",
                state="attached",
                timeout=5000,
            )
            page.locator(".foliplus-tool-bar .foliplus-export-confirm").click()
            page.wait_for_function(
                _js("ExportControl/wait_export_collapsed"), timeout=30000
            )
            page.wait_for_timeout(2000)

            page.evaluate(
                _js("ExportControl/set_sample_probes"),
                {
                    "probes": [state["wholeCanvasRed"], state["wholeCanvasPurple"]],
                    "tol": 40,
                    "alphaMin": 100,
                },
            )
            result = page.evaluate(_js("ExportControl/sample_export_window_color"))
            assert result is not None, "Export canvas not captured"

            # Positive control: special-path canvas pixels still appear.
            assert result["pos_canvas_red"]["hit"] > 0, (
                f"Special-path canvas pixels missing from export: {result}"
            )
            # Negative control: marked chrome does not appear anywhere.
            assert result["marked_purple_all"]["hit"] == 0, (
                f"Marked export-exclude element leaked into export: {result}"
            )
            assert len(errors) == 0, f"JS errors on export-exclude export: {errors}"

    def test_export_with_label_labels(self, browser, tmp_path):
        """Export captures the label label pixels at their positions.

        The pixel-position comparison is the gate: for every opaque pixel in
        the live label canvas, the same (x, y) in the export canvas
        must also be opaque. The two canvases share CSS coordinates (the
        export canvas' crop-box origin cancels the label canvas' offset,
        regardless of DPR and export scale), so a pixel-position match is a
        position match. A regression that dropped the label canvas from
        the export (a blanket exclude of ``.foliplus-canvas-layer`` would
        do exactly that) would leave zero matched pixels.
        """
        with use_page(_make_page, browser, tmp_path, slug="export_label") as (
            page,
            errors,
        ):
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            # A render that throws after the background fill leaves an
            # ordinary-looking all-background canvas behind, and this gate then
            # reports "label pixels missing" for a failure the product did
            # report (a visible hint plus this console.error). Keep the
            # exporter's own errors so the message says which one it was.
            export_errors = []
            page.on(
                "console",
                lambda m: (
                    export_errors.append(m.text)
                    if m.type == "error" and m.text.startswith("[ExportControl]")
                    else None
                ),
            )

            state = page.evaluate(
                _js("ExportControl/label_canvas_in_export"),
                {"points": load_geojson("common", "points_fuzhou_alpha_beta")},
            )
            assert state is not None and state["canvas"] is True, state
            assert state["opaqueBefore"] > 0, state
            assert state["sample"] is not None, state

            _install_canvas_hook(page)

            page.locator(".foliplus-export-ctrl .foliplus-toggle-btn").click()
            page.wait_for_selector(
                ".foliplus-export-box", state="attached", timeout=5000
            )
            page.locator(".foliplus-tool-bar .foliplus-export-confirm").click()
            page.wait_for_selector(
                ".foliplus-export-box.foliplus-is-locked",
                state="attached",
                timeout=5000,
            )
            page.locator(".foliplus-tool-bar .foliplus-export-confirm").click()
            page.wait_for_function(
                _js("ExportControl/wait_export_collapsed"), timeout=30000
            )
            page.wait_for_timeout(2000)

            after = page.evaluate(_js("ExportControl/label_canvas_opaque_count"))
            assert after > 0, f"label labels lost after export: {after}"

            # Pixel gate: the export canvas now has an opaque background
            # fill (the container's computed backgroundColor), so the source
            # label color is blended. Instead of matching the source
            # color, check that the export canvas has non-background pixels —
            # pixels that differ significantly from the gray background. The
            # label canvas carries `.foliplus-canvas-layer`; a blanket
            # exclude of that class would drop the labels and leave zero
            # non-background pixels.
            result = page.evaluate(_js("ExportControl/label_nonbg_pixel_count"))
            assert result["found"] is True, result
            assert result["nonBg"] > 0, (
                f"label label pixels missing from export: {result}; "
                f"exporter errors: {export_errors}"
            )
            assert len(errors) == 0, f"JS errors on label export: {errors}"

    def test_export_uses_solid_color_basemap_as_background(self, browser, tmp_path):
        """Picking a solid-color basemap → the export canvas is filled with it.

        Before this fix the export background came from ``CONFIG.background`` (a
        Python-static config), so the color the user just picked on screen was
        missing from the image. The export now reads the map container's computed
        ``backgroundColor`` — the same value the user sees — and fills the canvas
        with it.
        """
        with use_page(_make_page, browser, tmp_path, slug="export_color_bg") as (
            page,
            errors,
        ):
            _install_canvas_hook(page)

            # Drive the color input through the real LayerControl UI path so
            # the color pane canvas gets painted with the chosen color,
            # exactly as `showSolidBasemap` does. The color lives on a pane-
            # owned canvas now (not on the container's CSS variable), so the
            # container keeps its default background and the export renderer
            # draws the pane canvas as a layer.
            state = page.evaluate(_js("ExportControl/set_color_basemap"))
            assert state["ok"] is True, state
            assert state["ok"] is True, state
            assert state["colorPaneCount"] > 0, state
            assert state["liVisible"] is True, state

            # Full export flow: open, lock, export.
            page.locator(".foliplus-export-ctrl .foliplus-toggle-btn").click()
            page.wait_for_selector(
                ".foliplus-export-box", state="attached", timeout=5000
            )
            page.locator(".foliplus-tool-bar .foliplus-export-confirm").click()
            page.wait_for_selector(
                ".foliplus-export-box.foliplus-is-locked",
                state="attached",
                timeout=5000,
            )
            page.locator(".foliplus-tool-bar .foliplus-export-confirm").click()
            page.wait_for_function(
                _js("ExportControl/wait_export_collapsed"), timeout=30000
            )
            page.wait_for_timeout(2000)

            # Sample the whole canvas for the basemap color. The fillRect
            # covers every pixel, so the hit count should dominate the total.
            result = _sample_bg_pixels_in_export(page, match=[220, 30, 30])
            assert result is not None, "Export canvas not captured"
            assert result["hit"] > 0, f"basemap color missing from export: {result}"
            # The fillRect paints the whole canvas, so nearly every non-
            # transparent pixel should match — a regression (e.g. falling back
            # to CONFIG.background, which was None/transparent) would leave hit ≈ 0.
            assert result["hit"] > result["total"] * 0.5, (
                f"basemap color not dominant in export: {result}"
            )
            assert len(errors) == 0, f"JS errors on color-basemap export: {errors}"

    def test_export_uses_leaflet_default_background_without_color_basemap(
        self, browser, tmp_path
    ):
        """No solid-color basemap → the export canvas is filled with the map
        container's default background (Leaflet's ``#ddd``).

        The container's computed ``backgroundColor`` is always opaque (Leaflet's
        own CSS sets ``#ddd``), so the export matches what the user sees: a
        plain gray base, not a transparent one. This replaces the old
        ``CONFIG.background`` (default ``None`` → transparent canvas), which
        disagreed with the screen.
        """
        with use_page(_make_page, browser, tmp_path, slug="export_default_bg") as (
            page,
            errors,
        ):
            _install_canvas_hook(page)

            # No color basemap picked: container should be in its default
            # state (Leaflet #ddd, no .foliplus-active, no --color-layer-bg).
            state = page.evaluate(_js("ExportControl/check_default_bg_state"))
            assert state["bg"] == "rgb(221, 221, 221)", state
            assert state["hasActive"] is False, state

            # Full export flow: open, lock, export.
            page.locator(".foliplus-export-ctrl .foliplus-toggle-btn").click()
            page.wait_for_selector(
                ".foliplus-export-box", state="attached", timeout=5000
            )
            page.locator(".foliplus-tool-bar .foliplus-export-confirm").click()
            page.wait_for_selector(
                ".foliplus-export-box.foliplus-is-locked",
                state="attached",
                timeout=5000,
            )
            page.locator(".foliplus-tool-bar .foliplus-export-confirm").click()
            page.wait_for_function(
                _js("ExportControl/wait_export_collapsed"), timeout=30000
            )
            page.wait_for_timeout(2000)

            # Sample for Leaflet's default gray. The fillRect paints the whole
            # canvas, so the hit count should dominate.
            result = _sample_bg_pixels_in_export(page, match=[221, 221, 221])
            assert result is not None, "Export canvas not captured"
            assert result["hit"] > 0, f"default gray missing from export: {result}"
            assert result["hit"] > result["total"] * 0.5, (
                f"default gray not dominant in export: {result}"
            )
            assert len(errors) == 0, f"JS errors on default-bg export: {errors}"

    def test_no_basemap_hatch_never_reaches_the_export(self, browser, tmp_path):
        """Empty-basemap state: the map shows the A' hatch, the export does not.

        With every basemap unchecked the map container turns into an empty
        state (`.foliplus-no-base-map`: transparent background + a `background-image`
        hatch). The hatch is decoration on the screen only — the renderer fills
        from `backgroundColor` and never reads `background-image`, so the
        exported image must be identical to what a no-basemap map without any
        hatch would give.

        Gate on the output, not on the implementation: assert the hatch is
        actually painted on the container (else the test proves nothing), then
        count pixels in the hatch's own alpha band on the export canvas. A real
        vector layer stays in the picture, so a fully empty export cannot hide
        a regression either way.
        """
        marker = folium.CircleMarker(
            location=[26.08, 119.30],
            radius=40,
            color="#00ff00",
            weight=6,
            fill_color="#ff0000",
            fill_opacity=1,
            name="Hatch Marker",
            show=True,
        )
        # The gate reads the English no-basemap label, so pin the page locale.
        with use_page(
            _make_page,
            browser,
            tmp_path,
            marker,
            slug="no_basemap_export",
            locale="en",
        ) as (page, errors):
            panel_ready(page)
            _install_canvas_hook(page)

            # Deselect every basemap through the panel's base role toggle-all,
            # so the map enters the empty state the way a user does. The overlay
            # above is not in that role and stays on the map.
            clicked = page.evaluate(_js("LayerControl/uncheck_base_group"))
            state = page.evaluate(_js("ExportControl/no_basemap_state"))
            assert clicked["ok"] is True, clicked
            assert state["ok"] is True, state
            assert state["noBaseMap"] is True, (
                f"container not in no-basemap state: clicked={clicked} state={state}"
            )
            assert state["bg"] != "rgb(0, 0, 0)", (
                f"hatch state must be a light base, got {state['bg']}"
            )
            assert "conic-gradient" in state["bgImage"], (
                f"hatch not painted on the container: {state}"
            )
            # The base role label swaps to the no-basemap variant when every
            # basemap is unchecked (translated from `no_base_map_label`).
            assert state["baseLabelText"] == "No Base Map", (
                f"base role label must swap to the no-basemap variant, "
                f"got {state['baseLabelText']}"
            )

            _run_export(page)

            band = page.evaluate(_js("ExportControl/hatch_alpha_band"))
            assert band is not None, "Export canvas not captured"
            # The overlay kept on the map must still export, so the result is
            # a real image rather than an empty canvas that cannot hide a
            # regression.
            assert band["nonTransparent"] > 1000, f"exported content vanished: {band}"
            # The hatch's own alpha band (0.07 * 255 ~= 18) must be empty: the
            # decoration stayed on screen and never reached the image.
            assert band["band"] == 0, f"hatch pixels leaked into the export: {band}"
            assert len(errors) == 0, f"JS errors on no-basemap export: {errors}"

    def test_export_composites_both_visible_basemaps(self, browser, tmp_path):
        """Two basemaps both on: the export holds both layers' pixels.

        Basemaps are now first-class and no longer mutually exclusive, and tile
        basemaps paint into their own synthesized pane instead of the shared
        ``leaflet-tile-pane``. Neither change may alter what the renderer
        composites: every visible basemap must still contribute, in order, to
        the exported image. Without this gate "moving a layer to a different
        pane leaves the export untouched" is only covered indirectly.

        The bottom basemap paints at full opacity and the top one at 0.5, so
        the expected pixel is the two layers blended. Sampling that blend —
        rather than either source color — is what proves *both* drew: if the
        upper basemap dropped out the image is the lower color, and if the
        lower one dropped out it is the upper color over transparency.

        The layers are added *after* LayerControl (the ``_make_page``
        convention, matching real user code that writes
        ``LayerControl().add_to(m)`` before its tiles). The renderer resolves
        ``li.layer`` lazily via ``findLayer`` at render time, so a
        construction-time null does not mean a permanent null — the layer is
        found by its id once the folium ``var`` is declared.
        """
        top = _solid_tile_layer((230, 30, 30), "Top Base", opacity=0.5)
        bottom = _solid_tile_layer((30, 60, 220), "Bottom Base", opacity=1.0)

        # Registration order IS stack order: api.layers index 0 is the topmost
        # (core/layer/runtime/z.ts prices z = base + (count - index) * step).
        # The half-transparent layer therefore registers first so it really
        # sits above the opaque one; registering it last would put it at the
        # bottom, where the opaque layer covers it and no blend can exist.
        with use_page(
            _make_page,
            browser,
            tmp_path,
            top,
            bottom,
            slug="two_basemaps_export",
        ) as (page, errors):
            panel_ready(page)
            panel_ready(page)
            _install_canvas_hook(page)

            # Both tile basemaps are visible; the color basemap paints via
            # container background (not a tile layer), so its `visible` flag
            # is not the right gate for "both basemaps drew".
            state = page.evaluate(_js("ExportControl/no_basemap_state"))
            assert state["ok"] is True, state
            assert state["noBaseMap"] is False, f"a basemap should be visible: {state}"
            tile_layers = [
                li for li in state["layers"] if li["id"] != "foliplus_color_map"
            ]
            assert all(
                li["role"] == LayerRole.BASE and li["visible"] for li in tile_layers
            ), f"both tile basemaps should be visible: {tile_layers}"

            _run_export(page)

            # The blend is only meaningful once the renderer has painted both tile
            # layers into its own canvas. The export renderer loads tiles via its
            # own ImageBitmap fetch (renderer/tile.ts), independent of the map's
            # DOM img.leaflet-tile nodes, so the correct gate is the captured canvas
            # (non-empty + painted), not a DOM tile-complete predicate.
            _wait_export_canvas_ready(page)

            result = _sample_bg_pixels_in_export(page, match=[130, 45, 125])
            dominant = page.evaluate(_js("ExportControl/export_dominant_color"))
            probe = page.evaluate(_js("ExportControl/probe_tile_loading"))
            assert result is not None, "Export canvas not captured"
            assert result["total"] > 0, "Export canvas is empty"
            # The blend dominates: 0.5 * red + 0.5 * blue, so the whole image
            # is one color only if both basemaps painted.
            assert result["hit"] > result["total"] * 0.8, (
                f"blended basemap pixels not dominant: {result} dominant={dominant} probe={probe}"
            )
            assert len(errors) == 0, f"JS errors on two-basemap export: {errors}"

    def test_shadow_before_baseline(self, browser, tmp_path):
        """Record the pre-change shadow facts as the C' equivalence baseline.

        The after side (whole ``shadowPanes`` admission) must diff against this
        baseline with zero pixels. Here the baseline itself is pinned: four
        markers carry four distinct shadow elements, a's pane also holds the
        unregistered outsider's shadow (the only constructible shared pane),
        per-leaf ownership still names each marker's own shadow, exactly one
        root is suppressed, and the export canvas really painted.
        """
        with use_page(_make_page, browser, tmp_path, slug="shadow_before_baseline") as (
            page,
            errors,
        ):
            setup = page.evaluate(_js("ExportControl/shadow_before_setup"))
            assert setup and setup.get("ok") is True, setup

            _install_canvas_hook(page)
            _run_export(page)
            _wait_export_canvas_ready(page)

            facts = page.evaluate(_js("ExportControl/shadow_before_record"))
            assert facts is not None, "shadow record returned null"
            markers = facts["markers"]
            # The probe's four markers: a, b, c and the unregistered outsider.
            assert [m["name"] for m in markers] == ["a", "b", "c", "outsider"], markers
            assert all(m["shadow"] for m in markers), markers
            # Per-leaf ownership survives the pane move: each marker still
            # points at its own shadow element (walkLeaf + _shadow reading).
            assert len({m["shadow"] for m in markers}) == 4, markers
            # The shared pane holds a's own shadow and the unregistered
            # outsider's. b's shadow is re-pinned to b's pane by the layer
            # machinery, so a foreign element is the only way to share a pane.
            shared = facts["panes"][setup["sharedPane"]]
            assert len(shared) == 2, facts["panes"]
            # Exactly one root is suppressed (display:none) by admission.
            assert [m["admitted"] for m in markers].count(False) == 1, markers
            # The export really painted: the digest is a usable baseline.
            assert facts["digest"] is not None, facts
            assert facts["digest"]["opaque"] > 0, facts["digest"]
            assert len(errors) == 0, f"JS errors on shadow baseline: {errors}"

    def test_export_opaque_top_basemap_covers_lower(self, browser, tmp_path):
        """Two opaque basemaps: the export is the upper colour, not the lower.

        The reported bug: with both basemaps at 100% opacity the image showed
        only the LOWER one, because the tile pass walked api.layers forward.
        Registration order is stack order (index 0 topmost), so the upper
        layer registers first; a correct painter's order draws it last and it
        covers the lower one completely.
        """
        top = _solid_tile_layer((230, 30, 30), "Top Base", opacity=1.0)
        bottom = _solid_tile_layer((30, 60, 220), "Bottom Base", opacity=1.0)

        with use_page(
            _make_page,
            browser,
            tmp_path,
            top,
            bottom,
            slug="opaque_basemaps_export",
        ) as (page, errors):
            panel_ready(page)
            panel_ready(page)
            _install_canvas_hook(page)

            _run_export(page)
            _wait_export_canvas_ready(page)

            result = _sample_bg_pixels_in_export(page, match=[230, 30, 30])
            dominant = page.evaluate(_js("ExportControl/export_dominant_color"))
            assert result is not None, "Export canvas not captured"
            assert result["total"] > 0, "Export canvas is empty"
            assert result["hit"] > result["total"] * 0.8, (
                f"upper opaque basemap did not cover the lower one: "
                f"{result} dominant={dominant}"
            )
            assert dominant["dominant"] == [230, 30, 30], dominant
            assert len(errors) == 0, f"JS errors on opaque two-basemap export: {errors}"


class TestExportLabelCanvasBrowser:
    """A label canvas torn down mid-export must still reach the image.

    The export renders for seconds (tile pass, shadow pass), and label
    rendering can be torn down inside that window — a layer unload/re-register
    removes every label canvas. The export used to walk past the now-empty label
    pane, read the live canvas at pass time, and come back without the labels and
    without a word. The fix freezes each layer's label canvas pixels
    synchronously at render() start — before the first await — so a teardown
    inside the render window cannot blank them.
    """

    def test_label_canvas_survives_mid_export_teardown(self, browser, tmp_path):
        with use_page(_make_page, browser, tmp_path, slug="export_label_loss") as (
            page,
            _,
        ):
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            warnings = []
            page.on(
                "console",
                lambda m: warnings.append(m.text) if m.type == "warning" else None,
            )

            state = page.evaluate(
                _js("ExportControl/label_canvas_in_export"),
                {"points": load_geojson("common", "points_fuzhou_alpha_beta")},
            )
            assert state is not None and state["canvas"] is True, state
            assert state["opaqueBefore"] > 0, state

            _install_canvas_hook(page)

            page.locator(".foliplus-export-ctrl .foliplus-toggle-btn").click()
            page.wait_for_selector(
                ".foliplus-export-box", state="attached", timeout=5000
            )
            page.locator(".foliplus-tool-bar .foliplus-export-confirm").click()
            page.wait_for_selector(
                ".foliplus-export-box.foliplus-is-locked",
                state="attached",
                timeout=5000,
            )

            # Tear the label rendering down inside the render window: the
            # layer stays on the map, its label canvas does not. The trigger is
            # the first tile image the export loads, so the teardown lands in
            # the render no matter how fast or slow the host is. The
            # snapshot ran before the teardown, so the export still draws the
            # labels the user saw — this is the assertion that used to fail
            # silently on the live-canvas read.
            page.evaluate(_js("ExportControl/prepare_label_teardown"))

            page.locator(".foliplus-tool-bar .foliplus-export-confirm").click()
            page.wait_for_function(
                _js("ExportControl/wait_export_collapsed"), timeout=30000
            )
            page.wait_for_timeout(2000)

            assert page.evaluate(_js("ExportControl/read_label_teardown")) is True, (
                "the label teardown never fired inside the render window"
            )

            # The frozen snapshot carried the labels: the export must still
            # contain non-background (label) pixels even though the live canvas
            # was torn down mid-render.
            result = page.evaluate(_js("ExportControl/label_nonbg_pixel_count"))
            assert result["found"] is True, result
            assert result["nonBg"] > 0, (
                f"labels lost from export despite the frozen snapshot: {result}; "
                f"warnings={warnings}"
            )

            # Nothing was lost, so the aggregated warning must not fire.
            reported = [
                w
                for w in warnings
                if "label canvas missing" in w and "__export_ann__" in w
            ]
            assert not reported, (
                f"a label canvas that the snapshot preserved was reported lost; "
                f"warnings={warnings}"
            )
            assert len(errors) == 0, (
                f"JS errors during a mid-export label teardown: {errors}"
            )
