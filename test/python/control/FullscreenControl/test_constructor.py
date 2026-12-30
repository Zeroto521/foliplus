"""Python-side property tests for foliplus.FullscreenControl."""

from __future__ import annotations

from foliplus import FullscreenControl


class TestFullscreenControlConstructor:
    """Python-side property tests."""

    def test_name(self):
        assert FullscreenControl()._name == "FullscreenControl"

    def test_default_position(self):
        assert FullscreenControl().position == "bottomright"

    def test_custom_position(self):
        assert FullscreenControl(position="topleft").position == "topleft"

    def test_default_is_self_hidden(self):
        assert FullscreenControl().is_self_hidden is True

    def test_custom_is_self_hidden(self):
        assert FullscreenControl(is_self_hidden=False).is_self_hidden is False

    def test_default_locale(self):
        assert FullscreenControl()._locale_code == ""

    def test_custom_locale(self):
        assert FullscreenControl(locale="zh")._locale_code == "zh"
