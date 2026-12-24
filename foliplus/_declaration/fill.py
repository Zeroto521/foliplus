"""Fill declarations: the per-layer fill mode and its solid colour/opacity."""

from __future__ import annotations

from .key import (
    COLOR_KEY,
    FILL_EXTRA_KEYS,
    FILL_KEY,
    FILL_MODES,
    OPACITY_KEY,
    VALUE_KEYS,
)
from .paint import _declared_hex, _declared_opacity
from .reader import ModeShell, make_rejector, parse_mode_shell

#: The fill declaration's vocabulary. Only the words and the per-mode extras
#: differ from border's shell; the parse itself is shared (reader.py).
_FILL_SHELL = ModeShell(
    modes=FILL_MODES,
    value_keys=VALUE_KEYS,
    extra_keys=FILL_EXTRA_KEYS,
    missing_hint=(
        "without a mode, a field, a color or an opacity; expected "
        "{'mode': 'solid', 'color': ...} or {'field': ...}"
    ),
)


def normalize_fill(
    raw: object,
    *,
    owner: str,
    subject: str | None = None,
    source: str | None = None,
) -> dict[str, object] | None:
    """Normalise one declared fill into its single canonical shape.

    Two declaration shapes converge here (mirrored 1:1 by the JS
    parseFillDeclaration): a mode-shell mapping with a "mode" key and the flat
    fill-isomorphic value form with a "field" key (implicit value mode).
    "mode", when present, is authoritative. A declaration that names neither a
    mode, a field, a colour nor an opacity is dropped whole.

    The accepted modes are "solid" (one declared colour, or the author's base
    colour when none is given), "value" (classify by a field) and "original"
    (the author's own per-feature paint). "color" (a CSS hex) is the solid
    mode's colour and "opacity" (a number from 0 to 1, Leaflet's fillOpacity
    unit) rides every mode — the two sub-dimensions the panel's fill row can
    set, now expressible as a read-time default.

    Returns the normalised record ("mode" plus the declared sub-keys) when the
    declaration is usable, else None: "not declared" and "declared but
    invalid" are the same state downstream - the fill stays on its derived
    default rather than painting a face the author never saw validated.

    owner names the control and subject the specific subject (a layer name);
    source is how the caller wrote it. Python validates the STRUCTURAL shape
    only (mapping, mode/field presence, contradictions, known keys, the
    declared colour/opacity shape); the value-mode field TYPE validation lives
    in the JS reader, the same division border follows.
    """
    reject = make_rejector(owner, subject, kind=FILL_KEY, source=source)
    parsed = parse_mode_shell(raw, _FILL_SHELL, reject)
    if parsed is None:
        return None
    record, declared = parsed
    color = _declared_hex(declared.get(COLOR_KEY), reject)
    if color is not None:
        record[COLOR_KEY] = color
    opacity = _declared_opacity(declared.get(OPACITY_KEY), reject)
    if opacity is not None:
        record[OPACITY_KEY] = opacity
    return record


# ── Folder declaration ───────────────────────────────────────────────────
