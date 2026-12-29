"""Fill declarations: the per-layer fill mode and its solid color/opacity."""

from __future__ import annotations

from .key import (
    FILL_EXTRA_KEYS,
    FILL_MODES,
    VALUE_KEYS,
    DeclarationKey,
    ShellKey,
)
from .opacity import normalize_opacity
from .paint import _declared_hex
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
    """Normalize one declared fill into its single canonical shape.

    Two declaration shapes converge here (mirrored 1:1 by the JS
    parseFillDeclaration): a mode-shell mapping with a "mode" key and the flat
    fill-isomorphic value form with a "field" key (implicit value mode).
    "mode", when present, is authoritative. A declaration that names neither a
    mode, a field, a color nor an opacity is dropped whole.

    The accepted modes are "solid" (one declared color, or the author's base
    color when none is given), "value" (classify by a field) and "original"
    (the author's own per-feature paint). "color" (a CSS hex) is the solid
    mode's color and "opacity" (a number from 0 to 1, Leaflet's fillOpacity
    unit) rides every mode — the two sub-dimensions the panel's fill row can
    set, now expressible as a read-time default.

    Returns the normalized record ("mode" plus the declared sub-keys) when the
    declaration is usable, else None: "not declared" and "declared but
    invalid" are the same state downstream - the fill stays on its derived
    default rather than painting a face the author never saw validated.

    owner names the control and subject the specific subject (a layer name);
    source is how the caller wrote it. Python validates the STRUCTURAL shape
    only (mapping, mode/field presence, contradictions, known keys, the
    declared color/opacity shape); the value-mode field TYPE validation lives
    in the JS reader, the same division border follows.
    """
    # One spelling for the fill entry point, used both for the shell defects
    # and to point the opacity sub-key at the key the author actually wrote.
    fill_source = source or f"foliplus[{DeclarationKey.FILL.value!r}]"
    reject = make_rejector(owner, subject, kind=DeclarationKey.FILL, source=fill_source)
    parsed = parse_mode_shell(raw, _FILL_SHELL, reject)
    if parsed is None:
        return None
    record, declared = parsed
    color = _declared_hex(declared.get(ShellKey.COLOR), reject)
    if color is not None:
        record[ShellKey.COLOR] = color
    # The 0-1 opacity rule lives in one place: the reader the whole-layer
    # `foliplus={"opacity": ...}` declaration uses, so fill cannot drift onto a
    # second 0-1 rule with different wording for the same defect.
    opacity = normalize_opacity(
        declared.get(DeclarationKey.OPACITY),
        owner=owner,
        subject=subject,
        source=f"{fill_source}['opacity']",
    )
    if opacity is not None:
        record[DeclarationKey.OPACITY] = opacity
    return record


# ── Folder declaration ───────────────────────────────────────────────────
