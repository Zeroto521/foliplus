"""The shared declaration-reader skeleton: one entry point, one reject callback.

Every declaration family in this package reads an author value and reports an
unusable one the same way: name the entry point the author used (``owner``, an
optional ``subject`` and ``source``) and warn once through
:func:`foliplus._declaration.warning.warn_foliplus` with an attributable,
de-duplicated note. This module owns that skeleton once, so the families cannot
drift on the note format, the message shape or the warn-once family.

It also owns the mode-shell parse shared by ``fill`` and ``border``. Both read
the same two declaration shapes - a mode shell carrying a ``mode`` key, and the
flat value form carrying a ``field`` key - and differ only in their mode words,
their value keys and their per-mode extras. The parser keeps the exact verdicts
and messages; each caller supplies its own vocabulary.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

from .key import COLOR_KEY, FIELD_KEY, MODE_KEY, MODE_SOLID, MODE_VALUE
from .warning import warn_foliplus

#: Reports one rejected declaration value; the message is already complete.
Reject = Callable[[str], None]


def declaration_site(owner: str, subject: str | None = None) -> str:
    """The entry point as the author sees it: ``owner`` or ``owner: subject``."""
    return f"{owner}: {subject}" if subject else owner


def warn_declaration(
    owner: str,
    subject: str | None,
    *,
    kind: str,
    reason: str,
    message: str,
    target: str | None = None,
) -> None:
    """Report one unusable declaration value through the one warning family.

    ``reason`` is the short de-duplication token (``owner:subject:kind:reason``),
    ``message`` the human phrase after the declared thing, and ``target`` what
    the author declared (default ``foliplus[kind]``). The two are separate
    because a reader may need a stable token while its message carries details
    (the filter reader reports ``missing-bound`` with a longer sentence).
    """
    warn_foliplus(
        f"{owner}:{subject or '-'}:{kind}:{reason}",
        f"{declaration_site(owner, subject)} declares "
        f"{target or f'foliplus[{kind!r}]'} {message} - ignored",
    )


def make_rejector(
    owner: str,
    subject: str | None = None,
    *,
    kind: str,
    source: str | None = None,
    target: str | None = None,
    default_key: str | None = None,
) -> Reject:
    """Build the one reject callback a declaration reader reports through.

    ``kind`` is the defect family in the de-duplication note
    (``owner:subject:kind:reason``). ``source`` is how the author wrote the
    declaration (``foliplus['folder']``); it defaults to
    ``foliplus[<default_key or kind>]``. ``target`` overrides what the message
    says was declared, for a reader whose defect is one sub-key of a larger
    declaration (a face renders ``foliplus['icon']['color']``).
    """
    declared = (
        target
        if target is not None
        else source or f"foliplus[{(default_key or kind)!r}]"
    )

    def reject(reason: str) -> None:
        warn_declaration(
            owner,
            subject,
            kind=kind,
            reason=reason,
            message=reason,
            target=declared,
        )

    return reject


@dataclass(frozen=True)
class ModeShell:
    """One declaration's mode-shell vocabulary and its own two messages.

    ``modes`` is in declaration order (the order the error message lists);
    ``value_keys`` are the keys that only make sense in value mode;
    ``extra_keys`` ride every mode (a solid colour plus its opacity/weight);
    ``missing_hint`` is the family's own wording for "names no mode at all".
    """

    modes: tuple[str, ...]
    value_keys: tuple[str, ...]
    extra_keys: tuple[str, ...]
    missing_hint: str


def parse_mode_shell(
    raw: object, shell: ModeShell, reject: Reject
) -> tuple[dict[str, object], Mapping[str, Any]] | None:
    """Parse the two declaration shapes ``fill`` and ``border`` share.

    Returns ``None`` for "not declared" (silent) and for every unusable value
    (reported exactly once through ``reject``). A usable declaration returns
    the common record (``{"mode": mode}``, plus ``field`` in value mode) and
    the narrowed mapping, so the caller can add its own per-mode extras
    (colour, opacity or weight) without re-checking the container.
    """
    if raw is None:
        return None
    if not isinstance(raw, Mapping):
        reject(f"as {type(raw).__name__}; expected a mapping")
        return None

    allowed = {MODE_KEY, *shell.extra_keys, *shell.value_keys}
    for key in sorted((key for key in raw if key not in allowed), key=repr):
        reject(
            f"with unknown key {key!r}; expected only "
            f"{', '.join(sorted(allowed, key=repr))}"
        )

    has_field = FIELD_KEY in raw
    mode = raw.get(MODE_KEY)
    if mode is None:
        if has_field:
            mode = MODE_VALUE
        elif any(key in raw for key in shell.extra_keys):
            # The panel's solid row is the extra pair (colour + opacity for
            # fill, colour + width for border): naming either one is the
            # solid read-time default.
            mode = MODE_SOLID
        else:
            reject(shell.missing_hint)
            return None
    elif mode not in shell.modes:
        expected = ", ".join(repr(word) for word in shell.modes[:-1])
        reject(f"with a mode {mode!r}; expected {expected} or {shell.modes[-1]!r}")
        return None

    if mode != MODE_VALUE:
        if has_field:
            reject(f"with a field; {mode!r} contradicts a value-mode field")
            return None
        extra = [key for key in shell.value_keys if key != FIELD_KEY and key in raw]
        if extra:
            reject(f"with {', '.join(extra)}; {mode!r} does not classify by value")
            return None
    elif not has_field:
        reject("with a mode 'value' but no field; value mode requires a field")
        return None

    if mode != MODE_SOLID and COLOR_KEY in raw:
        reject(f"with a color; {mode!r} contradicts a solid colour")
        return None

    record: dict[str, object] = {MODE_KEY: mode}
    if mode == MODE_VALUE:
        record[FIELD_KEY] = raw[FIELD_KEY]
    return record, raw
