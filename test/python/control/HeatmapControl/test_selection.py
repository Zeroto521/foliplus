"""Browser tests for HeatmapControl layer selection and clear propagation."""

from __future__ import annotations

from conftest import _js, heatmap_ready, snippet, use_page

from .helper import _make_page, wait_layer_dropdown_trigger


class TestHeatmapControlSelectionBrowser:
    """Layer auto-select on panel expand, and Clear's propagation to
    LayerControl's record."""

    def test_auto_select_single_layer(self, browser, tmp_path):
        """Single point layer is auto-selected on panel expand."""
        with use_page(
            _make_page, browser, tmp_path, expose_ctrl=True, num_layers=1
        ) as (page, errors):
            page.evaluate(_js("HeatmapControl/click_toggle_button"))
            page.wait_for_selector(
                ".foliplus-heatmap-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=5000,
            )
            heatmap_ready(page)

            state = page.evaluate(_js("HeatmapControl/read_manager_auto_select_state"))
            assert state["selectedLayerId"] is not None, "Layer should be auto-selected"
            assert state["hasCachedFeatures"] is True, (
                "renderHexagons should have been called"
            )
            assert state["extraBodyHidden"] is False, (
                "Extra body should be visible after auto-select"
            )
            assert not errors, f"JS errors: {errors}"

    def test_auto_select_skipped_for_multiple_layers(self, browser, tmp_path):
        """Multiple point layers: auto-select does NOT trigger."""
        with use_page(
            _make_page, browser, tmp_path, expose_ctrl=True, num_layers=3
        ) as (page, errors):
            page.evaluate(_js("HeatmapControl/click_toggle_button"))
            page.wait_for_selector(
                ".foliplus-heatmap-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=5000,
            )
            heatmap_ready(page)

            state = page.evaluate(_js("HeatmapControl/read_manager_auto_select_state"))
            assert state["selectedLayerId"] is None, (
                "No layer should be auto-selected with multiple layers"
            )
            assert state["hasCachedFeatures"] is False, (
                "renderHexagons should NOT have been auto-called"
            )
            assert state["extraBodyHidden"] is True, (
                "Extra body should stay hidden without auto-select"
            )
            assert not errors, f"JS errors: {errors}"

    def test_panel_interaction(self, browser, tmp_path):
        """Open heatmap panel, verify layer dropdown populates."""
        with use_page(_make_page, browser, tmp_path, expose_ctrl=True) as (
            page,
            errors,
        ):
            page.evaluate(_js("HeatmapControl/click_toggle_button"))
            page.wait_for_selector(
                ".foliplus-heatmap-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=5000,
            )
            heatmap_ready(page)

            options_count = page.evaluate(_js("HeatmapControl/read_layer_option_count"))
            assert options_count >= 2

            page.evaluate(_js("HeatmapControl/click_close_button"))
            page.wait_for_selector(
                ".foliplus-heatmap-ctrl.foliplus-is-collapsed",
                state="attached",
                timeout=5000,
            )

            assert not errors, f"JS errors: {errors}"

    def test_clear_drops_layercontrol_state_panel_and_menu(self, browser, tmp_path):
        """Both clear entries erase LayerControl's record; a redraw is fresh.

        The heatmap's own config key and LayerControl's key are separate, so a
        redraw of the same id inherited the opacity and visibility the user had
        arranged for the previous draw -- and a plain reload resurrected them
        as well. The panel's Clear button and the row menu's Clear Data must
        each drop their half.
        """
        with use_page(
            _make_page, browser, tmp_path, expose_ctrl=True, num_layers=1
        ) as (page, errors):
            page.evaluate(_js("HeatmapControl/click_toggle_button"))
            page.wait_for_selector(
                ".foliplus-heatmap-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=5000,
            )
            heatmap_ready(page)

            result = page.evaluate(_js("HeatmapControl/clear_drops_layer_state"))
            assert not result.get("error"), f"probe failed: {result}"

            for label in ("clearButton", "menuDelete"):
                r = result[label]
                assert r["tuning"] == "ok", f"{label}: tuning did not apply: {r}"
                assert r["ran"], f"{label}: the clear action did not run: {r}"

                # The user's tuning reached LayerControl's record...
                assert r["afterSet"]["isVisible"] is False, (
                    f"{label}: the checkbox write did not persist: {r}"
                )
                assert r["afterSet"]["opacity"] == 0.35, (
                    f"{label}: the slider write did not persist: {r}"
                )
                assert set(r["afterSet"]["overrides"]) == {"opacity", "isVisible"}, (
                    f"{label}: unexpected provenance: {r}"
                )

                # ...and the clear dropped it, then a redraw came back clean.
                assert r["afterClear"] is None, (
                    f"{label}: the clear left LayerControl's record behind: {r}"
                )
                assert r["afterRedraw"] is None, (
                    f"{label}: a redraw inherited the previous draw's state: {r}"
                )
                assert r["checkboxAfterRedraw"] is True, (
                    f"{label}: the redraw did not come back at the author default: {r}"
                )
                if label == "clearButton":
                    assert r["expandedAfterAction"] is True, (
                        f"{label}: Clear must keep the panel expanded: {r}"
                    )

            assert not errors, f"JS errors: {errors}"

    def test_clear_keeps_panel_expanded_and_focuses_a_visible_control(
        self, browser, tmp_path
    ):
        """Clear keeps the panel expanded and never drops focus on <body>.

        A true clear leaves no source selected, so the Clear row itself is
        hidden; the shared reset focus policy then hands focus to the layer
        dropdown trigger (the first usable control).
        """
        with use_page(_make_page, browser, tmp_path, num_layers=1) as (page, errors):
            page.evaluate(_js("HeatmapControl/click_toggle_button"))
            page.wait_for_selector(
                ".foliplus-heatmap-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=5000,
            )
            heatmap_ready(page)

            page.locator("[data-heatmap-btn-clear]").click()
            state = page.evaluate(_js("HeatmapControl/clear_kept_open"))
            assert state["expanded"] is True, (
                f"Clear must keep the heatmap panel expanded: {state}"
            )
            assert state["focusIsClear"] is False, (
                f"the hidden Clear button must not claim focus: {state}"
            )
            focus_is_trigger = page.evaluate(
                _js("HeatmapControl/read_focus_is_layer_trigger")
            )
            assert focus_is_trigger, (
                "focus should fall to the layer dropdown trigger, not <body>"
            )
            assert not errors, f"JS errors: {errors}"

    def test_declared_layer_and_field_select_on_load(self, browser, tmp_path):
        """Python `layer=`/`field=` pick the starting source without a click."""
        with use_page(
            _make_page,
            browser,
            tmp_path,
            expose_ctrl=True,
            num_layers=3,
            layer="Points 1",
            field="val",
            agg="sum",
        ) as (page, errors):
            page.evaluate(_js("HeatmapControl/click_toggle_button"))
            page.wait_for_selector(
                ".foliplus-heatmap-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=5000,
            )
            heatmap_ready(page)

            state = page.evaluate(_js("HeatmapControl/read_manager_auto_select_state"))
            assert state["selectedLayerId"] is not None, (
                "the declared layer should be selected on load"
            )
            assert state["hasCachedFeatures"] is True, (
                "the declared layer should render without user input"
            )
            assert state["extraBodyHidden"] is False

            layer_value = page.evaluate(
                _js("HeatmapControl/read_select_value"),
                "select[data-heatmap-layer]",
            )
            field_value = page.evaluate(
                _js("HeatmapControl/read_select_value"),
                "select[data-heatmap-field-select]",
            )
            assert layer_value == state["selectedLayerId"]
            assert field_value == "val", "the declared field should be selected"

            # The declared aggregation survives the pre-scan pass: it must not
            # be downgraded to count (which would also render every cell as 1).
            agg_value = page.evaluate(
                _js("HeatmapControl/read_select_value"), "select[data-heatmap-agg]"
            )
            assert agg_value == "sum", (
                f"the declared agg should be selected: {agg_value}"
            )
            cached_agg = page.evaluate(_js("HeatmapControl/read_manager_cached_agg"))
            assert cached_agg and "|sum|" in cached_agg["key"], (
                f"the render should aggregate by sum: {cached_agg}"
            )

            # A first open with a declaration must stay record-free: writing the
            # empty selection here would consume the hasScanned guard and make
            # the next reload skip the declaration.
            assert page.evaluate(_js("HeatmapControl/heatmap_storage_absent")), (
                "the first open wrote a record and would shadow the declaration"
            )
            assert not errors, f"JS errors: {errors}"

    def test_declared_selection_survives_reload(self, browser, tmp_path):
        """Reload without a record keeps the Python-declared starting state."""
        with use_page(
            _make_page,
            browser,
            tmp_path,
            expose_ctrl=True,
            num_layers=3,
            layer="Points 1",
            field="val",
            agg="sum",
        ) as (page, errors):
            page.reload(wait_until="domcontentloaded")
            heatmap_ready(page)
            page.evaluate(_js("HeatmapControl/click_toggle_button"))
            page.wait_for_selector(
                ".foliplus-heatmap-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=5000,
            )
            heatmap_ready(page)

            state = page.evaluate(_js("HeatmapControl/read_manager_auto_select_state"))
            assert state["selectedLayerId"] is not None, (
                "the declaration must still select a layer after a reload"
            )
            layer_value = page.evaluate(
                _js("HeatmapControl/read_select_value"),
                "select[data-heatmap-layer]",
            )
            field_value = page.evaluate(
                _js("HeatmapControl/read_select_value"),
                "select[data-heatmap-field-select]",
            )
            agg_value = page.evaluate(
                _js("HeatmapControl/read_select_value"), "select[data-heatmap-agg]"
            )
            assert layer_value == state["selectedLayerId"]
            assert field_value == "val"
            assert agg_value == "sum"
            assert page.evaluate(_js("HeatmapControl/heatmap_storage_absent")), (
                "a reload of a declared map must not have written a record"
            )
            assert not errors, f"JS errors: {errors}"

    def test_clear_does_not_restore_the_declaration_in_the_same_session(
        self, browser, tmp_path
    ):
        """Clear is the user's decision; the declaration reapplies on reload.

        The record is deleted, so a fresh session applies the Python starting
        state again, but the session that pressed Clear stays cleared: the
        rebuild must not re-select the declared layer and redraw it.
        """
        with use_page(
            _make_page,
            browser,
            tmp_path,
            expose_ctrl=True,
            num_layers=3,
            layer="Points 1",
            field="val",
            agg="sum",
        ) as (page, errors):
            page.evaluate(_js("HeatmapControl/click_toggle_button"))
            page.wait_for_selector(
                ".foliplus-heatmap-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=5000,
            )
            heatmap_ready(page)
            declared = page.evaluate(
                _js("HeatmapControl/read_manager_auto_select_state")
            )["selectedLayerId"]
            assert declared is not None, "the declared layer should start selected"

            page.evaluate(_js("HeatmapControl/click_clear_button"))
            page.wait_for_selector(
                ".foliplus-heatmap-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=5000,
            )
            cleared = page.evaluate(
                _js("HeatmapControl/read_manager_auto_select_state")
            )
            assert page.evaluate(_js("HeatmapControl/heatmap_storage_absent")), (
                "Clear must delete the persisted record"
            )
            assert cleared["selectedLayerId"] is None, (
                f"Clear must not re-select the declared layer: {cleared}"
            )
            assert cleared["hasCachedFeatures"] is False, (
                f"Clear must not redraw the declared layer: {cleared}"
            )
            assert cleared["extraBodyHidden"] is True, (
                f"the source rows should be hidden after Clear: {cleared}"
            )
            assert not errors, f"JS errors: {errors}"

    def test_persisted_selection_beats_the_declaration(self, browser, tmp_path):
        """A user choice stored in a previous session wins over `layer=`."""
        with use_page(
            _make_page,
            browser,
            tmp_path,
            expose_ctrl=True,
            num_layers=3,
            layer="Points 1",
            field="val",
            agg="sum",
        ) as (page, errors):
            page.evaluate(_js("HeatmapControl/click_toggle_button"))
            page.wait_for_selector(
                ".foliplus-heatmap-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=5000,
            )
            heatmap_ready(page)

            other = page.evaluate(snippet("HeatmapControl/selection_set_persisted"))
            page.reload(wait_until="domcontentloaded")
            heatmap_ready(page)

            state = page.evaluate(_js("HeatmapControl/read_manager_auto_select_state"))
            assert state["selectedLayerId"] == other["id"], (
                "the persisted layer must beat the Python declaration"
            )
            assert not errors, f"JS errors: {errors}"

    def test_dropdown_selected_highlight_fills_the_row(self, browser, tmp_path):
        """The selected option's highlight reaches the popup's inner border edge.

        Regression (2026-11-27): the shared scrollbar recipe reserved a stable
        gutter lane on the dropdown list even while it fit, so the option row
        (width: 100% of the scrollport) stopped one lane (~10px) short of the
        list's inner right border. The row paints both the selected wash and the
        3px emphasis bar, so the highlight ended in a blank strip on the right
        while the left bar stayed flush. The list now keeps the thin lane with an
        auto gutter, so the row's border box coincides with the list's content
        box and the former gap zone is painted by the row itself.
        """
        with use_page(
            _make_page, browser, tmp_path, expose_ctrl=True, num_layers=3
        ) as (page, errors):
            page.evaluate(_js("HeatmapControl/click_toggle_button"))
            page.wait_for_selector(
                ".foliplus-heatmap-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=5000,
            )
            heatmap_ready(page)
            wait_layer_dropdown_trigger(page)
            picked = page.evaluate(_js("HeatmapControl/pick_layer"), "Points 0")
            assert picked["ok"], picked
            # Re-open the popup so the picked layer is the aria-selected row.
            wait_layer_dropdown_trigger(page)
            opened = page.evaluate(_js("HeatmapControl/open_layer_dropdown"))
            assert opened["ok"], opened
            page.wait_for_selector(
                ".foliplus-dropdown-list:visible", state="visible", timeout=5000
            )
            # The popup fades/slides in; measure the settled box.
            page.wait_for_timeout(350)
            got = page.evaluate(_js("HeatmapControl/measure_dropdown_highlight"))
            assert got["ok"], got
            assert got["row"]["ariaSelected"] == "true", got

            # The row paints the highlight, so its border box must span the
            # popup's whole content box: zero gap at both ends, not just left.
            # These are semantic (paint coverage), not the gutter mechanism —
            # any fix that makes the row full-bleed passes.
            assert got["gapLeft"] <= 0.5, (
                f"highlight starts {got['gapLeft']}px inside the content box"
            )
            assert got["gapRight"] <= 0.5, (
                f"highlight stops {got['gapRight']}px before the content box edge "
                "(a reserved gutter lane shows up as the row's right edge)"
            )
            # The row is the paint target at both ends of the content box.
            assert got["rowIsPaintAtLeft"], got
            assert got["rowIsPaintAtRight"], got
            # The emphasis bar is an inset shadow drawn from the row's own left
            # edge, so a zero left gap keeps it flush with the list's border.
            assert "inset" in got["row"]["boxShadow"], got
            assert got["row"]["barWidth"] > 0, got
            # And the selected wash is actually painted, not a transparent row.
            assert got["row"]["background"] not in ("", "rgba(0, 0, 0, 0)"), got
            assert not errors, f"JS errors: {errors}"

    def test_listbox_measures_height_before_width_and_grows_to_content(
        self, browser, tmp_path
    ):
        """A real auto-mode listbox reads its height before its width, from one
        layout snapshot, and resolves a content-driven width.

        The engine contract at ``ui/listbox/listbox.ts`` sets ``width =
        max-content``, then reads ``getBoundingClientRect().height`` before
        ``.width`` in a single concentrated pass (the old code interleaved
        writes with per-row reads, forcing a synchronous layout per row). The
        Heatmap aggregation dropdown is a real listbox: the probe instruments
        the parked list's ``getBoundingClientRect`` to capture the read order,
        then reads the rendered box.
        """
        with use_page(
            _make_page, browser, tmp_path, expose_ctrl=True, num_layers=3
        ) as (page, errors):
            page.evaluate(_js("HeatmapControl/click_toggle_button"))
            page.wait_for_selector(
                ".foliplus-heatmap-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=5000,
            )
            heatmap_ready(page)
            # Pick a source so the panel is in the interactive selected state.
            picked = page.evaluate(_js("HeatmapControl/pick_layer"), "Points 0")
            assert picked["ok"], picked

            got = page.evaluate(_js("HeatmapControl/listbox_measure_order"))
            assert got["ok"], got
            assert got["engineReads"][:2] == ["height", "width"], (
                f"the listbox must measure height before width: {got}"
            )
            assert got["inlineWidth"].endswith("px"), (
                f"the engine must resolve the max-content width to a px number, "
                f"got {got['inlineWidth']!r}: {got}"
            )
            assert float(got["inlineWidth"][:-2]) > 0, got
            assert got["width"] >= got["naturalContentWidth"] - 1, (
                f"the popup must be at least as wide as its content "
                f"(content={got['naturalContentWidth']}, width={got['width']}): {got}"
            )
            assert got["naturalContentWidth"] > 0, got
            assert got["height"] > 0, got
            assert got["rowCount"] >= 2, got
            assert not errors, f"JS errors: {errors}"
