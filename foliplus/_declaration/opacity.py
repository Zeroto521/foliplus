"""Opacity declarations: the per-layer opacity and the icon/marker color alpha.

Two families live here, both read by the JS panel as read-time defaults (Reset
return points), never as draw overrides:

* ``opacity`` - the whole-layer opacity (0-1, Leaflet opacity unit). A scalar
  declaration: ``foliplus={"opacity": 0.6}`` names the value the panel opacity
  slider starts at and Reset returns to. folium ``opacity=`` kwarg remains the
  author DRAW value and is read first; this declaration is the panel
  read-time default, so the two channels never fight (a layer that sets both
  draws the folium value but shows the declared one in the panel).
* ``icon.color_opacity`` / ``marker.color_opacity`` - the marker glyph / chassis
  alpha (0-100 integer percent, the panel unit). The one author spelling is
  ``color_opacity`` (snake, what the live Python object carries); the wire form
  the JS panel reader reads is VERSION-DEPENDENT (folium 0.16+ camelizes it to
  ``colorOpacity``, 0.15.x keeps it snake), so the JS reader accepts both and
  Python accepts the single snake form. The canonical record key is the snake
  form. These ride the ``icon`` / ``marker`` face declarations, the same in-face
  shape #1307 fill/border use: a face declaration carries the sub-dimensions one
  paint face can set.

Python validates the STRUCTURAL shape only (scalar vs face declaration, the
declared number's range); the JS reader owns the semantic vocabulary (a preset
name, a hex) - the same split fill and border follow.
"""

from __future__ import annotations

import math
import numbers

from .key import DeclarationKey, FaceKey
from .reader import make_rejector


def normalize_opacity(
    raw: object,
    *,
    owner: str,
    subject: str | None = None,
    source: str | None = None,
) -> float | None:
    """Normalize one declared whole-layer opacity (0-1).

    Returns the float when the declaration is usable, else ``None``: "not
    declared" and "declared but invalid" are the same state downstream - the
    panel keeps its derived default rather than showing a value the author never
    saw validated.

    The unit is Leaflet opacity (0 = transparent, 1 = opaque), the same 0-1
    unit the panel stores and the slider drives. A bool and a
    non-finite/out-of-range value are rejected so the runtime never shows an
    unvalidated default.

    ``owner`` names the control and ``subject`` the specific subject (a layer
    name); ``source`` is how the caller wrote it, so the warning points at the
    entry point they used.
    """
    if raw is None:
        return None

    reject = make_rejector(owner, subject, kind=DeclarationKey.OPACITY, source=source)

    if isinstance(raw, bool) or not isinstance(raw, numbers.Real):
        message = f"as {type(raw).__name__}; expected a number from 0 to 1"
        reject(message, message)
        return None
    opacity = float(raw)
    if not math.isfinite(opacity) or not 0 <= opacity <= 1:
        message = f"as {opacity}; expected a number from 0 to 1"
        reject(message, message)
        return None
    return opacity


def normalize_color_opacity(
    raw: object,
    *,
    owner: str,
    subject: str | None = None,
    source: str | None = None,
) -> int | None:
    """Normalize one declared icon/marker color alpha (0-100 integer percent).

    Returns the int when the declaration is usable, else ``None``: "not
    declared" and "declared but invalid" are the same state downstream - the
    marker keeps its derived alpha rather than painting one the author never saw
    validated.

    The unit is the panel percent (0 = transparent, 100 = opaque), a
    whole-number integer because the alpha rides an inline color/span opacity
    and a fractional percent cannot be displayed back by the number field.
    ``numbers.Integral`` rather than ``int`` so a numpy/pandas scalar is
    accepted; ``bool`` is an ``int`` subclass but never an alpha.

    ``owner`` names the control and ``subject`` the specific subject (a layer
    name); ``source`` is how the caller wrote it.
    """
    if raw is None:
        return None

    reject = make_rejector(
        owner,
        subject,
        kind=FaceKey.COLOR_OPACITY,
        source=source,
        default_key=DeclarationKey.ICON,
    )

    # An integer-valued real is accepted: 40.0 and 40 are the same number to
    # JSON and to the JS reader (Number.isInteger(40.0) is true), so rejecting
    # the float spelling on Python alone would make a declaration work in the
    # panel and fail collection. A non-integral float or a bool is still no alpha.
    if isinstance(raw, bool) or not isinstance(raw, numbers.Real):
        message = f"as {type(raw).__name__}; expected a whole number from 0 to 100"
        reject(message, message)
        return None
    value = float(raw)
    if not math.isfinite(value) or not value.is_integer():
        message = f"as {raw!r}; expected a whole number from 0 to 100"
        reject(message, message)
        return None
    opacity = int(value)
    if not 0 <= opacity <= 100:
        message = f"as {opacity}; expected a whole number from 0 to 100"
        reject(message, message)
        return None
    return opacity
