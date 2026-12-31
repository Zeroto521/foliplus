# foliplus/control/LayerControl/_folder — the central folder-defaults declaration.
#
# The author passes folders={"overlay": [{"name": ..., "is_folded": ...}], "base": [...]}
# to LayerControl. This module is the single place that normalizes that payload
# into the CONF contract the JS side reads: author-default folded state per
# folder, keyed by role. One module, one vocabulary — the JS reader
# (control/LayerControl) mirrors the shape, and the key computation below is
# kept in step with JS normalizeFolderName so the two cannot drift about which
# declarations are "the same folder".
#
# Membership is NOT declared here. A layer joins a folder through its own
# foliplus={"folder": ...} declaration (foliplus/_declaration/folder.py); this
# payload only carries folder metadata — display name and default folded state
# — so a name may be declared with no members yet (it then has no row to apply
# to and the declaration warns once), and a folder layers claim may be absent
# from it (it then starts expanded).
from __future__ import annotations

import unicodedata
from collections.abc import Mapping

from foliplus._declaration import normalize_folder, reject_section, warn_foliplus
from foliplus._declaration.key import ConfKey
from foliplus._whitespace import fold_shared_whitespace, trim_shared_whitespace

from ._role import LayerRole

#: The entry keys v1 understands. Anything else rejects the whole entry (warn
#: once) — a future key is its own card, never silently dropped.
FOLDER_DEFAULT_KEYS = (ConfKey.NAME, ConfKey.IS_FOLDED)


#: The folder-default identity key. Mirrors the JS reader's normalizeFolderName
#: (foliplus/js/core/layer/model/folderName.ts): NFC → whitespace fold → trim →
#: lowercase. Python emits the *display* name (first-seen, trimmed) while JS
#: keys on the folded form, so the two must agree on what counts as the same
#: folder. Whitespace is the shared host union (foliplus/_whitespace.py), not
#: either host's `\s`, so a BOM or a C0/C1 separator cannot split one folder
#: across the two stacks. `.lower()` (not `.casefold()`) to match JS
#: `toLowerCase()` — the JS reader deliberately avoids full case folding, and a
#: mismatch here would split "Straße"/"STRASSE" between the two sides.
def _folder_key(name: str) -> str:
    normalized = unicodedata.normalize("NFC", name)
    return trim_shared_whitespace(fold_shared_whitespace(normalized)).lower()


def normalize_folder_defaults(
    raw: object,
    *,
    owner: str = "LayerControl",
    source: str = "folders",
) -> dict[str, list[dict[str, object]]] | None:
    """Normalize the central folder-defaults config.

    Returns ``{"overlay": [...], "base": [...]}`` (both keys always present)
    when *raw* is a usable mapping — possibly with empty lists after per-entry
    rejection. Returns ``None`` when *raw* is ``None`` or not a mapping at all:
    "not declared" and "declared but unusable" are the same state downstream,
    every folder stays on its built-in default (expanded) rather than folding
    on a payload the author never saw validated.

    v1 understands one entry shape: ``{"name": <str>, "is_folded": <bool>}`` with
    only ``name`` required. An unknown key rejects the whole entry (warn once).
    An unknown section warns once and is ignored (only the two role sections
    are read); a non-mapping *raw*, a non-string/blank/over-long name, or a
    non-bool ``is_folded`` all warn once and are ignored per-item; a non-bool
    ``is_folded`` is treated as expanded (``False``). Same-name (NFC → ws fold →
    trim → lower) declarations merge within a section: the display name keeps
    the first spelling seen, ``is_folded`` is last-wins.
    """
    if raw is None:
        return None

    def reject(section: str, reason: str) -> None:
        reject_section(owner, source, section, reason, vocab="folders")

    if not isinstance(raw, Mapping):
        reject("-", f"as {type(raw).__name__}; expected a mapping of sections")
        return None

    # The same unknown-section check the roles normalizer does: only the two
    # role sections are read, and a section nobody declares is a typo the
    # author would otherwise never hear about. Warn once per unknown section,
    # then keep reading the two real ones.
    unknown = sorted((key for key in raw if key not in LayerRole), key=repr)
    for section in unknown:
        reject(section, "unknown section; expected only overlay and base")

    out: dict[str, list[dict[str, object]]] = {}
    for section in LayerRole:
        entries = raw.get(section)
        if entries is None:
            out[section] = []
            continue
        if not isinstance(entries, (list, tuple)) or isinstance(entries, (str, bytes)):
            reject(section, f"as {type(entries).__name__}; expected a list")
            out[section] = []
            continue
        merged: dict[str, dict[str, object]] = {}
        for index, item in enumerate(entries):
            if not isinstance(item, Mapping):
                reject(
                    section,
                    f"entry {index} as {type(item).__name__}; expected a mapping",
                )
                continue
            extra = sorted(
                (key for key in item if key not in FOLDER_DEFAULT_KEYS),
                key=repr,
            )
            if extra:
                reject(
                    section,
                    f"entry {index} with unknown key(s) {extra}; "
                    "expected only name and is_folded",
                )
                continue
            name = normalize_folder(
                item.get(ConfKey.NAME),
                owner=owner,
                subject=f"folders[{section}][{index}]",
                source=source,
            )
            if name is None:
                # normalize_folder already warned (non-string/blank/over-long).
                continue
            raw_folded = item.get(ConfKey.IS_FOLDED, False)
            if isinstance(raw_folded, bool):
                folded = raw_folded
            else:
                reject(
                    section,
                    f"entry {index} with is_folded={raw_folded!r}; "
                    "expected a bool (treated as expanded)",
                )
                folded = False
            key = _folder_key(name)
            if key in merged:
                # Same-name merge: first display name wins, is_folded is last-wins.
                merged[key][ConfKey.IS_FOLDED] = folded
            else:
                merged[key] = {ConfKey.NAME: name, ConfKey.IS_FOLDED: folded}
        out[section] = list(merged.values())
    return out


def warn_unclaimed_folders(
    folders: dict[str, list[dict[str, object]]] | None,
    claimed: set[tuple[str, str]],
    *,
    owner: str = "LayerControl",
    source: str = "folders",
) -> None:
    """Warn once per centrally declared folder no layer claims.

    A ``folders=[...]`` entry whose name no layer declares via
    ``foliplus={"folder": ...}`` never appears on the panel, so its author
    ``is_folded`` default points at a key that does not exist - the default fold
    fails silently. Report the miss once (the same name/role pair is
    deduplicated through :func:`warn_foliplus`) so a typo is attributable;
    never raise, and leave the declaration in the payload so the panel keeps
    showing the (empty) folder row rather than dropping the author's intent.

    Args:
        folders: The normalized central declaration, or ``None`` when not
            declared (nothing to check).
        claimed: The ``(role, folder_key)`` pairs the collected layers
            actually declare, keyed the same way :func:`_folder_key` keys the
            central names, so the comparison cannot drift about what counts
            as "the same folder".
        owner: The control name for the warning note.
        source: How the caller wrote the declaration (the ``folders=`` kwarg).
    """
    if not folders:
        return
    for section, entries in folders.items():
        for entry in entries:
            name = entry.get(ConfKey.NAME)
            if not isinstance(name, str) or (section, _folder_key(name)) in claimed:
                continue
            warn_foliplus(
                f"{owner}:{source}:{section}:unclaimed:{_folder_key(name)}",
                f"{owner} declares {source}[{section!r}] folder {name!r} but no "
                "layer declares a matching folder= - the folder never appears "
                "on the panel; check the name for a typo",
            )
