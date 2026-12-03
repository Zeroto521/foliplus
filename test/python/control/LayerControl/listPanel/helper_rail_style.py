"""Shared rail snapshot readers for LayerControl listPanel browser tests."""

from __future__ import annotations

from conftest import _js


def read_rail(page, selector):
    """Settled data-foliplus-rail state of one row."""
    page.wait_for_timeout(350)
    return page.evaluate(_js("LayerControl/read_rail_state"), [selector])


def read_rail_hover(page, selector):
    """Rail state under the current pointer hover, without extra settling."""
    return page.evaluate(_js("LayerControl/read_rail_hover"), [selector])


def read_matrix(page, selector):
    """Settled computed-style matrix of one row."""
    page.wait_for_timeout(350)
    return page.evaluate(_js("LayerControl/matrix_rail_paint"), [selector])


def assert_hidden_rail(row, hidden_by: str) -> None:
    """A row suppressed by a folded ancestor reports one consistent state."""
    assert row["attrs"]["interaction"] == "hidden", row
    assert row["attrs"]["fold"] == "hidden", row
    assert row["attrs"]["hiddenBy"] == hidden_by, row
    assert row["styles"]["display"] == "none", row
