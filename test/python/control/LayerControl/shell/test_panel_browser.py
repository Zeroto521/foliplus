"""Browser e2e for the LayerControl panel open intent across a real reload.

The panel's open/closed state is UI-local intent in the map-scoped
`control_state` record: a mount restores it once, a real transition writes it,
and a reload must show the stored state on the first frame (not flash collapsed
and settle later). The corner z-index of a restored panel is re-priced in a
microtask after mount, so it needs computed styles, not jsdom.

`TestPanelOpenRestore` reads the post-reload projection; `TestPanelOpenPersist`
drives the toggle and pins what the record keeps. Both share the rendered page
shape and the reload probes in `test/js/browser/LayerControl/panel_open_*.js`.
"""

from __future__ import annotations

import re

import folium
from conftest import _js, make_browser_page, use_page

from foliplus import LayerControl

from ..helper_browser import LayerControlBrowserBase

PANEL = ".foliplus-layer-ctrl"
TOGGLE = PANEL + " .foliplus-toggle-btn"
# The collapsed toggle expands; once expanded the shared header is the collapse
# affordance (the fold toggle button is CSS-hidden then).
HEADER = PANEL + " .foliplus-panel-header"
CONTROL_STATE_READY_JS = (
    "() => {"
    "  const c = window.__layerCtrl;"
    "  return !!c && !!c.mgr && !!c.mgr.controlState;"
    "}"
)

# Installed before the page's own scripts on every navigation (add_init_script),
# so a reload restarts both counters. It answers the two P2 questions a class
# assertion cannot: (1) did the mount write the record back (Storage.setItem
# count), and (2) was the restored state already on the FIRST VISIBLE frame —
# the first animation frame where the panel exists. The panel is not guaranteed
# to mount before the document's first frame (script order/hydration are not
# fixed), so the probe waits for it instead of recording "no panel" as a
# one-shot result; a mount after N frames is a legal path, and N is recorded so
# a test can prove that path was exercised. A panel that never appears leaves
# the record null after FIRST_FRAME_WAIT_MS (10 s): the wait is bounded.
FIRST_FRAME_WAIT_MS = 10000

MOUNT_PRELUDE = """
(() => {
  window.__controlStateWrites = [];
  window.__firstFrame = null;
  window.__framesBeforeMount = 0;
  const original = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    if (
      typeof key === "string" &&
      key.indexOf("foliplus_control_state_") === 0
    ) {
      window.__controlStateWrites.push(key);
    }
    return original.call(this, key, value);
  };
  const deadline = performance.now() + __WAIT_MS__;
  const record = () => {
    const panel = document.querySelector(".foliplus-layer-ctrl");
    if (panel) {
      window.__firstFrame = {
        open: panel.classList.contains("foliplus-is-expanded"),
        collapsed: panel.classList.contains("foliplus-is-collapsed"),
      };
      return;
    }
    window.__framesBeforeMount += 1;
    if (performance.now() < deadline) requestAnimationFrame(record);
  };
  requestAnimationFrame(record);
})();
""".replace("__WAIT_MS__", str(FIRST_FRAME_WAIT_MS))

# A mount that lands after the document's early frames is legal (script order and
# hydration are not fixed); the probe must wait for the panel instead of
# recording "no panel" as the first frame. The delay below reproduces that path:
# it holds the panel out of the DOM for several frames so the mount is provably
# later than the first animation frame.
DELAY_PANEL_MOUNT_JS = """
(() => {
  const appendChild = Node.prototype.appendChild;
  Node.prototype.appendChild = function (node) {
    if (
      node instanceof Element &&
      node.classList.contains("foliplus-layer-ctrl")
    ) {
      const parent = this;
      setTimeout(() => appendChild.call(parent, node), 200);
      return node;
    }
    return appendChild.call(this, node);
  };
})();
"""
DELAY_MOUNT_PRELUDE = MOUNT_PRELUDE + DELAY_PANEL_MOUNT_JS

# Long enough for the control_state debounce (SAVE_DEBOUNCE_MS = 100) to fire:
# a mount that notified its hooks would land a write inside this window.
DEBOUNCE_SETTLE_MS = 300


def _state(page):
    """Flushed control_state record for the map, or None before the control."""
    return page.evaluate(_js("LayerControl/panel_open_persist"))


class LayerControlPanelOpenBase(LayerControlBrowserBase):
    """Page assembly + reload helpers shared by both panel-open scenarios."""

    @staticmethod
    def _make_page(browser, tmp_path, slug="panel_open", prelude=MOUNT_PRELUDE):
        """LayerControl page with the mount-write/first-frame prelude installed."""
        m = folium.Map(location=[26.08, 119.30], zoom_start=12)
        LayerControl().add_to(m)
        html = m.get_root().render()
        html, n = re.subn(
            r"(new LayerControl\(\{ position: CONFIG\.position \}\)\.addTo\(map\);)",
            r"window.__layerCtrl = \1",
            html,
            count=1,
        )
        assert n == 1, "LayerControl instantiation not found in rendered HTML"
        page, errors = make_browser_page(browser, tmp_path, html, slug, prelude=prelude)
        page.wait_for_selector(PANEL, state="attached", timeout=15000)
        return page, errors

    @staticmethod
    def _open_page(browser, tmp_path, slug):
        page, errors = LayerControlPanelOpenBase._make_page(
            browser, tmp_path, slug=slug
        )
        page.wait_for_function(CONTROL_STATE_READY_JS, timeout=15000)
        return page, errors

    @staticmethod
    def _open_page_delayed(browser, tmp_path, slug):
        page, errors = LayerControlPanelOpenBase._make_page(
            browser, tmp_path, slug=slug, prelude=DELAY_MOUNT_PRELUDE
        )
        page.wait_for_function(CONTROL_STATE_READY_JS, timeout=15000)
        return page, errors

    @staticmethod
    def _reload(page):
        """Reload and wait for the control again, then read the first frame."""
        page.reload(wait_until="load")
        page.wait_for_selector(PANEL, state="attached", timeout=15000)
        page.wait_for_function(CONTROL_STATE_READY_JS, timeout=15000)
        return page.evaluate(_js("LayerControl/panel_open_restore"))

    @staticmethod
    def _first_frame(page):
        """Wait for the prelude's first-frame record, then return it."""
        for _ in range(100):
            first = page.evaluate(_js("LayerControl/panel_open_restore"))["firstFrame"]
            if first is not None:
                return first
            page.wait_for_timeout(50)
        return None

    @staticmethod
    def _stored(page):
        record = _state(page)
        assert record is not None, "control_state is not exposed on __layerCtrl"
        assert "error" not in record, record["error"]
        return record


class TestPanelOpenRestore(LayerControlPanelOpenBase):
    """A stored open intent is the first-frame state after a real reload."""

    def test_restored_expanded_survives_reload(self, browser, tmp_path):
        with use_page(self._open_page, browser, tmp_path, "panel_open") as (
            page,
            errors,
        ):
            page.click(TOGGLE)
            assert self._stored(page)["panelOpen"] is True, (
                "toggle did not persist the open intent"
            )

            restore = self._reload(page)
            assert restore is not None, "restore probe could not run"
            assert "error" not in restore, restore["error"]
            assert restore["open"] is True, (
                f"RELOAD BUG: stored open intent not restored ({restore})"
            )
            assert restore["collapsed"] is False, (
                "restored panel still carries the collapsed class"
            )
            # First animation frame, recorded by the prelude: a restore that ran
            # after paint would flash the collapsed frame first.
            first = self._first_frame(page)
            assert first is not None, "prelude recorded no first frame"
            assert first["open"] is True, f"first frame flashed collapsed: {first}"
            assert first["collapsed"] is False, (
                f"first frame carries the collapsed class: {first}"
            )
            # The corner re-price runs in a microtask after mount; a restored
            # panel must stack in the control band on the first readable frame.
            # Read the token so the expected offsets stay single-sourced.
            base = page.evaluate(
                "() => parseInt("
                "getComputedStyle(document.documentElement)"
                ".getPropertyValue('--foliplus-z-index-floating'), 10) || 9990"
            )
            assert restore["cornerZ"] == str(base + 9), (
                "restored corner z not re-priced: {} (expected {})".format(
                    restore["cornerZ"], base + 9
                )
            )
            assert restore["barZ"] == str(base + 1), (
                "restored bar z not re-priced: {} (expected {})".format(
                    restore["barZ"], base + 1
                )
            )
            assert not errors, f"JS errors: {errors}"

    def test_late_mount_still_records_first_visible_frame(self, browser, tmp_path):
        """A mount after the document's early frames is legal, not a probe gap.

        The panel is held out of the DOM for ~200 ms, so the mount is provably
        later than the first animation frame. The first *visible* frame must
        still carry the restored expanded state (no collapsed flash), and the
        probe must say how many frames it waited — a silent early return would
        hide a regression in the wait.
        """
        with use_page(
            self._open_page_delayed, browser, tmp_path, "panel_open_late"
        ) as (page, errors):
            page.click(TOGGLE)
            assert self._stored(page)["panelOpen"] is True, (
                "toggle did not persist the open intent"
            )

            restore = self._reload(page)
            assert restore is not None, "restore probe could not run"
            assert restore["open"] is True, (
                f"RELOAD BUG: stored open intent not restored ({restore})"
            )
            assert restore["collapsed"] is False
            first = self._first_frame(page)
            assert first is not None, (
                "prelude recorded no first frame after a delayed mount"
            )
            assert first["open"] is True, f"first frame flashed collapsed: {first}"
            assert first["collapsed"] is False, (
                f"first frame carries the collapsed class: {first}"
            )
            frames = restore["framesBeforeMount"]
            assert frames is not None and frames > 0, (
                f"mount was not delayed past the first frame: {frames}"
            )
            assert not errors, f"JS errors: {errors}"

    def test_restored_state_is_not_rewritten_on_mount(self, browser, tmp_path):
        with use_page(self._open_page, browser, tmp_path, "panel_open_keep") as (
            page,
            errors,
        ):
            page.click(TOGGLE)
            before = self._stored(page)
            assert before["panelOpen"] is True

            self._reload(page)
            # Read the write counter BEFORE the persist probe: the probe's
            # flushAll is itself a write. A mount that notified its hooks
            # schedules one inside the debounce window.
            page.wait_for_timeout(DEBOUNCE_SETTLE_MS)
            later = page.evaluate(_js("LayerControl/panel_open_restore"))
            writes = later["mountWrites"]
            assert writes == [], f"mount rewrote the restored intent: {writes}"

            after = self._stored(page)
            assert after["panelOpen"] is True, (
                f"mount rewrote a restored intent: {after}"
            )
            assert after["version"] == 2, (
                f"control_state record version drifted: {after}"
            )
            assert after["key"] == before["key"], (
                "reload changed the map-scoped record: {} -> {}".format(
                    before["key"], after["key"]
                )
            )
            assert not errors, f"JS errors: {errors}"


class TestPanelOpenPersist(LayerControlPanelOpenBase):
    """Every real toggle transition persists, and a reload reads it back."""

    def test_collapse_persists_and_restores(self, browser, tmp_path):
        with use_page(self._open_page, browser, tmp_path, "panel_open_collapse") as (
            page,
            errors,
        ):
            page.click(TOGGLE)
            assert self._stored(page)["panelOpen"] is True

            page.click(HEADER)
            collapsed = self._stored(page)
            assert collapsed["panelOpen"] is False, (
                f"collapse did not persist: {collapsed}"
            )

            restore = self._reload(page)
            assert "error" not in restore, restore["error"]
            assert restore["open"] is False, (
                f"RELOAD BUG: stored closed intent not restored ({restore})"
            )
            assert restore["collapsed"] is True
            assert not errors, f"JS errors: {errors}"

    def test_toggle_writes_once_per_transition(self, browser, tmp_path):
        with use_page(self._open_page, browser, tmp_path, "panel_open_toggle") as (
            page,
            errors,
        ):
            # expand -> collapse -> expand: the record keeps the final intent
            # (transition-only writes, no per-click write amplification).
            page.click(TOGGLE)
            page.click(HEADER)
            page.click(TOGGLE)

            record = self._stored(page)
            assert record["panelOpen"] is True, f"final open intent lost: {record}"
            assert len(record["keys"]) == 1, (
                "expected one map-scoped control_state record: {}".format(
                    record["keys"]
                )
            )
            assert not errors, f"JS errors: {errors}"
