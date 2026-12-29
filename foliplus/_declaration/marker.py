"""Marker declarations: the chassis color and icon pixel size defaults."""

from __future__ import annotations

import numbers
from typing import Any

from .key import DeclarationKey
from .paint import _HEX_COLOR_RE, expand_hex, trim_declared_string
from .reader import make_rejector


def normalize_marker_color(
    raw: object,
    *,
    owner: str,
    subject: str | None = None,
    source: str | None = None,
) -> str | None:
    """Normalize one declared marker chassis preset name.

    Returns the stripped preset name, or the hex lowered to lowercase when the
    declaration is a CSS hex (#rgb / #rrggbb), else ``None``: "not declared"
    and "declared but invalid" are the same state downstream - the marker
    keeps its derived chassis color rather than painting a name the author
    never saw validated.

    The *shape* is gated here (a non-empty string in the preset vocabulary OR
    a CSS hex). Whether a preset name is one of the runtime's chassis presets
    is the JS reader's verdict: the preset vocabulary lives in
    markerColorPreset.ts, and duplicating the 19-name closed set here would be
    a second list to keep in step with the runtime's - the same split the enum
    filter uses (shape here, vocabulary at the consumer). An unknown preset
    name therefore survives this reader and is warned once by the JS panel,
    which owns the preset table. A CSS hex shape is recognized here and
    normalized exactly as the JS reader normalizes it (#rgb is expanded to
    #rrggbb and the value lowered), so the two channels carry the same
    string for one chassis color; a malformed hex is not a preset either
    and also survives this reader, so the JS panel warns once for it - the
    hex vocabulary is the JS reader's, not this module's.

    ``owner`` names the control and ``subject`` the specific subject (a layer
    name), so every message and de-duplication note is attributable.
    ``source`` is how the caller wrote it (the layer's
    ``foliplus['marker_color']``), so the warning points at the entry point
    they used. A non-string or blank value warns once and is ignored.
    """
    if raw is None:
        return None

    reject = make_rejector(
        owner, subject, kind=DeclarationKey.MARKER_COLOR, source=source
    )

    if not isinstance(raw, str):
        message = f"as {type(raw).__name__}; expected a non-empty string"
        reject(message, message)
        return None
    # The shared declared-string trim, not str.strip(): the preset/hex channel
    # must accept the same padded spelling the JS reader accepts (and vice
    # versa), and Python's host default disagrees with trim() on U+FEFF.
    name = trim_declared_string(raw)
    if not name:
        message = "as an empty or whitespace-only string; expected a non-empty string"
        reject(message, message)
        return None
    # A hex shape must be a valid CSS hex (3 or 6 digits); anything else is a
    # shape defect and warns at collection time (a malformed hex is not a
    # preset the JS reader owns).
    if _HEX_COLOR_RE.match(name):
        # Expand #rgb to #rrggbb through the shared paint primitive - the JS
        # reader paints the expanded form (normalizeHexColor), so the two
        # channels must agree on the string for one chassis color (single
        # source, not a second inline copy).
        return expand_hex(name)
    return name


# ── Marker icon pixel-size declaration ───────────────────────────────
def normalize_icon_size(
    raw: object,
    *,
    owner: str,
    subject: str | None = None,
    source: str | None = None,
) -> int | None:
    """Normalize one declared marker icon pixel size.

    Returns a positive int when the declaration is usable, else ``None``:
    "not declared" and "declared but invalid" are the same state downstream -
    the marker keeps its built-in pixel size rather than scaling to a value
    the author never saw validated.

    A whole-number pixel size is required: a marker icon scales as a box, so a
    fractional pixel is not meaningful, and a zero/negative size would hide
    the marker. ``numbers.Integral`` rather than ``int`` so a numpy/pandas
    scalar from a data-driven declaration is accepted like any other integer;
    ``bool`` is an ``int`` subclass but never a size, so it is rejected too.

    ``owner`` names the control and ``subject`` the specific subject (a layer
    name); ``source`` is how the caller wrote it. A non-integer, zero or
    negative value warns once and is ignored.
    """
    if raw is None:
        return None

    reject = make_rejector(owner, subject, kind=DeclarationKey.ICON_SIZE, source=source)

    if isinstance(raw, bool) or not isinstance(raw, numbers.Integral):
        message = f"as {type(raw).__name__}; expected a positive whole number of pixels"
        reject(message, message)
        return None
    size = int(raw)
    if size <= 0:
        message = f"as {size}; expected a positive whole number of pixels"
        reject(message, message)
        return None
    return size
