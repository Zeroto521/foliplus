"""Pseudo-fullscreen and policy-reject browser tests for foliplus.FullscreenControl.

The pseudo/reject tests exercise the non-native-Fullscreen-API paths; the
surface-scope tests additionally pin where production overlays land:

* ``_make_pseudo_page`` disables the API before the control script runs, so
  the control falls back to pseudo-fullscreen mode.
* Late-downgrade keeps the native API alive at load time and flips
  ``document.fullscreenEnabled`` to ``False`` only after every module has
  been evaluated — a lazy ``isEnabled`` read is the only implementation
  that survives.
* Reject patches ``requestFullscreen`` to always fail — the realistic
  shape of a browser-policy denial.
"""

from __future__ import annotations

import folium
from conftest import _js, make_browser_page, use_page

from foliplus import FullscreenControl

from .helper import _enter_fullscreen, _make_page, _make_pseudo_page


def _native_html(locale: str | None = None) -> str:
    """Render a native-fullscreen page for browser tests.

    Pass ``locale="en"`` only for gates that read hint text: the hint string
    is locale-dependent, and Playwright's default browser language is not
    something those gates should depend on. Gates that only inspect DOM
    state should leave it unset so the page renders with the ambient locale.
    """
    m = folium.Map(location=[26.08, 119.30], zoom_start=12)
    FullscreenControl(
        is_self_hidden=True, is_others_hidden=False, locale=locale
    ).add_to(m)
    return m.get_root().render()


class TestFullscreenPseudoBrowser:
    """Browser tests for the pseudo-fullscreen and reject paths."""

    def test_pseudo_fullscreen_enter_exit(self, browser, tmp_path):
        """Pseudo-fullscreen (no native API) can be entered and exited.

        The exit branch must check the internal `map.isFullscreen` flag,
        because `document.fullscreenElement` is always null when the native
        Fullscreen API is unavailable.
        """
        with use_page(_make_pseudo_page, browser, tmp_path) as (page, errors):
            page.wait_for_selector(
                ".foliplus-fullscreen-toggle", state="attached", timeout=10000
            )
            # Enter with a real input event (page.click generates one).
            page.click(".foliplus-fullscreen-toggle")
            page.wait_for_function(_js("FullscreenControl/read_pseudo_fullscreen_on"))
            # Zoom hidden.
            hidden = page.evaluate(_js("FullscreenControl/read_zoom_hidden"))
            assert hidden, "zoom not hidden in pseudo-fullscreen"

            # Exit. The toggle button is hidden while fullscreen, so click
            # via JS (Playwright's page.click would fail on the hidden element).
            page.evaluate(_js("FullscreenControl/click_toggle"))
            page.wait_for_function(_js("FullscreenControl/read_pseudo_fullscreen_off"))
            visible = page.evaluate(_js("FullscreenControl/read_zoom_visible"))
            assert visible, "zoom not restored after exiting pseudo-fullscreen"
            assert not errors, f"JS errors: {errors}"

    def test_pseudo_fullscreen_exits_with_escape(self, browser, tmp_path):
        """Esc ends a pseudo session even though is_self_hidden hides the toggle.

        Pseudo mode is not the native Fullscreen API, so the browser has no
        Esc exit of its own; with the default ``is_self_hidden=True`` the toggle is
        ``display: none`` and the keyboard would be the only exit a real user
        could reach. Without an Esc handler the session is a trap.
        """
        with use_page(_make_pseudo_page, browser, tmp_path) as (page, errors):
            page.wait_for_selector(
                ".foliplus-fullscreen-toggle", state="attached", timeout=10000
            )
            page.click(".foliplus-fullscreen-toggle")
            page.wait_for_function(_js("FullscreenControl/read_pseudo_fullscreen_on"))
            # is_self_hidden defaults to True: the toggle is hidden, so a real
            # user's only way out is the keyboard.
            assert page.evaluate(_js("FullscreenControl/read_zoom_hidden"))

            page.keyboard.press("Escape")

            page.wait_for_function(
                _js("FullscreenControl/read_pseudo_fullscreen_off"), timeout=3000
            )
            visible = page.evaluate(_js("FullscreenControl/read_zoom_visible"))
            assert visible, "zoom not restored after Esc exited pseudo-fullscreen"
            assert not errors, f"JS errors: {errors}"

    def test_pseudo_fullscreen_after_late_downgrade(self, browser, tmp_path):
        """Downgrading AFTER the bundle loads still routes to pseudo-fullscreen.

        `document.fullscreenEnabled` is document-level state that can flip at
        runtime (iframe policy, embedder restrictions). `isEnabled` must be
        re-read per call — a module-load-time snapshot would pin the native
        branch for every later toggle.

        This is deliberately distinct from `_make_pseudo_page`: that fixture
        defines the flag *before* the control script runs, so a snapshot read
        and a lazy read both see `false` and the test cannot tell them apart.
        Here the page loads with a fully working native API and the flag flips
        only after, so only the lazy implementation reaches the pseudo path.
        """
        with use_page(
            make_browser_page,
            browser,
            tmp_path,
            _native_html(),
            "fullscreen_late_downgrade",
        ) as (page, errors):
            page.wait_for_selector(
                ".foliplus-fullscreen-toggle", state="attached", timeout=10000
            )
            # Native API is intact at load time — this is the precondition
            # that makes a snapshot read take the native branch.
            assert (
                page.evaluate(_js("FullscreenControl/read_fullscreen_enabled")) is True
            )
            assert (
                page.evaluate(_js("FullscreenControl/read_exit_fullscreen_type"))
                == "function"
            )

            # Flip the flag only now, after every module has been evaluated.
            page.evaluate(_js("FullscreenControl/disable_fullscreen_enabled"))
            assert (
                page.evaluate(_js("FullscreenControl/read_fullscreen_enabled")) is False
            )

            page.click(".foliplus-fullscreen-toggle")
            page.wait_for_function(_js("FullscreenControl/read_pseudo_fullscreen_on"))
            # A snapshot read would have called requestFullscreen() instead —
            # no native fullscreen session, and the container carries the
            # pseudo class.
            assert (
                page.evaluate(_js("FullscreenControl/read_fullscreen_element")) is None
            )
            hidden = page.evaluate(_js("FullscreenControl/read_zoom_hidden"))
            assert hidden, "zoom not hidden after a late downgrade to pseudo mode"
            assert not errors, f"JS errors: {errors}"

    def test_native_reject_falls_back_to_pseudo(self, browser, tmp_path):
        """A rejected requestFullscreen falls back to pseudo-fullscreen.

        The native API is present but every request fails — the realistic
        shape of a browser policy denial. Reject must not dead-end on a
        hint: the container lands in pseudo mode so the click still
        maximizes the map, and the hint explains the fallback instead of
        announcing "Entered fullscreen" for a click that just failed.
        """
        with use_page(
            make_browser_page,
            browser,
            tmp_path,
            _native_html(locale="en"),
            "fullscreen_reject",
        ) as (page, errors):
            page.wait_for_selector(
                ".foliplus-fullscreen-toggle", state="attached", timeout=10000
            )
            # Policy denial: the API is available but the container refuses.
            page.evaluate(_js("FullscreenControl/simulate_request_fullscreen_reject"))
            page.click(".foliplus-fullscreen-toggle")
            page.wait_for_function(
                _js("FullscreenControl/read_hint_says_fallback"),
                timeout=5000,
            )

            # Pseudo mode engaged; no native fullscreen session exists.
            assert (
                page.evaluate(_js("FullscreenControl/read_fullscreen_element")) is None
            )
            assert page.evaluate(_js("FullscreenControl/read_pseudo_fullscreen_on"))
            # The pseudo UI applied (is_self_hidden hides the zoom buttons).
            hidden = page.evaluate(_js("FullscreenControl/read_zoom_hidden"))
            assert hidden, "zoom not hidden after the pseudo fallback"
            # And the user is told the truth instead of "entered fullscreen".
            hint = page.evaluate(_js("FullscreenControl/read_hint_text"))
            assert "maximized" in hint.lower(), f"unexpected reject hint: {hint!r}"
            assert not errors, f"JS errors: {errors}"


class TestFullscreenSurfaceScopeBrowser:
    """Browser-level proof that a real overlay lands on the active covering surface.

    The hint manager is the production overlay path: show_scoped_hint.js calls
    map.foliplus.hint.set(), and the probe reads the hint's parentElement and
    computed visibility after native/pseudo fullscreen and with two maps. No
    diagnostic sentinel and no implementation-class write enter the browser.
    """

    def test_native_fullscreen_hosts_the_production_hint(self, browser, tmp_path):
        with use_page(_make_page, browser, tmp_path) as (page, errors):
            page.wait_for_selector(
                ".foliplus-fullscreen-toggle", state="attached", timeout=10000
            )
            assert page.evaluate(_js("FullscreenControl/show_scoped_hint")) is True, (
                "production hint not shown"
            )
            page.wait_for_function(_js("FullscreenControl/wait_hint_visible"))
            before = page.evaluate(_js("FullscreenControl/read_scoped_hint"))
            assert before is not None and before["parentIsBody"] is True, (
                f"hint must start on body, got {before}"
            )
            _enter_fullscreen(page)
            page.wait_for_function(_js("FullscreenControl/wait_hint_visible"))
            after = page.evaluate(_js("FullscreenControl/read_scoped_hint"))
            assert after is not None and after["parentIsNative"] is True, (
                f"hint did not re-seat on the native surface: {after}"
            )
            assert after["visible"] is True, f"re-seated hint lost visibility: {after}"
            assert not errors, f"JS errors: {errors}"

    def test_pseudo_fullscreen_hosts_the_production_hint(self, browser, tmp_path):
        with use_page(_make_pseudo_page, browser, tmp_path) as (page, errors):
            page.wait_for_selector(
                ".foliplus-fullscreen-toggle", state="attached", timeout=10000
            )
            assert page.evaluate(_js("FullscreenControl/show_scoped_hint")) is True, (
                "production hint not shown"
            )
            page.click(".foliplus-fullscreen-toggle")
            page.wait_for_function(_js("FullscreenControl/read_pseudo_fullscreen_on"))
            page.wait_for_function(_js("FullscreenControl/wait_hint_visible"))
            after = page.evaluate(_js("FullscreenControl/read_scoped_hint"))
            assert after is not None and after["parentIsScope"] is True, (
                f"hint did not re-seat on the pseudo surface: {after}"
            )
            assert "leaflet-pseudo-fullscreen" in after["parentClass"], (
                f"hint host is not the pseudo map container: {after}"
            )
            assert after["visible"] is True, f"re-seated hint lost visibility: {after}"
            assert not errors, f"JS errors: {errors}"

    def test_scoped_hint_never_borrows_a_sibling_surface(self, browser, tmp_path):
        with use_page(_make_pseudo_page, browser, tmp_path) as (page, errors):
            page.wait_for_selector(
                ".foliplus-fullscreen-toggle", state="attached", timeout=10000
            )
            page.click(".foliplus-fullscreen-toggle")
            page.wait_for_function(_js("FullscreenControl/read_pseudo_fullscreen_on"))
            assert page.evaluate(_js("FullscreenControl/add_sibling_map")) is True, (
                "sibling map fixture not installed"
            )
            assert page.evaluate(_js("FullscreenControl/show_scoped_hint")) is True, (
                "production hint not shown"
            )
            page.wait_for_function(_js("FullscreenControl/wait_hint_visible"))
            state = page.evaluate(_js("FullscreenControl/read_scoped_hint"))
            assert state is not None and state["parentIsScope"] is True, (
                f"map A hint must stay in its own pseudo surface: {state}"
            )
            assert state["siblingHasHint"] is False, (
                f"map B borrowed map A's hint: {state}"
            )
            assert state["visible"] is True, f"scoped hint lost visibility: {state}"
            assert not errors, f"JS errors: {errors}"

    def test_visibility_assertion_is_not_vacuous(self, browser, tmp_path):
        """The computed-style predicate must also be able to report hidden."""
        with use_page(_make_pseudo_page, browser, tmp_path) as (page, errors):
            page.wait_for_selector(
                ".foliplus-fullscreen-toggle", state="attached", timeout=10000
            )
            assert page.evaluate(_js("FullscreenControl/show_scoped_hint")) is True
            page.wait_for_function(_js("FullscreenControl/wait_hint_visible"))
            assert (
                page.evaluate(_js("FullscreenControl/read_scoped_hint"))["visible"]
                is True
            )
            assert page.evaluate(_js("FullscreenControl/force_hint_hidden")) is True
            assert page.evaluate(_js("FullscreenControl/wait_hint_visible")) is False
            assert (
                page.evaluate(_js("FullscreenControl/read_scoped_hint"))["visible"]
                is False
            )
            assert not errors, f"JS errors: {errors}"
