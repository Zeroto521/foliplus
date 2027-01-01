"""Browser tests: the row's style columns show the map's real paint.

The row's author-color getters previously read the LIVE leaf icon after a
write (so a reset re-derived the user's paint) and walked only ONE level while
the capability gates walk the full tree. The fix routes both through the core's
captured-author table and the same walk primitive as the gate, so the row reads
what the map actually draws.

These tests assert the FIXED contract: the style row shows the author's real
paint — the derive path's inline style.color for a glyph, the nested chassis
preset for a group — and keeps a declared standard preset unchanged.

The row is a GeoJson layer, not a FeatureGroup: a FeatureGroup is a container
row now (no style panel), and a bare folium.Marker is a MacroElement rather
than a Layer, so it never becomes a row on its own. A GeoJson layer with a
point feature and a `marker=` template is the leaf that carries an awesome
marker and still owns a style panel.
"""

from __future__ import annotations

import json
from pathlib import Path

import folium
from conftest import (
    _inject_layer_ctrl,
    _js,
    load_geojson,
    make_browser_page,
    snippet,
    use_page,
)

from foliplus import LayerControl
from foliplus.control.LayerControl._folder import _folder_key
from foliplus.control.LayerControl._role import LayerRole

from ..helper_browser import LayerControlBrowserBase
from .helper_rail_style import (
    assert_hidden_rail,
    read_matrix,
    read_rail,
    read_rail_hover,
)

_POINT = json.dumps(load_geojson("LayerControl", "point_11934_2611"))

_ROW_CSS = (
    Path(__file__).resolve().parents[5] / "foliplus/css/control/LayerControl/row.css"
)
_ROW_RECIPE = """&:is(
      [data-foliplus-rail-interaction="hover"],
      [data-foliplus-rail-interaction="focus"],
      .foliplus-is-focused-row
    ) {"""
_PRESS_CARVEOUT = ":has(.foliplus-row-panel :active, .foliplus-layer-more-menu :active)"


def _row_recipe_facts(css: str) -> dict[str, bool]:
    """Source-level death test for the two row-hover carve-outs.

    The browser cases below assert the rendered consequence; this helper makes
    the claimed death test executable: remove either selector and the fact
    flips, instead of living only in a docstring.
    """
    return {
        "hover_and_focus_recipe": _ROW_RECIPE in css,
        "panel_press_carveout": _PRESS_CARVEOUT in css,
    }


class TestRowRecipeSource:
    def test_css_keeps_both_carve_outs(self):
        facts = _row_recipe_facts(_ROW_CSS.read_text(encoding="utf-8"))
        assert all(facts.values()), facts

    def test_removing_either_carve_out_is_detected(self):
        css = _ROW_CSS.read_text(encoding="utf-8")
        for token, fact in [
            (_ROW_RECIPE, "hover_and_focus_recipe"),
            (_PRESS_CARVEOUT, "panel_press_carveout"),
        ]:
            mutated = css.replace(token, "", 1)
            assert mutated != css, f"carve-out token missing: {fact}"
            assert _row_recipe_facts(mutated)[fact] is False


def _marker_layer(name: str, marker: folium.Marker) -> folium.GeoJson:
    """A leaf GeoJson layer whose point renders as *marker*."""
    return folium.GeoJson(_POINT, name=name, marker=marker)


class TestRowStyleBrowser(LayerControlBrowserBase):
    """Row style readings agree with the map's real paint."""

    @staticmethod
    def _icon_declared():
        return _marker_layer(
            "Icon declared", folium.Marker(icon=folium.Icon(icon_color="red"))
        )

    @staticmethod
    def _icon_inline_only():
        """Author paints the glyph inline but declares no iconColor option."""
        return _marker_layer(
            "Icon inline",
            folium.Marker(
                icon=folium.DivIcon(html='<i style="color:purple">&#9733;</i>')
            ),
        )

    @staticmethod
    def _marker_color_declared():
        return _marker_layer(
            "MC declared", folium.Marker(icon=folium.Icon(color="green"))
        )

    def _measure(self, browser, tmp_path, layer, slug):
        with use_page(self._make_page, browser, tmp_path, layer, slug=slug) as (
            page,
            errors,
        ):
            self._open_style_ramp(page)
            result = page.evaluate(_js("LayerControl/row_color_fidelity"))
            return result, errors

    def test_icon_color_declared_matches(self, browser, tmp_path):
        """A declared icon color: the row shows it and the map paints it."""
        r, errors = self._measure(
            browser, tmp_path, self._icon_declared(), "fidelity_icon_declared"
        )
        assert r["panel"], r
        assert r["iconColorRow"]["present"], r
        # The row normalizes the author's "red" to the #rrggbb input holds.
        assert r["iconColorRow"]["value"].lower() == "#ff0000", r
        # The map paints the same red.
        assert (
            r["marker"] is not None and r["marker"]["innerColor"] == "rgb(255, 0, 0)"
        ), r
        assert not errors, errors

    def test_icon_color_inline_matches(self, browser, tmp_path):
        """An inline-only author paint: the row reads the map's purple, not white."""
        r, errors = self._measure(
            browser, tmp_path, self._icon_inline_only(), "fidelity_icon_inline"
        )
        assert r["panel"], r
        assert r["iconColorRow"]["present"], r
        # The row must show the author's inline paint (purple), not #ffffff.
        assert r["iconColorRow"]["value"].lower() == "#800080", r
        # The map paints the same purple.
        assert (
            r["marker"] is not None and r["marker"]["innerColor"] == "rgb(128, 0, 128)"
        ), r
        assert not errors, errors

    def test_marker_color_declared_matches(self, browser, tmp_path):
        """A declared chassis preset: the row shows it and the map paints it."""
        r, errors = self._measure(
            browser, tmp_path, self._marker_color_declared(), "fidelity_mc_declared"
        )
        assert r["panel"], r
        assert r["markerColorRow"]["present"], r
        assert r["markerColorRow"]["value"].lower() == "#72b026", {
            "rowValue": r["markerColorRow"]["value"],
            "preset": r["marker"]["preset"] if r["marker"] else None,
        }
        assert r["marker"] is not None and r["marker"]["hasChassis"], r
        assert "awesome-marker-icon-green" in r["marker"]["cls"], r
        assert not errors, errors

    # The nested-group and mixed-group chassis reads used to be asserted here
    # through a FeatureGroup row's style panel. A FeatureGroup is a container
    # row now and a container has no style panel, so the browser-level premise
    # is gone. The capability itself is unchanged and covered where it lives:
    # test/js/control/LayerControl/ui/style/markerColor.test.ts ("reads a nested
    # group like the gate, not one level") and iconColor.test.ts ("shows the
    # author's color for a nested group, like the gate").


class TestFolderRowBrowser(LayerControlBrowserBase):
    """A declared folder renders a folder row; the chevron folds its members."""

    def _page(self, browser, tmp_path):
        fc = load_geojson("LayerControl", "empty_feature_collection")
        m = folium.Map(location=[26.08, 119.30], zoom_start=12)
        folium.GeoJson(fc, name="Roads", foliplus={"folder": "Roads"}).add_to(m)
        folium.GeoJson(fc, name="Water", foliplus={}).add_to(m)
        LayerControl().add_to(m)
        html = m.get_root().render()
        assert "new LayerControl(" in html, "LayerControl instantiation not found"
        html = _inject_layer_ctrl(html)
        page, errors = make_browser_page(browser, tmp_path, html, "folder_row")
        page.wait_for_selector(".foliplus-layer-ctrl", state="attached", timeout=10000)
        return page, errors

    def test_folder_row_renders_and_folds(self, browser, tmp_path):
        """A declared folder renders a folder row; the chevron folds its members."""
        with use_page(self._page, browser, tmp_path) as (page, errors):
            page.evaluate(_js("LayerControl/open_panel"))
            page.wait_for_timeout(400)
            folder_row = page.query_selector(".foliplus-layer-item-folder")
            assert folder_row is not None, "folder row not rendered"
            fk = folder_row.get_attribute("data-folder-key")
            assert fk == _folder_key("Roads"), (
                f"expected data-folder-key={_folder_key('Roads')}, got {fk}"
            )
            assert folder_row.get_attribute("data-role") == LayerRole.OVERLAY
            member_guide = page.query_selector(
                ".foliplus-layer-item:not(.foliplus-layer-item-folder) .foliplus-layer-rail .foliplus-fold-tree"
            )
            assert member_guide is not None, "member rail lacks fold-tree guide"
            page.click(".foliplus-layer-item-folder .foliplus-layer-fold-btn")
            page.wait_for_timeout(150)
            folded = page.evaluate(_js("LayerControl/count_row_folded"))
            assert folded >= 1, f"expected at least one folded member row, got {folded}"
            assert not errors, f"console errors: {errors}"

    def test_role_row_divider_stops_before_count(self, browser, tmp_path):
        """The role-row divider ends before the count column: the divider is
        collected before count, it does not pass through the icon column. The
        count/icon/more must not be overlapped by any divider.

        Death test: must RED before the CSS fix, GREEN after.
        """
        with use_page(self._page, browser, tmp_path) as (page, errors):
            page.evaluate(_js("LayerControl/open_panel"))
            page.wait_for_timeout(400)
            rows = page.evaluate(_js("LayerControl/read_role_row_layout"))
            assert rows, "no role rows rendered"
            for row in rows:
                divider, count, icon, more = (
                    row["divider"],
                    row["count"],
                    row["icon"],
                    row["more"],
                )
                assert divider is not None, "role row lacks divider"
                assert count is not None, "role row lacks count"
                # Divider must end strictly before the count column starts.
                assert divider["right"] <= count["left"], (
                    f"divider overlaps count column: divider right={divider['right']} "
                    f"count left={count['left']}"
                )
                # No leftover section-divider inside the role row.
                assert row["leftoverDividerCount"] == 0, (
                    f"role row has {row['leftoverDividerCount']} leftover section-divider"
                )
                # count/icon/more must be distinct columns (no mutual overlap).
                assert icon is not None, "role row lacks icon column"
                assert more is not None, "role row lacks more button"
                assert count["right"] <= icon["left"], (
                    f"count overlaps icon: count right={count['right']} icon left={icon['left']}"
                )
                assert icon["right"] <= more["left"], (
                    f"icon overlaps more: icon right={icon['right']} more left={more['left']}"
                )
                # Computed style, not only geometry: the role header is a grid
                # row with the toggle-all padding recipe and a pointer cursor.
                style = row["style"]
                assert style["display"] == "grid", (
                    f"role row must be a grid, got {style['display']}"
                )
                assert style["padding"] == row["expectedPadding"], (
                    f"role row padding {style['padding']} != token recipe "
                    f"{row['expectedPadding']}"
                )
                assert style["cursor"] == "pointer", (
                    f"role row is clickable, got cursor {style['cursor']}"
                )
            # Hover: the row recipe is keyed on the rail's interaction
            # attribute, so the paint and the state cannot disagree. Assert
            # the relation instead of a magic colour.
            before_hover = page.evaluate(_js("LayerControl/read_role_row_layout"))[0][
                "style"
            ]
            page.hover(".foliplus-layer-role")
            page.wait_for_timeout(150)
            after_hover = page.evaluate(_js("LayerControl/read_role_row_layout"))[0][
                "style"
            ]
            assert after_hover["interaction"] == "hover", (
                f"hover did not reach the role row: {before_hover} -> {after_hover}"
            )
            assert after_hover["boxShadow"] != "none", (
                "role row carries the hover state but paints no glow"
            )
            assert not errors, f"console errors: {errors}"

    def _page_two_folders(self, browser, tmp_path):
        """A page with two folder blocks in the overlay role, each with a member."""
        fc = load_geojson("LayerControl", "empty_feature_collection")
        m = folium.Map(location=[26.08, 119.30], zoom_start=12)
        folium.GeoJson(fc, name="Roads", foliplus={"folder": "Roads"}).add_to(m)
        folium.GeoJson(fc, name="Water", foliplus={"folder": "Water"}).add_to(m)
        LayerControl().add_to(m)
        html = m.get_root().render()
        assert "new LayerControl(" in html, "LayerControl instantiation not found"
        html = _inject_layer_ctrl(html)
        page, errors = make_browser_page(browser, tmp_path, html, "two_folders")
        page.wait_for_selector(".foliplus-layer-ctrl", state="attached", timeout=10000)
        return page, errors

    def test_folder_drag_reorders_blocks(self, browser, tmp_path):
        """A folder row can be dragged to reorder the folder blocks.

        Reproduces the user report: folder rows could not be dragged to sort.
        The HTML5 drag is simulated via CDP Input.dispatchDragEvent since
        Playwright mouse events do not trigger HTML5 drag-and-drop.
        """
        with use_page(self._page_two_folders, browser, tmp_path) as (page, errors):
            page.evaluate(_js("LayerControl/open_panel"))
            page.wait_for_timeout(400)

            def get_folder_names():
                return page.evaluate(snippet("LayerControl/folder_names"))

            before = get_folder_names()
            assert len(before) >= 2, f"expected 2+ folder rows, got {before}"

            # Drag the first folder row to after the second
            src_row = page.query_selector(".foliplus-layer-item-folder")
            src_box = src_row.bounding_box()
            tgt_row = page.query_selector_all(".foliplus-layer-item-folder")[1]
            tgt_box = tgt_row.bounding_box()

            src_x = src_box["x"] + src_box["width"] / 2
            src_y = src_box["y"] + src_box["height"] / 2
            # Drop at the bottom quarter of the target folder row: the "after"
            # zone places the dragged folder AFTER the target (block reorder).
            # The center is the "into" zone, which correctly refuses folder
            # nesting — so we must drop at the edge to test sorting.
            page.locator(".foliplus-layer-item-folder").nth(0).drag_to(
                page.locator(".foliplus-layer-item-folder").nth(1),
                target_position={
                    "x": tgt_box["width"] / 2,
                    "y": tgt_box["height"] * 0.85,
                },
            )
            page.wait_for_timeout(400)

            after = get_folder_names()
            print(f"  before={before} after={after}")
            # The dragged folder (roads) moves after water: the order flips.
            assert after == [_folder_key("Water"), _folder_key("Roads")], (
                f"folder order did not change after drag: before={before} after={after}"
            )


_ROLE = f'.foliplus-layer-role[data-role="{LayerRole.OVERLAY}"]'
_LAYER = f'.foliplus-layer-item[data-layer-type="{LayerRole.OVERLAY}"]:not(.foliplus-layer-item-folder)'
_FOLDER = ".foliplus-layer-item-folder"


class TestRowInteractionParityBrowser(LayerControlBrowserBase):
    """The role header paints its interaction states exactly like a layer row.

    The role header is deliberately not a .foliplus-layer-item (that class means
    "a layer row" to the panel's own selectors and to the browser tests), so it
    joins the Row-cursor recipe by its own selector. Its fold chevron used to
    carry a private rule that turned accent on hover/focus and text-primary when
    folded — the inverse of a folder row's chevron, and the transient accent is
    the "turning red" the user reported. The contract: rest / hover / keyboard focus /
    checked paint matches a layer row, and the chevron matches a folder row
    (accent only while folded, never on a transient hover or focus).
    """

    def _page(self, browser, tmp_path):
        fc = load_geojson("LayerControl", "empty_feature_collection")
        m = folium.Map(location=[26.08, 119.30], zoom_start=12)
        folium.GeoJson(fc, name="Roads", foliplus={"folder": "Roads"}).add_to(m)
        folium.GeoJson(fc, name="Water", foliplus={}).add_to(m)
        LayerControl().add_to(m)
        html = m.get_root().render()
        page, errors = make_browser_page(browser, tmp_path, html, "row_interaction")
        page.wait_for_selector(".foliplus-layer-ctrl", state="attached", timeout=10000)
        return page, errors

    @staticmethod
    def _read(page, selector):
        """Settled interaction paint of one row (the chevron colour transitions)."""
        page.wait_for_timeout(350)
        return page.evaluate(_js("LayerControl/read_row_interaction_style"), selector)

    def test_role_row_interaction_paint_matches_layer_and_folder_rows(
        self, browser, tmp_path
    ):
        with use_page(self._page, browser, tmp_path) as (page, errors):
            page.evaluate(_js("LayerControl/open_panel"))
            page.wait_for_selector(
                ".foliplus-layer-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=5000,
            )
            page.wait_for_selector(_ROLE, state="attached", timeout=5000)
            page.wait_for_timeout(400)

            text_primary = self._sample_token(page, "--foliplus-text-primary")
            accent = self._sample_token(page, "--foliplus-accent-primary")

            # The role header must not carry the layer-row class: a header
            # matching it made every leaf-row lookup resolve to the header.
            assert (
                page.evaluate(
                    _js("LayerControl/row_has_class"), [_ROLE, "foliplus-layer-item"]
                )
                is False
            )

            # ── Rest: same explicit surface, no glow, same persistent left bar ──
            page.evaluate(_js("LayerControl/clear_row_cursor"))
            rest_role = self._read(page, _ROLE)
            rest_layer = self._read(page, _LAYER)
            rest_folder = self._read(page, _FOLDER)
            assert rest_role["background"] == rest_layer["background"]
            assert rest_role["glow"] == rest_layer["glow"] == "none"
            assert rest_role["leftBar"] == rest_layer["leftBar"]
            assert rest_role["outline"] == rest_layer["outline"] == "none"
            # Box parity, not only paint: the header joins the same row recipe for
            # padding and display. These were unread before, so a header with its
            # own box rule would have passed every paint assertion.
            assert rest_role["padding"] == rest_layer["padding"], (
                f"role padding {rest_role['padding']} != layer {rest_layer['padding']}"
            )
            assert rest_role["display"] == rest_layer["display"]
            # Both rows are checked (their layers are on), so both carry the
            # persistent wash and accent bar.
            assert rest_role["active"] and rest_layer["active"]
            # The ⋮ button is the row's accent affordance: an active row wakes
            # it to accent on all three row kinds. A role header whose ⋮ stays
            # text-primary here is the bug the user reported (its menu.css rule
            # selected on .foliplus-layer-item alone and missed the header).
            assert (
                rest_role["moreColor"]
                == rest_layer["moreColor"]
                == rest_folder["moreColor"]
                == accent
            ), "rest: the ⋮ must wake to accent on every row kind"

            # ── Hover: white surface + top/bottom glow, chevron stays neutral ──
            page.hover(_ROLE)
            hover_role = self._read(page, _ROLE)
            page.hover(_LAYER)
            hover_layer = self._read(page, _LAYER)
            page.hover(_FOLDER)
            hover_folder = self._read(page, _FOLDER)
            assert hover_role["background"] == hover_layer["background"]
            assert hover_role["glow"] == hover_layer["glow"] != "none"
            assert hover_role["leftBar"] == hover_layer["leftBar"]
            assert (
                hover_role["foldColor"] == hover_folder["foldColor"] == text_primary
            ), "hover must not tint the role chevron: a transient accent is the bug"
            # The ⋮ stays accent on hover for all three row kinds (menu.css
            # wakes it on :hover via .foliplus-row now, so the role header is
            # included). A black role ⋮ beside an accent layer ⋮ is the bug.
            assert (
                hover_role["moreColor"]
                == hover_layer["moreColor"]
                == hover_folder["moreColor"]
                == accent
            ), "hover: the ⋮ must be accent on every row kind"

            # ── Keyboard focus: same recipe, chevron still neutral ──
            page.evaluate(_js("LayerControl/clear_row_cursor"))
            assert page.evaluate(_js("LayerControl/focus_row_keyboard"), _ROLE) is True
            focus_role = self._read(page, _ROLE)
            page.evaluate(_js("LayerControl/clear_row_cursor"))
            assert page.evaluate(_js("LayerControl/focus_row_keyboard"), _LAYER) is True
            focus_layer = self._read(page, _LAYER)
            page.evaluate(_js("LayerControl/clear_row_cursor"))
            assert (
                page.evaluate(_js("LayerControl/focus_row_keyboard"), _FOLDER) is True
            )
            focus_folder = self._read(page, _FOLDER)
            assert focus_role["focused"] and focus_layer["focused"]
            assert focus_role["background"] == focus_layer["background"]
            assert focus_role["glow"] == focus_layer["glow"]
            assert focus_role["leftBar"] == focus_layer["leftBar"]
            assert focus_role["outline"] == focus_layer["outline"] == "none"
            assert focus_role["foldColor"] == focus_folder["foldColor"] == text_primary
            # The ⋮ wakes to accent under the keyboard cursor on every row kind.
            assert (
                focus_role["moreColor"]
                == focus_layer["moreColor"]
                == focus_folder["moreColor"]
                == accent
            ), "focus: the ⋮ must be accent on every row kind"

            # ── Folded: accent chevron + accent left bar, like a folder row ──
            page.evaluate(_js("LayerControl/clear_row_cursor"))
            assert page.evaluate(_js("LayerControl/click_row_fold"), _FOLDER) is True
            folded_folder = self._read(page, _FOLDER)
            page.evaluate(_js("LayerControl/clear_row_cursor"))
            assert page.evaluate(_js("LayerControl/click_row_fold"), _ROLE) is True
            folded_role = self._read(page, _ROLE)
            assert folded_role["folded"] and folded_folder["folded"]
            assert folded_role["foldColor"] == folded_folder["foldColor"] == accent
            assert folded_role["leftBar"] == accent

            # Hovering a folded row keeps the persistent accent — no inversion.
            page.hover(_ROLE)
            folded_hover_role = self._read(page, _ROLE)
            assert folded_hover_role["foldColor"] == accent

            assert not errors, f"console errors: {errors}"


class TestRailStateMachineBrowser(LayerControlBrowserBase):
    """The rail cell is one state machine: rest = tree guide (member) / empty
    (root), grip hidden; hover OR keyboard focus = grip shown, tree hidden.

    The user reported the asymmetry: a keyboard-focused folder member row showed
    no grip (tree hidden, grip suppressed by the high-specificity hide rule),
    while a root row showed its grip. Both row kinds must agree on every state,
    and the hover/focus recipe must win over the rail hide rule.

    Death test: RED on the old rule (show keyed on :hover only), GREEN after the
    :is(:hover, .foliplus-is-focused-row) fix.
    """

    def _page(self, browser, tmp_path):
        fc = load_geojson("LayerControl", "empty_feature_collection")
        m = folium.Map(location=[26.08, 119.30], zoom_start=12)
        folium.GeoJson(fc, name="Roads", foliplus={"folder": "Roads"}).add_to(m)
        folium.GeoJson(fc, name="Water", foliplus={}).add_to(m)
        LayerControl().add_to(m)
        html = m.get_root().render()
        page, errors = make_browser_page(browser, tmp_path, html, "rail_state")
        page.wait_for_selector(".foliplus-layer-ctrl", state="attached", timeout=10000)
        return page, errors

    def _rail(self, page, selector):
        return read_rail(page, selector)

    def test_rail_state_machine_agrees_between_root_and_member(self, browser, tmp_path):
        with use_page(self._page, browser, tmp_path) as (page, errors):
            page.evaluate(_js("LayerControl/open_panel"))
            page.wait_for_selector(
                ".foliplus-layer-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=5000,
            )
            page.wait_for_selector(
                ".foliplus-layer-item", state="attached", timeout=5000
            )
            page.mouse.move(0, 0)
            page.wait_for_timeout(120)

            # The member row is the one that carries a fold-tree guide; the root
            # row is a plain overlay layer with no guide (semantic split, so the
            # member and root cannot resolve to the same first overlay row).
            member_sel = ".foliplus-layer-item:has(.foliplus-fold-tree)"
            root_sel = (
                ".foliplus-layer-item:not(:has(.foliplus-fold-tree))"
                ":not(.foliplus-layer-item-folder)"
            )

            m_state = self._rail(page, member_sel)
            r_state = self._rail(page, root_sel)

            assert m_state is not None, "member rail probe failed"
            assert r_state is not None, "root rail probe failed"
            assert m_state["hasTree"] is True, (
                f"member row must carry the fold-tree guide, got {m_state}"
            )
            assert r_state["hasTree"] is False, (
                f"root row must have no fold-tree guide, got {r_state}"
            )
            assert m_state["rest"]["grip"] == "0", (
                f"member rest grip must be hidden, got {m_state['rest']}"
            )
            assert r_state["rest"]["grip"] == "0", (
                f"root rest grip must be hidden, got {r_state['rest']}"
            )
            assert m_state["rest"]["tree"] == "1", (
                f"member rest tree must be visible, got {m_state['rest']}"
            )
            assert m_state["focused"] is True, "member row not focused"
            assert m_state["focus"]["grip"] == "1", (
                f"member focus grip must be shown (the bug: hidden under the high-specificity hide rule), got {m_state['focus']}"
            )
            assert r_state["focus"]["grip"] == "1", (
                f"root focus grip must be shown, got {r_state['focus']}"
            )
            assert m_state["focus"]["tree"] == "0", (
                f"member focus tree must be hidden, got {m_state['focus']}"
            )

            assert not errors, f"console errors: {errors}"

    def test_rail_carveout_hover_and_panel_hover(self, browser, tmp_path):
        """The panel-hover carve-out owns BOTH rail legs, not just the grip.

        Plain row hover wakes the member row (grip shown, tree hidden); hovering
        an inline panel that lives inside the same row is not a row interaction,
        so the grip stays hidden and the fold-tree stays visible. Removing either
        carve-out makes the panel-hover assertions RED.
        """
        with use_page(self._page, browser, tmp_path) as (page, errors):
            page.evaluate(_js("LayerControl/open_panel"))
            page.wait_for_selector(
                ".foliplus-layer-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=5000,
            )
            page.wait_for_selector(
                ".foliplus-layer-item", state="attached", timeout=5000
            )
            member_sel = ".foliplus-layer-item:has(.foliplus-fold-tree)"

            opened = page.evaluate(_js("LayerControl/open_style_panel"))
            assert opened["ok"], f"style panel did not open: {opened}"

            # The menu press leaves a keyboard cursor and DOM focus on the row;
            # the cursor focus leg is deliberately not carved out, so clear it
            # and let the 0.15s opacity transition settle before reading rest.
            page.evaluate(_js("LayerControl/clear_row_cursor"))
            page.mouse.move(0, 0)
            page.wait_for_timeout(300)
            rest = read_rail_hover(page, member_sel)
            assert rest is not None and rest["hasPanel"] is True, (
                f"style panel must mount on the member row, got {rest}"
            )
            assert rest["grip"] == "0" and rest["tree"] == "1", (
                f"member rest must hide grip and show tree, got {rest}"
            )

            page.hover(member_sel + " .foliplus-layer-label")
            page.wait_for_timeout(200)
            hover = read_rail_hover(page, member_sel)
            assert hover["grip"] == "1" and hover["tree"] == "0", (
                f"plain row hover must show grip and hide tree, got {hover}"
            )

            page.hover(".foliplus-row-panel")
            page.wait_for_timeout(200)
            panel = read_rail_hover(page, member_sel)
            assert panel["grip"] == "0", (
                f"panel hover must keep the grip hidden, got {panel}"
            )
            assert panel["tree"] == "1", (
                f"panel hover must keep the fold-tree visible, got {panel}"
            )

            assert not errors, f"console errors: {errors}"

    def _matrix(self, page, selector):
        return read_matrix(page, selector)

    def test_computed_style_matrix_follows_rail_attributes(self, browser, tmp_path):
        """The computed paint matrix reads reducer attributes in one snapshot.

        Root/member × rest/hover/focus/panelHover and depth are sampled from the
        same row; grip/tree opacity and row paint must agree with the rail
        attributes, never with a second :hover or panel class path. The
        role-folded dimension is covered by the sibling matrix case below, so
        this case stays about the plain root/member interaction states.
        """
        with use_page(self._page, browser, tmp_path) as (page, errors):
            page.evaluate(_js("LayerControl/open_panel"))
            page.wait_for_selector(
                ".foliplus-layer-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=5000,
            )
            page.wait_for_selector(
                ".foliplus-layer-item", state="attached", timeout=5000
            )
            member_sel = ".foliplus-layer-item:has(.foliplus-fold-tree)"
            root_sel = (
                ".foliplus-layer-item:not(:has(.foliplus-fold-tree))"
                ":not(.foliplus-layer-item-folder)"
            )
            page.mouse.move(0, 0)
            page.evaluate(_js("LayerControl/clear_row_cursor"))
            page.wait_for_timeout(300)

            rest_m = self._matrix(page, member_sel)
            rest_r = self._matrix(page, root_sel)
            assert rest_m and rest_r
            assert rest_m["attrs"]["interaction"] == "rest", rest_m["attrs"]
            assert rest_r["attrs"]["interaction"] == "rest", rest_r["attrs"]
            assert rest_m["grip"] == "0" and rest_m["tree"] == "1", rest_m
            assert rest_r["grip"] == "0" and rest_r["hasTree"] is False, rest_r
            assert int(rest_m["attrs"]["depth"]) > int(rest_r["attrs"]["depth"]), (
                "member depth must be one level below its role root",
                rest_m["attrs"],
                rest_r["attrs"],
            )

            page.hover(member_sel + " .foliplus-layer-label")
            hover_m = self._matrix(page, member_sel)
            assert hover_m["attrs"]["interaction"] == "hover", hover_m["attrs"]
            assert hover_m["grip"] == "1" and hover_m["tree"] == "0", hover_m
            assert hover_m["styles"]["boxShadow"] != rest_m["styles"]["boxShadow"], (
                "hover must change the painted row through the one recipe",
                hover_m["styles"],
                rest_m["styles"],
            )

            page.mouse.move(0, 0)
            page.evaluate(_js("LayerControl/clear_row_cursor"))
            page.wait_for_timeout(300)
            page.evaluate(_js("LayerControl/read_rail_state"), [member_sel])
            focus_m = self._matrix(page, member_sel)
            assert focus_m["focusedClass"] is True, focus_m
            assert focus_m["grip"] == "1" and focus_m["tree"] == "0", focus_m
            assert focus_m["styles"]["boxShadow"] == hover_m["styles"]["boxShadow"], (
                "focus and hover share the same rail paint recipe",
                focus_m["styles"],
                hover_m["styles"],
            )

            assert not errors, f"console errors: {errors}"

    def test_role_folded_root_rows_match_rail_attributes(self, browser, tmp_path):
        """A role fold suppresses root rows through the rail projection too.

        The class-based CSS already hid the rows; this case pins the reducer
        contract that the same rows now report hidden rail attributes and the
        computed display agrees, and that expanding restores the rest snapshot.
        """
        with use_page(self._page, browser, tmp_path) as (page, errors):
            page.evaluate(_js("LayerControl/open_panel"))
            page.wait_for_selector(
                ".foliplus-layer-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=5000,
            )
            root_sel = (
                ".foliplus-layer-item:not(:has(.foliplus-fold-tree))"
                ":not(.foliplus-layer-item-folder)"
            )
            member_sel = ".foliplus-layer-item:has(.foliplus-fold-tree)"
            page.mouse.move(0, 0)
            page.evaluate(_js("LayerControl/clear_row_cursor"))
            rest = self._matrix(page, root_sel)
            assert rest["attrs"]["interaction"] == "rest", rest

            assert page.evaluate(_js("LayerControl/click_row_fold"), _ROLE) is True
            header = self._matrix(page, _ROLE)
            folded_root = self._matrix(page, root_sel)
            folded_member = self._matrix(page, member_sel)
            assert header["attrs"]["fold"] == "collapsed", header
            assert header["attrs"]["hiddenBy"] is None, header
            for folded in (folded_root, folded_member):
                assert_hidden_rail(folded, "role:overlay")

            assert page.evaluate(_js("LayerControl/click_row_fold"), _ROLE) is True
            expanded = self._matrix(page, root_sel)
            assert expanded["attrs"] == rest["attrs"], (expanded, rest)
            assert not errors, f"console errors: {errors}"

    def test_branch_folded_member_rows_match_rail_attributes(self, browser, tmp_path):
        """Folding a branch hides its member through the same rail projection.

        This is the branch-fold cell of the computed-style matrix: the folder
        header stays visible with a collapsed rail fold, its member reports the
        folder as hiddenBy with display:none, and a sibling root row keeps its
        rest snapshot. Unfolding returns the member to its original attributes.
        """
        with use_page(self._page, browser, tmp_path) as (page, errors):
            page.evaluate(_js("LayerControl/open_panel"))
            page.wait_for_selector(
                ".foliplus-layer-ctrl.foliplus-is-expanded",
                state="attached",
                timeout=5000,
            )
            member_sel = ".foliplus-layer-item:has(.foliplus-fold-tree)"
            root_sel = (
                ".foliplus-layer-item:not(:has(.foliplus-fold-tree))"
                ":not(.foliplus-layer-item-folder)"
            )
            page.mouse.move(0, 0)
            page.evaluate(_js("LayerControl/clear_row_cursor"))

            folder = self._matrix(page, _FOLDER)
            member = self._matrix(page, member_sel)
            root = self._matrix(page, root_sel)
            assert folder["attrs"]["fold"] == "expanded", folder
            assert member["attrs"]["interaction"] == "rest", member
            assert root["attrs"]["interaction"] == "rest", root
            folder_key = folder["attrs"]["orderKey"]
            assert folder_key and folder_key.startswith("folder:"), folder

            assert page.evaluate(_js("LayerControl/click_row_fold"), _FOLDER) is True
            folded_folder = self._matrix(page, _FOLDER)
            folded_member = self._matrix(page, member_sel)
            assert folded_folder["attrs"]["fold"] == "collapsed", folded_folder
            assert folded_member["attrs"]["interaction"] == "hidden", folded_member
            assert folded_member["attrs"]["fold"] == "hidden", folded_member
            assert folded_member["attrs"]["hiddenBy"] == folder_key, folded_member
            assert folded_member["styles"]["display"] == "none", folded_member
            assert self._matrix(page, root_sel)["attrs"] == root["attrs"]

            assert page.evaluate(_js("LayerControl/click_row_fold"), _FOLDER) is True
            restored = self._matrix(page, member_sel)
            assert restored["attrs"] == member["attrs"], (restored, member)
            assert not errors, f"console errors: {errors}"
