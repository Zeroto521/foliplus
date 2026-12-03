"""Shared pixel-sampling helpers for ExportControl marker export tests.

The pixel assertions below are deliberately kept in one module: they are the
single vocabulary for "what counts as a drawn marker" in the export, shared by
the opacity / default-icon / chassis-colour browser scenarios. A regression in
a sampling threshold must be fixed once here, not copied across tests.
"""

from __future__ import annotations

from conftest import _js


def install_hook_and_wait_marker(page, signature: str) -> None:
    """Capture the renderer canvas, then wait for the marker's colour signature.

    The collapsed-control wait only proves the export flow finished; the icon
    image loads asynchronously (renderRemaining awaits loadImage before
    drawImage), so a canvas-ready gate alone can fire on the background fill.
    Waiting on the observable signature removes that race.
    """
    page.evaluate(_js("ExportControl/install_canvas_hook"))
    page.wait_for_function(_js(signature), timeout=15000)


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
