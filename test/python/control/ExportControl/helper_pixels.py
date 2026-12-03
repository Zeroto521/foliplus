"""Shared pixel-sampling helpers for ExportControl marker export tests.

The pixel assertions below are deliberately kept in one module: they are the
single vocabulary for "what counts as a drawn marker" in the export, shared by
the opacity / default-icon / chassis-colour browser scenarios. A regression in
a sampling threshold must be fixed once here, not copied across tests.
"""

from __future__ import annotations

from conftest import _js


def assert_red_marker(result: dict, result_label: str = "marker") -> None:
    """A red data-URI marker was drawn: non-background and red-dominant."""
    assert result["found"] is True, result
    assert result["nonBg"] > 0, f"Marker pixels missing from export: {result}"
    assert result["markerPixels"] > 0, (
        f"Red marker icon {result_label} pixels missing from export: {result}"
    )


def assert_window_dominant(window: dict, label: str, ratio_floor: float) -> None:
    """A sampled window has pixels and is colour-dominant above the floor."""
    assert window["total"] > 0, f"{label} window has no pixels in export: {window}"
    assert window["hit"] > 0, f"{label} colour pixels missing from export: {window}"
    ratio = window["hit"] / window["total"]
    assert ratio >= ratio_floor, (
        f"{label} window not colour-dominant (ratio {ratio:.3f}): {window}"
    )
