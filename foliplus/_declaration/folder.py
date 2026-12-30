"""Folder declarations: the per-layer folder name the panel groups on."""

from __future__ import annotations

import unicodedata

from .._whitespace import fold_shared_whitespace, trim_shared_whitespace
from .key import FOLDER_NAME_MAX, DeclarationKey
from .reader import make_rejector


def normalize_folder(
    raw: object,
    *,
    owner: str,
    subject: str | None = None,
    source: str | None = None,
) -> str | None:
    """Normalize one declared layer folder name.

    Returns the stripped name when the declaration is a non-empty string, else
    ``None``: "not declared" and "declared but invalid" are the same state
    downstream - the layer stays at the section root rather than disappearing
    into a folder the caller never saw validated.

    ``owner`` names the layer and ``subject`` the specific subject, so every
    message and de-duplication note is attributable. ``source`` is how the
    caller wrote it (the layer's ``foliplus['folder']``), so the warning
    points at the entry point they used. A non-string, blank or over-long
    value warns once and is ignored. This reader only reads, normalizes and
    caps the name; role
    matching, the stable caller-folder id and the folder registry live with
    the grouping work, not here.
    """
    if raw is None:
        return None

    reject = make_rejector(owner, subject, kind=DeclarationKey.FOLDER, source=source)

    if not isinstance(raw, str):
        message = f"as {type(raw).__name__}; expected a non-empty string"
        reject(message, message)
        return None
    name = trim_shared_whitespace(
        fold_shared_whitespace(unicodedata.normalize("NFC", raw))
    )
    if not name:
        message = "as an empty or whitespace-only string; expected a non-empty string"
        reject(message, message)
        return None
    # The cap is measured on the normalized name: the same strip/fold that
    # keeps a padded name from looking long is what the panel will show, so a
    # name the author intends is not rejected by whitespace they never see.
    if len(name) > FOLDER_NAME_MAX:
        message = f"at {len(name)} code points; expected at most {FOLDER_NAME_MAX}"
        reject(message, message)
        return None
    return name


# ── Marker chassis-color declaration ────────────────────────────────
