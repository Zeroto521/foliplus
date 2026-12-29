"""The shared declaration-reader skeleton: one entry point, one reject callback.

Every declaration family in this package reads an author value and reports an
unusable one the same way: name the entry point the author used (``owner``, an
optional ``subject`` and ``source``) and warn once through
:func:`foliplus._declaration.warning.warn_foliplus` with an attributable,
de-duplicated note. This module owns that skeleton once, so the families cannot
drift on the note format, the message shape or the warn-once family.

It also owns the verdicts a mapping-valued reader reaches before it can look
at a value: the container gate (:func:`require_mapping` - "did the author write
a mapping?") and the mode-shell parse shared by ``fill`` and ``border`` (a
string-valued reader such as ``folder`` does not pass through the gate). The
parser reads the two declaration shapes those families share - a mode shell
carrying a ``mode`` key, and the flat value form carrying a ``field`` key - and
they differ only in their mode words, their value keys and their per-mode
extras. It keeps the exact verdicts and messages; each caller supplies its own
vocabulary.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from enum import StrEnum
from typing import Any

from .key import ModeKey, ShellKey
from .warning import warn_foliplus


def _word(value: str | StrEnum) -> str:
    """The plain string behind a vocabulary member (or the string itself).

    An ``enum.StrEnum`` member's ``repr`` is ``<Domain.MEMBER: 'value'>``, not
    ``'value'``, so a message that quotes the word must read ``.value``.
    """
    return value.value if isinstance(value, StrEnum) else value


#: Reports one rejected declaration value.
#: ``message`` is the human phrase after the declared thing; ``reason`` is the
#: short de-duplication token (``owner:subject:kind:reason``) for the same
#: defect, so a reader can carry a long sentence and a stable short token
#: separately (the filter reader reports ``missing-bound`` with a longer
#: sentence). A reader whose only word for the defect is the sentence passes
#: the same string as both.
Reject = Callable[[str, str], None]


def declaration_site(owner: str, subject: str | None = None) -> str:
    """The entry point as the author sees it: ``owner`` or ``owner: subject``."""
    return f"{owner}: {subject}" if subject else owner


def warn_declaration(
    owner: str,
    subject: str | None,
    *,
    kind: str | StrEnum,
    reason: str,
    message: str,
    target: str | None = None,
    outcome: str = "ignored",
) -> None:
    """Report one unusable declaration value through the one warning family.

    ``reason`` is the short de-duplication token (``owner:subject:kind:reason``),
    ``message`` the human phrase after the declared thing, and ``target`` what
    the author declared (default ``foliplus[kind]``). The two are separate
    because a reader may need a stable token while its message carries details
    (the filter reader reports ``missing-bound`` with a longer sentence).

    ``outcome`` is the verdict after the em dash: ``ignored`` for a value that
    is dropped, or the family's own consequence (the label reader reports a
    clamped size, which is kept rather than dropped). It is a parameter so a
    reader whose verdict is not "ignore" still spells its message here, instead
    of hand-building a second sentence in the same shape.
    """
    warn_foliplus(
        f"{owner}:{subject or '-'}:{kind}:{reason}",
        f"{declaration_site(owner, subject)} declares "
        f"{target or f'foliplus[{_word(kind)!r}]'} {message} - {outcome}",
    )


def make_rejector(
    owner: str,
    subject: str | None = None,
    *,
    kind: str | StrEnum,
    source: str | None = None,
    target: str | None = None,
    default_key: str | StrEnum | None = None,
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
        else source or f"foliplus[{_word(default_key or kind)!r}]"
    )

    def reject(message: str, reason: str) -> None:
        warn_declaration(
            owner,
            subject,
            kind=kind,
            reason=reason,
            message=message,
            target=declared,
        )

    return reject


def face_key_rejector(
    owner: str,
    subject: str | None,
    *,
    face_key: str,
    declared: str,
) -> Callable[[object, str], None]:
    """Build the one reject callback a face reader reports a sub-key through.

    A face declares its defect as ``{face_key}:{key}`` and points the author at
    ``{declared}[{key!r}]`` (an icon's colour is ``icon:color`` at
    ``foliplus['icon']['color']``). The shared key-normalization pass and the
    icon/marker face readers all built the same closure by hand; this owns it
    once so the warning note and the message target cannot drift between
    readers.
    """

    def reject_key(key: object, reason: str) -> None:
        rejector = make_rejector(
            owner,
            subject,
            kind=f"{face_key}:{key}",
            target=f"{declared}[{key!r}]",
        )
        # The sub-key reporter's reason is its message: one string, both roles
        # (the same mapping the pre-two-arg Reject used).
        rejector(reason, reason)

    return reject_key


def require_mapping(raw: object, reject: Reject) -> Mapping[Any, Any] | None:
    """Gate a declaration's container: the mapping itself, or one rejection.

    Every mapping-shaped declaration answers the same first question - "did the
    author write a mapping?" - with the same sentence, because a container of
    the wrong type is one defect family across the package. Keeping the verdict
    here means a reader adds a container gate by naming which mapping it wants,
    never by re-spelling the message; a family that reports under its own
    de-duplication token passes a reporter that supplies it.

    Returns ``raw`` itself (not a copy) when it is a mapping, else ``None``
    after exactly one rejection. An absent declaration is the CALLER's gate: a
    reader returns early for ``None`` before it asks, so "not declared" never
    warns.
    """
    if isinstance(raw, Mapping):
        return raw
    message = f"as {type(raw).__name__}; expected a mapping"
    reject(message, message)
    return None


@dataclass(frozen=True)
class ModeShell:
    """One declaration's mode-shell vocabulary and its own two messages.

    ``modes`` is in declaration order (the order the error message lists);
    ``value_keys`` are the keys that only make sense in value mode;
    ``extra_keys`` ride every mode (a solid color plus its opacity/weight);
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
    (color, opacity or weight) without re-checking the container.
    """
    if raw is None:
        return None
    raw = require_mapping(raw, reject)
    if raw is None:
        return None

    allowed = {ShellKey.MODE, *shell.extra_keys, *shell.value_keys}
    for key in sorted((key for key in raw if key not in allowed), key=repr):
        message = (
            f"with unknown key {key!r}; expected only "
            f"{', '.join(sorted(allowed, key=_word))}"
        )
        reject(message, message)

    has_field = ShellKey.FIELD in raw
    mode = raw.get(ShellKey.MODE)
    if mode is None:
        if has_field:
            mode = ModeKey.VALUE
        elif any(key in raw for key in shell.extra_keys):
            # The panel's solid row is the extra pair (color + opacity for
            # fill, color + width for border): naming either one is the
            # solid read-time default.
            mode = ModeKey.SOLID
        else:
            reject(shell.missing_hint, shell.missing_hint)
            return None
    elif mode not in shell.modes:
        expected = ", ".join(repr(_word(word)) for word in shell.modes[:-1])
        message = (
            f"with a mode {_word(mode)!r}; expected {expected} "
            f"or {_word(shell.modes[-1])!r}"
        )
        reject(message, message)
        return None

    if mode != ModeKey.VALUE:
        if has_field:
            message = f"with a field; {_word(mode)!r} contradicts a value-mode field"
            reject(message, message)
            return None
        extra = [
            key for key in shell.value_keys if key != ShellKey.FIELD and key in raw
        ]
        if extra:
            message = (
                f"with {', '.join(extra)}; {_word(mode)!r} does not classify by value"
            )
            reject(message, message)
            return None
    elif not has_field:
        reject(
            "with a mode 'value' but no field; value mode requires a field",
            "with a mode 'value' but no field; value mode requires a field",
        )
        return None

    if mode != ModeKey.SOLID and ShellKey.COLOR in raw:
        message = f"with a color; {_word(mode)!r} contradicts a solid color"
        reject(message, message)
        return None

    record: dict[str, object] = {ShellKey.MODE: mode}
    if mode == ModeKey.VALUE:
        record[ShellKey.FIELD] = raw[ShellKey.FIELD]
    return record, raw
