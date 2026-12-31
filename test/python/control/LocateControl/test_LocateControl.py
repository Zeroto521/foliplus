"""Tests for foliplus.LocateControl."""

from __future__ import annotations

import re

import folium
import pytest
from conftest import (
    _js,
    assert_config_value,
    assert_locale,
    make_browser_page,
    read_css,
    read_css_dir,
    render_control,
    use_page,
)

from foliplus import LocateControl


class TestLocateControlConstructor:
    """Python-side property tests."""

    def test_name(self):
        assert LocateControl()._name == "LocateControl"

    def test_default_zoom(self):
        assert LocateControl().zoom == 15

    def test_custom_zoom(self):
        assert LocateControl(zoom=16).zoom == 16

    def test_default_position(self):
        assert LocateControl().position == "bottomright"

    def test_custom_position(self):
        assert LocateControl(position="topleft").position == "topleft"

    def test_default_locale(self):
        assert LocateControl()._locale_code == ""

    def test_custom_locale(self):
        assert LocateControl(locale="zh")._locale_code == "zh"

    def test_invalid_zoom_raises_too_low(self):
        """Zoom below 1 raises ValueError."""
        with pytest.raises(ValueError, match="zoom must be an int between 1 and 18"):
            LocateControl(zoom=0)

    def test_invalid_zoom_raises_too_high(self):
        """Zoom above 18 raises ValueError."""
        with pytest.raises(ValueError, match="zoom must be an int between 1 and 18"):
            LocateControl(zoom=19)


class TestLocateControlRendering:
    """Rendering output tests (stable across minification)."""

    def test_rendered_content(self):
        """Key content is present in rendered output."""
        html = render_control(LocateControl())
        assert "foliplus-locate-btn" in html
        assert "leaflet-bar" in html or "foliplus-ctrl-fold" in html

    def test_zoom_config(self):
        html = render_control(LocateControl())
        assert_config_value(html, "zoom", 15)

    def test_custom_zoom_config(self):
        html = render_control(LocateControl(zoom=16))
        assert_config_value(html, "zoom", 16)

    def test_loading_state_css(self):
        """The button swaps the crosshair for a spinner while locating."""
        css = read_css("foliplus/css/control/LocateControl.css")
        assert ".locate-btn-icon" in css
        assert ".locate-btn-loading" in css
        assert "&.foliplus-is-locating" in css
        assert "pointer-events: none" in css

    def test_loading_keeps_full_strength(self):
        """`.foliplus-is-locating` swaps the crosshair for a spinner without dimming.

        Busy is the shared spinner alone. Opacity 30% is the disabled
        recipe — loading must not steal that language. Clicks stay
        swallowed via pointer-events.
        """
        css = read_css("foliplus/css/control/LocateControl.css")
        idx = css.find("&.foliplus-is-locating")
        assert idx != -1
        block = css[idx : css.index("}", idx)]
        assert "opacity" not in block
        assert "pointer-events: none" in block

    def test_does_not_redefine_transform(self):
        """The hover/active icon scale stays with the shared stylesheet alone.

        css/common/button.css' ":hover svg" rule is a descendant selector, so it already
        scales the SVG nested inside the wrapper spans. A transform on the
        wrapper would compound with it — the icon scaled three times on hover.
        """
        css = read_css("foliplus/css/control/LocateControl.css")
        # Strip comments: the rationale above names "transform" in prose, and
        # this guard must only see live declarations.
        decls = [l for l in re.sub(r"/\*.*?\*/", "", css, flags=re.S).splitlines()]
        assert not [l for l in decls if "transform" in l], "transform redefined locally"

    def test_button_ships_both_icons(self):
        """The button markup carries the idle crosshair and the loading spinner."""
        html = render_control(LocateControl())
        assert "locate-btn-icon" in html
        assert "locate-btn-loading" in html
        # The spinner markup ships from the shared Icons.ICON_LOADING in common.js.
        assert "foliplus-spin" in html

    def test_spins_with_shared_keyframes(self):
        """The loading state reuses the shared foliplus spinner, no local animation."""
        # The animation lives in reset.css; LocateControl.css only toggles
        # which icon shows.
        assert "@keyframes foliplus-spin" in read_css_dir(
            "foliplus/css/common", "reset.css"
        )
        assert "@keyframes" not in read_css("foliplus/css/control/LocateControl.css")

    def test_contains_gcoord_dependency(self):
        """WGS-84 → map CRS conversion needs gcoord."""
        html = render_control(LocateControl())
        assert "gcoord.global.prod.js" in html

    def test_locale_zh(self):
        html = render_control(LocateControl(locale="zh"))
        assert_locale(html, "定位", "LocateControl.title")

    def test_locale_en(self):
        html = render_control(LocateControl(locale="en"))
        assert_locale(html, "Locate", "LocateControl.title")


class TestLocateControlBrowser:
    """Browser-based smoke tests for LocateControl."""

    def _make_page(self, browser, tmp_path, prelude=None):
        """Build a page with LocateControl and return (page, errors).

        prelude is installed via page.add_init_script before the page's own
        scripts. The spinner case uses it to park the reverse-geocode request,
        so its pending state does not depend on the network.
        """
        m = folium.Map(location=[26.08, 119.30], zoom_start=12)
        LocateControl().add_to(m)
        html = m.get_root().render()
        page, errors = make_browser_page(
            browser, tmp_path, html, "locate", prelude=prelude
        )
        page.wait_for_selector(".foliplus-locate-btn", state="attached", timeout=10000)
        return page, errors

    def test_button_present(self, browser, tmp_path):
        """The locate button is rendered by default."""
        with use_page(self._make_page, browser, tmp_path) as (page, errors):
            has_btn = page.evaluate(_js("LocateControl/read_locate_btn_present"))
            assert has_btn, "Locate button not found"
            assert not errors, f"JS errors: {errors}"

    def test_click_triggers_geolocation(self, browser, tmp_path):
        """Clicking the button calls navigator.geolocation.getCurrentPosition."""
        with use_page(self._make_page, browser, tmp_path) as (page, errors):
            called = page.evaluate(_js("LocateControl/click"))
            assert called, "geolocation.getCurrentPosition was not invoked on click"
            page.wait_for_selector(".foliplus-pin", state="attached", timeout=5000)
            assert not errors, f"JS errors: {errors}"

    def test_geolocation_unsupported_shows_hint(self, browser, tmp_path):
        """Missing navigator.geolocation shows an error hint, no JS errors."""
        with use_page(self._make_page, browser, tmp_path) as (page, errors):
            page.evaluate(_js("LocateControl/geolocation_unsupported"))
            page.wait_for_timeout(300)
            assert not errors, f"JS errors: {errors}"

    def test_click_places_marker(self, browser, tmp_path):
        """Clicking with geolocation success places a location marker."""
        with use_page(self._make_page, browser, tmp_path) as (page, errors):
            page.evaluate(_js("LocateControl/click_success"))
            page.wait_for_selector(".foliplus-pin", state="attached", timeout=5000)
            # The marker's popup should show the located coordinates.
            popup = page.evaluate(_js("LocateControl/read_popup"))
            assert popup and "119.3" in popup["text"] and "26.08" in popup["text"], (
                f"Expected located coords in popup, got: {popup!r}"
            )
            assert not errors, f"JS errors: {errors}"

    def test_popup_long_address_wraps_instead_of_overflowing(self, browser, tmp_path):
        """A long unspaced address wraps inside the popup and scrolls, not grows.

        The user screenshot (542x142) showed "Road,Chenxiang,..." painting
        outside the popup: the address is one comma-joined token with no spaces,
        so there is no break opportunity. jsdom cannot compute the cascade, so
        the layout contract is measured here in a real browser: the shared
        .foliplus-popup-content rule must break anywhere and cap the height.
        """
        with use_page(self._make_page, browser, tmp_path) as (page, errors):
            page.evaluate(_js("LocateControl/click_success"))
            page.wait_for_selector(".foliplus-pin", state="attached", timeout=5000)
            metrics = page.evaluate(_js("LocateControl/measure_popup_overflow"))
            assert metrics, "no popup content to measure"
            assert metrics["overflowWrap"] == "anywhere", metrics
            assert metrics["overflowY"] == "auto", metrics
            assert metrics["scrollWidth"] <= metrics["clientWidth"] + 1, metrics
            assert metrics["popupWidth"] <= 302, metrics
            assert metrics["clientHeight"] <= metrics["viewportHeight"] * 0.4 + 1, (
                metrics
            )
            assert metrics["scrollHeight"] > metrics["clientHeight"], metrics
            assert not errors, f"JS errors: {errors}"

    def test_popup_spinner_stays_bounded(self, browser, tmp_path):
        """The reverse-geocode loading spinner renders at icon size, not full width.

        ``Icons.ICON_LOADING`` declares a ``viewBox`` but no ``width``/``height``, so it
        has no intrinsic size. Its flex parent — the popup — then sizes it from a
        flex base size of 0 and it grows to fill the popup (measured 213px wide in
        a 213px popup, 301px in a full-viewport one). ``.foliplus-spin`` in
        common.css pins it to ``1em``; with that rule removed this test measures
        the spinner as wide as the popup.
        """
        # The pending state is injected, not raced: the reverse request is
        # parked by hold_reverse_geocode.js until the assertions are done. A
        # real round-trip lasts as long as the network takes, so on a warm
        # connection the address lands before the read and the spinner is
        # already gone (measured 5/5 failures on main with the request answered
        # immediately). Releasing it afterwards proves the pending state is the
        # live one and keeps this case off the network.
        hold = _js("LocateControl/hold_reverse_geocode")
        with use_page(self._make_page, browser, tmp_path, prelude=hold) as (
            page,
            errors,
        ):
            page.evaluate(_js("LocateControl/click_success"))
            page.wait_for_selector(".foliplus-pin", state="attached", timeout=5000)
            # The parked request is what the pending state *is*: one reverse
            # call in flight. Without this, a popup that never issues the
            # request could satisfy the assertions below for the wrong reason.
            assert page.evaluate(_js("LocateControl/read_geo_hold_seen")) == 1, (
                "the reverse-geocode request was not parked"
            )
            popup = page.evaluate(_js("LocateControl/read_popup"))
            spin = popup["spinner"]
            assert spin, f"no loading spinner found in the popup: {popup!r}"
            assert spin["width"] <= 40, f"spinner too wide: {spin!r}"
            assert spin["height"] <= 40, f"spinner too tall: {spin!r}"

            # Release: the address must land, so the assertions above read the
            # live pending state rather than a popup that never progresses.
            assert page.evaluate(_js("LocateControl/release_reverse_geocode"))
            page.wait_for_function(
                _js("LocateControl/wait_address_settled"), timeout=5000
            )
            settled = page.evaluate(_js("LocateControl/read_popup"))
            assert settled["spinner"] is None, (
                f"spinner stuck after release: {settled!r}"
            )
            assert not errors, f"JS errors: {errors}"

    def test_button_spins_while_locating(self, browser, tmp_path):
        """While geolocation is in flight the crosshair swaps for the spinner."""
        with use_page(self._make_page, browser, tmp_path) as (page, errors):
            state = page.evaluate(_js("LocateControl/locate_pending"))
            assert state["loading"], f"button not marked loading: {state!r}"
            assert state["spinnerVisible"], f"spinner not shown: {state!r}"
            assert state["spinnerAnimating"], f"spinner not animating: {state!r}"
            assert not state["iconVisible"], f"crosshair still shown: {state!r}"
            assert not errors, f"JS errors: {errors}"

    def test_button_returns_to_idle_after_locate(self, browser, tmp_path):
        """Once geolocation settles the spinner gives way to the crosshair."""
        with use_page(self._make_page, browser, tmp_path) as (page, errors):
            page.evaluate(_js("LocateControl/locate_pending"))
            # The loading class is cleared synchronously in the success
            # callback, before flyTo animates, so no marker wait is needed.
            state = page.evaluate(_js("LocateControl/locate_resolve"))
            assert not state["loading"], f"loading class stuck: {state!r}"
            assert state["iconVisible"], f"crosshair not restored: {state!r}"
            assert not state["spinnerVisible"], f"spinner still shown: {state!r}"
            assert not errors, f"JS errors: {errors}"

    def test_button_spins_on_geolocation_error(self, browser, tmp_path):
        """A rejected geolocation clears the spinner too."""
        with use_page(self._make_page, browser, tmp_path) as (page, errors):
            state = page.evaluate(_js("LocateControl/locate_reject"))
            assert state["loading"], f"spinner not shown before the reject: {state!r}"
            assert state["spinnerVisible"], f"spinner not shown: {state!r}"
            assert not state["iconVisible"], f"crosshair not hidden: {state!r}"
            assert not state["loadingAfter"], f"loading stuck after reject: {state!r}"
            assert not state["spinnerVisibleAfter"], (
                f"spinner stuck after reject: {state!r}"
            )
            assert not errors, f"JS errors: {errors}"

    def test_hint_icon_is_sanitised_in_the_dom(self, browser, tmp_path):
        """A registered hint icon is gated before it reaches the DOM.

        ``hint.registerIcon`` is a public runtime API, so a hostile icon string
        lands in an innerHTML sink on every hint carrying that key. The gate
        runs at registration and the browser re-parses whatever it serialises
        — jsdom's DOMParser and insertion model disagree with a real browser's,
        so only a browser shows what actually lands and whether any of it is
        still live.
        """
        with use_page(self._make_page, browser, tmp_path) as (page, errors):
            r = page.evaluate(_js("LocateControl/hint_icon_sanitized"))

            # Hostile payload: every active construct is stripped or emptied,
            # and no handler in it fired.
            h = r["hostile"]
            assert h["hint"] is True
            assert h["scripts"] == 0
            assert h["imgs"] == 0
            # <foreignObject> is the SVG's only HTML-namespace escape hatch, so
            # the wrapper itself must go — an empty wrapper left behind would
            # still be an injection point for later DOM mutation.
            assert h["foreign"] == 0
            assert not h["onload"]
            assert not h["onmouseover"]
            assert not any(r["leaked"]), f"handler leaked: {r['leaked']}"

            # foreignObject is the blacklist entry that carries the most weight:
            # it is where the browser is permitted to host foreign markup. With
            # only SVG children inside it the wrapper would otherwise look like
            # harmless layout, so this pins that the tag rule — not the HTML
            # namespace check — is what strips it.
            f = r["foreignSvg"]
            assert f["hint"] is True
            assert f["foreign"] == 0
            assert f["rectInsideForeign"] == 0
            assert f["text"] == "fsvg"

            # Benign payload: the allowlist keeps presentation attributes and
            # their CSS hooks, so the icon still matches its stylesheet rule.
            b = r["benign"]
            assert b["hint"] is True
            assert b["iconSpan"] is True
            assert b["svg"] is True
            assert b["rootClass"] == "foliplus-spin"
            assert b["rootMatches"] is True
            assert b["rectClass"] == "foliplus-spin"
            assert b["rectMatches"] is True
            assert b["fill"] == "currentColor"
            assert b["stroke"] == "currentColor"
            assert b["text"] == "locating"

            # A second round trip through innerHTML keeps the same shape.
            assert r["roundTrip"]["svg"] is True
            assert r["roundTrip"]["matches"] is True
            assert r["roundTrip"]["rectMatches"] is True

            # The hint text stayed a TextNode: a rogue locale value cannot
            # become markup.
            assert h["text"] == r["poisonText"]

            # An icon whose whole tree is active content is dropped, with the
            # text still shown.
            assert r["dropped"]["iconSpan"] is False
            assert r["dropped"]["text"] == "dead"
            assert not errors, f"JS errors: {errors}"
