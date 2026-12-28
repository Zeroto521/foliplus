"""Rendering tests for BaseControl — shared assets, stylesheet tokens, panel CSS and the button radius guard."""

from __future__ import annotations

import io
import json
import re
from pathlib import Path
from types import SimpleNamespace

import folium
from conftest import (
    _js,
    make_browser_page,
    read_css,
    read_css_dir,
    render,
    render_control,
    use_page,
)
from PIL import Image

from foliplus import FullscreenControl, HeatmapControl, LayerControl, SearchControl
from foliplus.BaseControl import BaseControl


class TestBaseControlRendering:
    """Rendering tests for shared assets and the merged stylesheet."""

    def test_includes_common_css(self, base_map: folium.Map):
        html = render_control(SearchControl())
        assert "--foliplus-ctrl-bg" in html

    # ── BaseControl Python API ──

    def test_render_preserves_config(self, base_map: folium.Map):
        """After rendering, _config is still accessible and contains expected keys."""
        ctrl = SearchControl(mode="coord", zoom=15)
        ctrl.add_to(base_map)
        render(base_map)
        assert ctrl._config["name"] == "SearchControl"
        assert ctrl._config["mode"] == "coord"
        assert ctrl._config["zoom"] == 15

    def test_render_multiple_controls_has_unique_configs(self, base_map: folium.Map):
        """Each control has its own _config cache after rendering."""
        sc = SearchControl(mode="addr", zoom=10)
        fc = FullscreenControl(hide_self=False)
        sc.add_to(base_map)
        fc.add_to(base_map)
        render(base_map)
        assert sc._config["mode"] == "addr"
        assert fc._config["hide_self"] is False

    def test_injects_the_common_locale_tables(self, base_map: folium.Map):
        html = render_control(SearchControl())
        # Locale tables are bundled once per map into window.foliplus.localeTables.
        # A shared key in both languages proves each table is present; the
        # language is the table key, not a header inside it.
        assert '"foliplus.close_label": "Close"' in html
        assert '"foliplus.close_label": "关闭"' in html

    def test_all_languages_of_the_common_tables_are_injected(
        self, base_map: folium.Map
    ):
        """Both language tables are injected into HTML by BaseControl.py."""
        html = render_control(SearchControl())
        blob = html.split("window.foliplus.localeTables = ", 1)[1].split(";", 1)[0]
        assert set(json.loads(blob)) == {"en", "zh"}

    def test_component_tables_injected(self, base_map: folium.Map):
        """Per-component locale tables are injected in the shared header."""
        html = render_control(SearchControl())
        assert "window.foliplus.componentTables" in html

    def test_shared_assets_deduplicated(self, base_map: folium.Map):
        """Shared assets (runtime.js, the merged stylesheet, locale tables) are injected only once per map."""
        SearchControl().add_to(base_map)
        LayerControl().add_to(base_map)
        HeatmapControl().add_to(base_map)

        html = render(base_map)
        # Shared locale tables table definition is injected exactly once
        assert html.count("window.foliplus.localeTables = {") == 1
        assert html.count("window.foliplus.componentTables = {") == 1
        # Common CSS root custom properties definition is injected exactly once
        assert html.count("--foliplus-ctrl-bg:") == 1

    def test_shared_assets_survive_a_foreign_name_collision(self, base_map: folium.Map):
        """A foreign header child named foliplus_shared must not suppress the runtime bundle."""
        from branca.element import Element

        from foliplus._asset import _SHARED_ASSETS_NAME

        author = Element("<meta name='author-owned' content='1'>")
        base_map.get_root().header.add_child(author, name=_SHARED_ASSETS_NAME)
        SearchControl().add_to(base_map)
        LayerControl().add_to(base_map)

        html = render(base_map)
        # The author's element is kept ...
        assert "author-owned" in html
        # ... and the shared bundle is still injected exactly once.
        assert html.count("window.foliplus.localeTables = {") == 1

    def test_shared_assets_keep_the_canonical_name_without_a_collision(
        self, base_map: folium.Map
    ):
        """No foreign child: the bundle owns the canonical header name."""
        from foliplus._asset import _SHARED_ASSETS_NAME
        from foliplus.BaseControl import _SHARED_ASSETS_MARKER

        SearchControl().add_to(base_map)
        render(base_map)

        children = base_map.get_root().header._children
        assert (
            getattr(children[_SHARED_ASSETS_NAME], _SHARED_ASSETS_MARKER, False) is True
        )
        assert not any(name.startswith(f"{_SHARED_ASSETS_NAME}_") for name in children)

    def test_shared_assets_suffix_the_name_under_a_foreign_collision(
        self, base_map: folium.Map
    ):
        """The author keeps the canonical name; the bundle takes the first suffix."""
        from branca.element import Element

        from foliplus._asset import _SHARED_ASSETS_NAME
        from foliplus.BaseControl import _SHARED_ASSETS_MARKER

        author = Element("<meta name='author-owned' content='1'>")
        header = base_map.get_root().header
        header.add_child(author, name=_SHARED_ASSETS_NAME)
        SearchControl().add_to(base_map)
        render(base_map)

        assert header._children[_SHARED_ASSETS_NAME] is author
        bundle = header._children[f"{_SHARED_ASSETS_NAME}_1"]
        assert getattr(bundle, _SHARED_ASSETS_MARKER, False) is True

    def test_shared_assets_marker_survives_pickle(self, base_map: folium.Map):
        """branca's pickle round-trip must preserve the identity marker."""
        import pickle

        from foliplus._asset import _SHARED_ASSETS_NAME
        from foliplus.BaseControl import _SHARED_ASSETS_MARKER

        SearchControl().add_to(base_map)
        render(base_map)
        bundle = base_map.get_root().header._children[_SHARED_ASSETS_NAME]

        restored = pickle.loads(pickle.dumps(bundle))
        assert getattr(restored, _SHARED_ASSETS_MARKER, False) is True

    def test_shared_assets_recover_after_a_late_canonical_overwrite(
        self, base_map: folium.Map
    ):
        """A late author overwrite loses the marker; the next control must still
        leave exactly one bundle on the page."""
        from branca.element import Element

        from foliplus._asset import _SHARED_ASSETS_NAME
        from foliplus.BaseControl import _SHARED_ASSETS_MARKER

        header = base_map.get_root().header
        SearchControl().add_to(base_map)
        render(base_map)
        author = Element("<meta name='late-author' content='1'>")
        # branca's add_child assigns by name, so this replaces the bundle.
        header.add_child(author, name=_SHARED_ASSETS_NAME)

        LayerControl().add_to(base_map)
        html = render(base_map)

        assert header._children[_SHARED_ASSETS_NAME] is author
        bundles = [
            child
            for child in header._children.values()
            if getattr(child, _SHARED_ASSETS_MARKER, False)
        ]
        assert len(bundles) == 1
        assert html.count("window.foliplus.localeTables = {") == 1

    # ── shared stylesheet design tokens ──

    def test_z_index_floating_css_variable(self, base_map: folium.Map):
        """--foliplus-z-index-floating CSS custom property is defined in the shared stylesheet."""
        html = render_control(SearchControl())
        assert "--foliplus-z-index-floating" in html
        assert "9990" in html

    def test_z_index_ladder_tokens(self):
        """The z-index ladder is fully tokenized in token.css (no magic numbers in components)."""
        css = read_css_dir("foliplus/css/common", "token.css")
        assert "--foliplus-z-index-floating" in css
        assert "--foliplus-z-index-hint" in css
        assert "--foliplus-z-index-fullscreen" in css
        assert "--foliplus-z-index-top" in css

    def test_portal_popup_carries_a_z_index_token(self):
        """The portalled dropdown list must outrank an expanded panel.

        An expanded panel raises its .leaflet-bottom section to base+9 (9999),
        above the floating band the menu shell gives the list. Without its own
        z-index the popup is painted under the panel — the five heatmap
        controls then look dead while the DOM still has the listbox. Assert the
        rule references the ladder token rather than pinning a number here.
        """
        css = read_css_dir("foliplus/css/common", "dropdown.css")
        marker = ".foliplus-dropdown-list.foliplus-dropdown-portal"
        assert marker in css
        rule = css[css.index(marker) :]
        rule = rule[: rule.index("}")]
        assert "z-index: var(--foliplus-z-index-" in rule, (
            "the portalled dropdown list needs a z-index from the token ladder "
            f"(got rule: {rule!r})"
        )

    def test_z_policy_table_landing(self):
        """The three-family z policy table has a single landing in token.css."""
        css = read_css_dir("foliplus/css/common", "token.css")
        # One section names all three vocabularies and their ownership.
        assert "layer z" in css
        assert "control z" in css
        assert "export z" in css
        assert "Ownership" in css
        assert "Ladder" in css

    def test_z_policy_export_scale_row_is_in_export_ladder(self):
        """The policy table's export-scale row is 9490 (export-base - 10), not 850.

        The old 850 collided with the layer-z band; the row moves with
        the value so the table stays the single source of stacking intent.
        """
        css = read_css_dir("foliplus/css/common", "token.css")
        assert "--foliplus-export-scale-z" in css
        assert "9490" in css
        # The old layer-band value must not survive as the documented row.
        assert "850        export z" not in css

    def test_z_policy_export_header_pointer(self):
        """ExportControl.css points at the policy table instead of re-laddering."""
        css = read_css("foliplus/css/control/ExportControl.css")
        assert "token.css" in css
        # Cross-system hint/fullscreen narration no longer lives here.
        assert "JS-managed by runtime.js" not in css

    def test_motion_ladder_tokens(self):
        """The motion ladder is tokenized in token.css. `fastest` is the entrance
        tier; fast/normal/slow carry the per-component --*-duration values over.
        No value moves."""
        tokens = read_css_dir("foliplus/css/common", "token.css")
        assert "--foliplus-motion-fastest: 0.2s" in tokens
        assert "--foliplus-motion-fast: 0.5s" in tokens
        assert "--foliplus-motion-normal: 0.7s" in tokens
        assert "--foliplus-motion-slow: 0.8s" in tokens

    def test_hint_entrance_reads_motion_quick(self):
        """The hint entrance reads its duration from the motion ladder instead
        of carrying a bare 0.2s."""
        css = read_css_dir("foliplus/css/common", "hint.css")
        assert "animation: foliplus-hint-in var(--foliplus-motion-fastest)" in css

    def test_brand_red_rgb_is_same_source(self):
        """--foliplus-red-500-rgb stays the same source as --foliplus-red-500.

        The rgb triple is the hex colour: recolouring the brand red must not
        leave the alpha-composited glow/focus halo on a different red, or the
        two hand-written literals drift. A drift fails here before it ships.
        """
        tokens = read_css_dir("foliplus/css/common", "token.css")
        hex_match = re.search(r"--foliplus-red-500:\s*(#[0-9a-fA-F]{6})", tokens)
        rgb_match = re.search(
            r"--foliplus-red-500-rgb:\s*(\d+),\s*(\d+),\s*(\d+)", tokens
        )
        assert hex_match is not None, "token sheet must declare --foliplus-red-500"
        assert rgb_match is not None, "token sheet must declare --foliplus-red-500-rgb"
        r, g, b = (int(part) for part in rgb_match.groups())
        assert (r, g, b) == tuple(
            int(hex_match.group(1)[i : i + 2], 16) for i in (1, 3, 5)
        )

    def test_ctrl_fold_classes(self, base_map: folium.Map):
        """ctrl-fold is a common pattern for expand/collapse panels."""
        html = render_control(SearchControl())
        assert "ctrl-fold" in html
        assert "collapsed" in html
        assert "expanded" in html

    def test_panel_structure_classes(self, base_map: folium.Map):
        """Shared panel scaffolding classes are present."""
        html = render_control(HeatmapControl())
        assert "foliplus-panel" in html
        assert "foliplus-panel-header" in html
        assert "foliplus-panel-content" in html

    def test_button_focus_visible_rule(self, base_map: folium.Map):
        """The shared stylesheet includes a :focus-visible rule for all buttons."""
        html = render_control(SearchControl())
        assert ":focus-visible" in html
        assert "foliplus-toggle-btn" in html

    def test_button_disabled_rule(self, base_map: folium.Map):
        """The shared stylesheet includes a :disabled rule for all buttons."""
        html = render_control(SearchControl())
        assert ":disabled" in html
        assert "pointer-events: none" in html

    def test_panel_max_height_variable(self, base_map: folium.Map):
        """The shared stylesheet defines --foliplus-panel-max-height."""
        html = render_control(SearchControl())
        assert "--foliplus-panel-max-height" in html
        assert "panel-max-height" in html

    def test_unified_button_hover_border_radius(self, base_map: folium.Map):
        """Unified button hover rule includes border-radius."""
        html = render_control(SearchControl())
        assert "border-radius: var(--foliplus-radius-sm)" in html

    def test_panel_btn_full_width_text_centered(self):
        """`.foliplus-panel-btn` stays full-width; its label is centered on both axes.

        Shared recipe for Reset (LayerControl style) and Clear (Heatmap) —
        button.css keeps the two from drifting. The button itself still
        stretches (`flex: 1`) with no extra margin (the footer row's padding is
        the only inset); the text inside is centered vertically and
        horizontally. Box model / alignment only; hover, active, focus, and
        colors live in the same rule and are deliberately not asserted here.
        """
        css = read_css_dir("foliplus/css/common", "button.css")
        idx = css.find(".foliplus-panel-btn {")
        assert idx != -1, "shared panel-btn recipe missing from button.css"
        block = css[idx : css.index("}", idx) + 1]
        # Still stretches across the footer row, no extra offset.
        assert "flex: 1" in block
        assert "margin" not in block
        # Label text centered on both axes inside the button (flex centering).
        assert "display: flex" in block
        assert "align-items: center" in block
        assert "justify-content: center" in block
        # Rejected: the content-width shrink reading of "centered".
        assert "align-self: center" not in block
        assert "flex: 0 0 auto" not in block
        assert "min-width: 120px" not in block

    def test_panel_btn_shared_by_reset_and_clear(self):
        """Reset (LayerControl) and Clear (Heatmap) both ride `.foliplus-panel-btn`.

        button.css: the two cannot drift. The shared class is the hook that
        applies the one centered-text recipe to both.
        """
        html = render_control(HeatmapControl())
        # The pair is split across the shared (panel-btn) and the component
        # (heatmap-btn-clear) bundles, so assert both tokens are present; the
        # same-button contract is asserted in the jsdom template test.
        assert "foliplus-panel-btn" in html
        assert "foliplus-heatmap-btn-clear" in html

        # The DOM contract (panel-btn + caller class on the same button) is
        # asserted in the jsdom template test; the Python layer only pins the
        # CSS recipe that both buttons share.
        button_css = Path("foliplus/css/common/button.css").read_text(encoding="utf-8")
        assert ".foliplus-panel-btn" in button_css

    def test_collapsed_shadow_shared(self, base_map: folium.Map):
        """foliplus-ctrl-fold.foliplus-is-collapsed uses --foliplus-shadow-ctrl-strong (shared shadow for all collapsed controls)."""
        html = render_control(SearchControl())
        assert "shadow-ctrl-strong" in html
        # The shadow rule is in the shared stylesheet, not in component CSS
        assert "ctrl-fold.foliplus-is-collapsed" in html

    def test_expanded_shadow_shared(self, base_map: folium.Map):
        """foliplus-ctrl-fold.foliplus-is-expanded uses --foliplus-panel-shadow (shared shadow for all expanded controls)."""
        html = render_control(SearchControl())
        assert "panel-shadow" in html
        assert "ctrl-fold.foliplus-is-expanded" in html

    def test_form_select_joins_input_hover_list(self):
        """`.foliplus-form-select` rides the shared input hover/focus recipe.

        The shared `:is(...)` list in input.css covers `.foliplus-heatmap-ctrl
        select` and the bare form-select class used by LayerControl label
        / label panels. Same hover language as color/number.
        """
        css = read_css_dir("foliplus/css/common", "input.css")
        idx = css.find(":is(")
        assert idx != -1
        # The hover/focus list must name the bare shared class.
        block = css[idx : css.index(":is(:hover", idx)]
        assert ".foliplus-form-select" in block

    def test_toggle_switch_press_scales_knob(self):
        """Toggle knob drops to the button-family press scale on :active.

        Checked keeps its translateX so the knob stays on the "on" side while
        it shrinks.
        """
        css = read_css_dir("foliplus/css/common", "form.css")
        assert "input:active + .foliplus-toggle-slider::before" in css
        assert "input:checked:active + .foliplus-toggle-slider::before" in css
        assert "scale(var(--foliplus-scale-press))" in css
        # The checked-press leg must keep the on-side offset.
        assert (
            "translateX(var(--foliplus-size-20)) scale(var(--foliplus-scale-press))"
            in css
        )

    def test_menu_item_press_uses_soft_wash(self):
        """Dropdown/list items answer :active with the soft accent wash.

        Same vocabulary as the Heatmap scheme picker's persistent selection
        (`--foliplus-accent-soft-bg`). Disabled entries never answer; search
        results keep record ink on press.
        """
        css = read_css_dir("foliplus/css/common", "menu.css")
        assert (
            '.foliplus-layer-more-menu button:not([aria-disabled="true"]):active' in css
        )
        assert "background: var(--foliplus-accent-soft-bg)" in css
        # Search result is a record: text stays text-primary on press too.
        assert ".foliplus-search-result-item:not([disabled]):active" in css
        assert "color: var(--foliplus-text-primary)" in css
        # Disabled menu entries keep their muted non-answer.
        assert '.foliplus-layer-more-menu button[aria-disabled="true"]:active' in css

    def test_layer_more_menu_focus_ring_uses_shared_tokens(self):
        """Layer overflow menu items take the shared focus-ring + fast transition."""
        css = read_css_dir("foliplus/css/control/LayerControl", "menu.css")
        idx = css.find(".foliplus-layer-more-menu button:focus-visible")
        assert idx != -1
        block = css[idx : css.index("}", idx)]
        assert "var(--foliplus-focus-ring)" in block
        assert "box-shadow var(--foliplus-transition-fast)" in block


class TestButtonRadiusBrowser:
    """Guard: foliplus button :hover keeps its radius under Bootstrap."""

    # --foliplus-radius-sm resolves through --foliplus-size-4 (4px).
    RADIUS_SM = "4px"

    @staticmethod
    def _make_page(browser, tmp_path):
        m = folium.Map(location=[26.08, 119.30], zoom_start=12)
        # Any foliplus control injects the shared stylesheet into the page;
        # without one the foliplus CSS never ships and the buttons would
        # render with Bootstrap's reset alone.
        LayerControl().add_to(m)
        html = m.get_root().render()
        page, errors = make_browser_page(browser, tmp_path, html, "btn_radius")
        # Inject the three button kinds the guard covers (shared snippet).
        assert page.evaluate(_js("BaseControl/button_probe")) == [
            "tb",
            "tool",
            "panel",
        ]
        return page, errors

    def _radius(self, page, selector: str) -> str:
        return page.evaluate(_js("BaseControl/read_border_radius"), selector)

    def _corner_pink_counts(self, page, selector: str) -> list[int]:
        """Per-corner pink-pixel counts (6x6 block) of the hovered button.

        A square corner (radius 0) is fully pink under :hover (accent-light
        fills the whole box); a rounded corner leaves the corner pixels
        unpainted. 'pink' = --foliplus-accent-light (#fde8e8), tolerance 24.
        Uses the element screenshot so the `:hover` transform scale is
        included in the sampled box (a layout-bounding-box clip would shift
        the corners off the rendered glyph).
        """
        shot = page.locator(selector).screenshot()
        img = Image.open(io.BytesIO(shot)).convert("RGB")
        w, h = img.size
        size = 6
        corners = [(0, 0), (w - size, 0), (0, h - size), (w - size, h - size)]
        counts = []
        for cx, cy in corners:
            n = 0
            for dx in range(size):
                for dy in range(size):
                    r, g, b = img.getpixel((cx + dx, cy + dy))
                    if (
                        abs(r - 0xFD) <= 24
                        and abs(g - 0xE8) <= 24
                        and abs(b - 0xE8) <= 24
                    ):
                        n += 1
            counts.append(n)
        return counts

    def test_radius_under_bootstrap(self, browser, tmp_path):
        """Toggle keeps 4px radius on hover; tool flips 0 -> 4; panel stays 4."""
        with use_page(self._make_page, browser, tmp_path) as (page, errors):
            # toggle: rounded at rest, rounded on hover (Bootstrap reset must not win)
            assert self._radius(page, "#tb") == self.RADIUS_SM
            page.hover("#tb")
            assert self._radius(page, "#tb") == self.RADIUS_SM
            # tool: square at rest, rounded on hover
            assert self._radius(page, "#tool") == "0px"
            page.hover("#tool")
            assert self._radius(page, "#tool") == self.RADIUS_SM
            # panel: rounded at rest
            assert self._radius(page, "#panel") == self.RADIUS_SM
            assert not errors, f"JS errors: {errors}"

    def test_hover_corners_paint_rounded_under_bootstrap(self, browser, tmp_path):
        """Visual pin: hovered corners are not fully pink (radius not zero)."""
        with use_page(self._make_page, browser, tmp_path) as (page, errors):
            for sel in ("#tb", "#tool", "#panel"):
                page.hover(sel)
                # Wait for the hover transition to actually finish
                # (background-color reaches accent-light) instead of a fixed
                # timeout. A mid-transition screenshot reads a partially-filled
                # blend whose corners are not yet full pink, which flakes the
                # corner-pink density check on raster timing.
                page.wait_for_function(
                    _js("BaseControl/wait_button_hover_settled"),
                    arg=sel,
                    timeout=5000,
                )
                counts = self._corner_pink_counts(page, sel)
                # A square corner would be all 36 pink; rounded corners leave gaps.
                assert all(c < 36 for c in counts), (
                    f"{sel}: corner fully pink under Bootstrap ({counts}) — "
                    "border-radius lost to the host button reset"
                )
            assert not errors, f"JS errors: {errors}"


class TestSharedLocaleTrim:
    """The trimming rule: trim only when every control on the figure agrees.

    ``None`` means "keep every language" (one auto-detect control, or two
    different explicit codes); a code means every control resolved that same
    non-empty code.
    """

    @staticmethod
    def _tables(html: str) -> dict[str, dict[str, dict[str, str]]]:
        marker = "window.foliplus.componentTables = "
        start = html.index(marker) + len(marker)
        end = html.index(";\n", start)
        return json.loads(html[start:end])

    def _langs(self, html: str, component: str = "SearchControl") -> set[str]:
        return set(self._tables(html).get(component, {}))

    def test_one_control_trims_to_its_code(self, base_map: folium.Map):
        SearchControl(locale="zh").add_to(base_map)
        assert self._langs(render(base_map)) == {"zh"}

    def test_all_controls_agreeing_trim_to_that_code(self, base_map: folium.Map):
        SearchControl(locale="zh").add_to(base_map)
        FullscreenControl(locale="zh").add_to(base_map)
        html = render(base_map)
        assert self._langs(html) == {"zh"}
        assert self._langs(html, "FullscreenControl") == {"zh"}

    def test_different_codes_keep_every_language(self, base_map: folium.Map):
        SearchControl(locale="zh").add_to(base_map)
        FullscreenControl(locale="en").add_to(base_map)
        html = render(base_map)
        assert {"en", "zh"} <= self._langs(html)
        assert {"en", "zh"} <= self._langs(html, "FullscreenControl")

    def test_an_auto_detect_control_keeps_every_language(self, base_map: folium.Map):
        SearchControl(locale="zh").add_to(base_map)
        FullscreenControl().add_to(base_map)  # _locale_code == ""
        assert {"en", "zh"} <= self._langs(render(base_map))

    def test_nested_controls_are_counted(self):
        parent = SearchControl(locale="zh")
        parent.add_child(FullscreenControl(locale="zh"))
        assert (
            BaseControl._shared_locale_code(
                SimpleNamespace(_children={"parent": parent})
            )
            == "zh"
        )

        mixed = SearchControl(locale="zh")
        mixed.add_child(FullscreenControl(locale="en"))
        assert (
            BaseControl._shared_locale_code(SimpleNamespace(_children={"p": mixed}))
            is None
        )

    def test_nested_control_participates_in_the_rendered_decision(
        self, base_map: folium.Map
    ):
        # The walk above is unit-tested; this drives the same nesting through
        # render(), so a child with another locale keeps every language in the
        # payload the page actually gets.
        parent = SearchControl(locale="zh")
        parent.add_to(base_map)
        parent.add_child(FullscreenControl(locale="en"))
        assert {"en", "zh"} <= self._langs(render(base_map))

    def test_the_cache_does_not_cross_locale_decisions(self, base_map: folium.Map):
        # Same process, three decisions in a row: each figure keeps its own.
        SearchControl(locale="zh").add_to(base_map)
        html_zh = render(base_map)

        other = folium.Map(location=[26.08, 119.30], zoom_start=12)
        SearchControl(locale="en").add_to(other)
        html_en = render(other)

        mixed = folium.Map(location=[26.08, 119.30], zoom_start=12)
        SearchControl(locale="zh").add_to(mixed)
        FullscreenControl(locale="en").add_to(mixed)
        html_mixed = render(mixed)

        assert self._langs(html_zh) == {"zh"}
        assert self._langs(html_en) == {"en"}
        assert {"en", "zh"} <= self._langs(html_mixed)
