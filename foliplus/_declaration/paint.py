"""Paint declarations: the color/weight/opacity readers behind border and fill."""

from __future__ import annotations

import math
import numbers
import re
from collections.abc import Callable
from typing import Any, Literal

from .._whitespace import trim_shared_whitespace
from .key import (
    BORDER_EXTRA_KEYS,
    BORDER_KEY,
    BORDER_MODES,
    COLOR_KEY,
    VALUE_KEYS,
    WEIGHT_KEY,
)
from .reader import ModeShell, make_rejector, parse_mode_shell

#: The CSS hex shapes a declared marker chassis color may take (#rgb or
#: #rrggbb). The shape is validated here so a malformed hex warns at
#: collection time; the value is normalized here too (see
#: normalize_marker_color) so both channels carry the same string.
#: KEEP IN STEP with isHexColor / normalizeHexColor in
#: foliplus/js/platform/color.ts - this regex is a hand-copied twin of
#: the JS one (pinned by the test/js/guard/twin-literal-sync.test.ts
#: hex-shape subject); if one side widens the shape the other must widen
#: too or a hex one side paints the other rejects.
_HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$")

#: The border declaration's vocabulary. Only the words and the per-mode extras
#: differ from fill's shell; the parse itself is shared (reader.py).
_BORDER_SHELL = ModeShell(
    modes=BORDER_MODES,
    value_keys=VALUE_KEYS,
    extra_keys=BORDER_EXTRA_KEYS,
    missing_hint=(
        "without a mode or a field; expected {'mode': 'follow_fill'}, "
        "{'field': ...} or {'color': ...}"
    ),
)


def expand_hex(value: str) -> str:
    """Expand a CSS hex to 6-digit lowercase (#rgb -> #rrggbb).

    Mirrors normalizeHexColor in foliplus/js/platform/color.ts: both stacks
    must carry one spelling for one declared color, or one side's value would
    miss the other side's comparison. One implementation, shared by the
    fill/border color reader and the marker chassis color (not two inline
    copies that can drift).
    """
    if len(value) == 4:  # "#rgb"
        r, g, b = value[1], value[2], value[3]
        return f"#{r}{r}{g}{g}{b}{b}".lower()
    return value.lower()


def trim_declared_string(value: str) -> str:
    """Trim a declared string value of the shared whitespace set.

    The ONE trim implementation every declared-string reader in this package
    uses. A reader must never reach for str.strip(): the host default disagrees
    with JavaScript's trim() and an explicit union set
    (foliplus/_whitespace.py) is the only way both stacks accept the same
    spellings.
    """
    return trim_shared_whitespace(value)


def _declared_hex(
    raw: object,
    reject: Callable[[str], None],
) -> str | None:
    """Normalize one declared color, or reject it and return None.

    The shape (#rgb / #rrggbb) is the same hand-copied twin of the JS
    isHexColor the marker chassis color uses; the value is expanded and
    lowered exactly as the JS reader does, so both channels carry one spelling
    for one declared color. reject owns the wording and the warn-once.

    The caller may pass a padded spelling: the trim here is the shared
    declared-string trim, never a host strip(), so the color path has exactly
    one trim implementation.
    """
    if raw is None:
        return None
    if not isinstance(raw, str):
        reject(f"with a color {raw!r}; expected a CSS hex (#rgb or #rrggbb)")
        return None
    color = trim_declared_string(raw)
    if not _HEX_COLOR_RE.match(color):
        reject(f"with a color {raw!r}; expected a CSS hex (#rgb or #rrggbb)")
        return None
    return expand_hex(color)


def _declared_weight(
    raw: object,
    reject: Callable[[str], None],
) -> int | float | None:
    """Normalize one declared border weight, or reject it and return None.

    A stroke width is a positive number of pixels; a zero/negative/non-finite
    value would hide or corrupt the stroke, and a bool is an int subclass that
    is never a weight. An integral value is narrowed to int so the emitted
    record stays JSON-serialisable in its natural spelling.
    """
    if raw is None:
        return None
    if isinstance(raw, bool) or not isinstance(raw, numbers.Real):
        reject(f"with a weight {raw!r}; expected a positive number")
        return None
    weight = float(raw)
    if not math.isfinite(weight) or weight <= 0:
        reject(f"with a weight {raw!r}; expected a positive number")
        return None
    return int(weight) if weight.is_integer() else weight


def _declared_opacity(
    raw: object,
    reject: Callable[[str], None],
) -> float | None:
    """Normalize one declared fill opacity, or reject it and return None.

    The unit is Leaflet's fillOpacity (0 = transparent, 1 = opaque), the same
    0-1 unit the panel stores; a bool and a non-finite/out-of-range value are
    rejected so the runtime never paints an unvalidated opacity.
    """
    if raw is None:
        return None
    if isinstance(raw, bool) or not isinstance(raw, numbers.Real):
        reject(f"with an opacity {raw!r}; expected a number from 0 to 1")
        return None
    opacity = float(raw)
    if not math.isfinite(opacity) or not 0 <= opacity <= 1:
        reject(f"with an opacity {raw!r}; expected a number from 0 to 1")
        return None
    return opacity


# ── Border declaration ────────────────────────────────────────────────
def normalize_border(
    raw: object,
    *,
    owner: str,
    subject: str | None = None,
    source: str | None = None,
) -> dict[str, object] | None:
    """Normalize one declared border into its single canonical shape.

    Two declaration shapes converge here (the lead's single-rule-table ruling,
    mirrored 1:1 by the JS parseBorder): a mode-shell mapping with a "mode" key
    and the flat fill-isomorphic form with a "field" key (implicit value mode).
    "mode", when present, is authoritative: a mode plus a contradictory key is
    invalid. A declaration that names neither a mode, a field, a color nor a
    weight is dropped whole.

    The accepted modes are "follow_fill" (the border follows the fill's paint),
    "value" (classify by a field), "solid" (one declared color) and
    "original" (the author's own stroke). "color" (a CSS hex) is the solid
    mode's color and "weight" (a positive pixel number) rides every mode —
    the two sub-dimensions the panel's border row can set, now expressible as a
    read-time default.

    Returns the normalized record ("mode" plus the declared sub-keys) when the
    declaration is usable, else None: "not declared" and "declared but
    invalid" are the same state downstream - the border stays on its derived
    default (original/solid) rather than painting a mode the author never saw
    validated.

    owner names the control and subject the specific subject (a layer name),
    so every message and de-duplication note is attributable. source is how the
    caller wrote it (the layer's foliplus['border']), so the warning points at
    the entry point they used.

    Python validates the STRUCTURAL shape only (mapping, mode/field presence,
    contradictions, known keys, the declared color/weight shape) — the field
    TYPE validation lives in the JS reader, the same division the fill
    declaration follows (Python gates the fill mapping shape, JS validates
    fill's fields), so Python can never be stricter or looser than JS on what
    an author may write.
    """
    reject = make_rejector(owner, subject, kind=BORDER_KEY, source=source)
    parsed = parse_mode_shell(raw, _BORDER_SHELL, reject)
    if parsed is None:
        return None
    record, declared = parsed
    color = _declared_hex(declared.get(COLOR_KEY), reject)
    if color is not None:
        record[COLOR_KEY] = color
    weight = _declared_weight(declared.get(WEIGHT_KEY), reject)
    if weight is not None:
        record[WEIGHT_KEY] = weight
    return record


# ── Fill declaration ──────────────────────────────────────────────────
