"""Face declarations: one normalization point for a face's declaration sub-keys.

A per-layer face declaration (`foliplus={"icon": {...}}`) carries the
sub-dimensions ONE paint face can set. Python reads the author's RAW dict, before
folium renders it, so it always sees the author's snake spelling
(`color_opacity`). The rendered namespace is version-dependent: newer folium
camelizes the nested dict keys (`colorOpacity`), 0.15.x keeps the author's
spelling - so a reader on either side that looks for one spelling only misses
the other, which is the defect this module closes.

One canonical spelling per stack, two accepted author spellings. Each stack's
CANONICAL record key is unique: the Python side normalizes to the snake_case
`color_opacity` (the library's Python key), the JS panel reader to the camelCase
`colorOpacity` (the wire form newer folium emits). Both stacks ACCEPT the same
two author spellings (`color_opacity` / `colorOpacity`) because folium's version
differences mean either can reach a reader: the author writes the raw Python
dict (snake), and a newer folium rewrites nested dict keys to camel before the
JS side ever reads `layer.options.foliplus`. Dropping either accepted spelling
would break an author config that the other folium version produces, so the
accept set stays a superset of the canonical.

This module owns the one spelling table per face: canonical -> the accepted
author spellings, canonical first. It is the single source a face's sub-key
vocabulary is read from, and the same table shape is mirrored by the JS reader
(`foliplus/js/control/LayerControl/declared/face.ts`), so the two stacks cannot
disagree on which spellings are legal. Every face is normalized to its stack's
canonical shape before any reader looks at it (a single-word key is the same in
both spellings; the compound `color_opacity` is the one canonical record key).
The rule mirrors `camelize` in the JS declared-key reader, which does the same
translation for the top-level keys - the two stacks must accept the same
spellings, or a declaration that works in one is dead in the other.

A face declaration that is not a mapping is read as "not declared" and reported
once here: the namespace gate
(`foliplus.control.LayerControl._layer.foliplus_namespace`) owns only the
namespace shape, and each key's reader owns its own value shape - one mistake,
one warning. An unknown or duplicated sub-key, and an unusable value, warn once
and are dropped alone - the rest of the face survives, so one typo never
disables the other sub-dimensions.
"""

from __future__ import annotations

from collections.abc import Mapping
from enum import StrEnum

from .key import DeclarationKey, FaceKey
from .opacity import normalize_color_opacity
from .paint import _declared_hex, trim_declared_string
from .reader import face_key_rejector, require_mapping, warn_declaration
from .warning import expected_one_of

#: The icon face sub-dimensions: the one spelling table, canonical key ->
#: accepted author spellings (canonical first). The canonical record key is the
#: Python snake_case spelling (`color_opacity`); the accept set keeps the camel
#: `colorOpacity` too because a newer folium rewrites nested dict keys to camel
#: before the JS side reads them, while 0.15.x keeps the author's snake. Both
#: spellings map to the one canonical snake key here (see the module docstring
#: for the per-stack canonical rule).
_ICON_FACE_KEYS: dict[str, tuple[str, ...]] = {
    "glyph": ("glyph",),
    "color": ("color",),
    "color_opacity": ("color_opacity", "colorOpacity"),
}

#: The marker face carries the chassis alpha only; the chassis COLOR is the
#: top-level `marker_color` declaration, not a face sub-key. Same canonical-first
#: table shape as :data:`_ICON_FACE_KEYS`.
_MARKER_FACE_KEYS: dict[str, tuple[str, ...]] = {
    "color_opacity": ("color_opacity", "colorOpacity"),
}


def normalize_face_keys(
    raw: object,
    *,
    keys: Mapping[str, tuple[str, ...]],
    name: str | StrEnum,
    owner: str,
    subject: str | None = None,
    source: str | None = None,
) -> dict[str, object] | None:
    """Normalize one face declaration's sub-keys to their canonical spelling.

    Returns the face keyed by the canonical snake_case names, or `None` for a
    face declaration that is absent / not a mapping ("not declared"). Every
    accepted spelling of a key (camel and snake) maps to the one canonical name,
    so a reader downstream never has to ask which spelling it got.

    `keys` is the face's vocabulary: canonical key -> accepted spellings,
    canonical spelling first. An unknown sub-key warns once and is dropped; the
    rest of the face survives. A key written twice (both spellings) warns and
    the first spelling in the author's dict wins, so the reader's answer never
    depends on which spelling the author happened to write first while both are
    present in an ambiguous order.
    """
    if raw is None:
        return None

    declared = source or f"foliplus[{name!r}]"

    def reject_shape(message: str, _reason: str) -> None:
        # This reader owns its face's value shape: a non-mapping face is
        # reported here, once, and read as "not declared". The reason is
        # always the "shape" token; the passed one (the message, from the
        # container gate) is the defect sentence, not the token.
        warn_declaration(
            owner,
            subject,
            kind=name,
            reason="shape",
            message=message,
            target=declared,
        )

    raw = require_mapping(raw, reject_shape)
    if raw is None:
        return None

    spellings = {
        spelling: canonical
        for canonical, accepted in keys.items()
        for spelling in accepted
    }
    canonical_names = list(keys)

    reject_key = face_key_rejector(owner, subject, face_key=name, declared=declared)

    normalized: dict[str, object] = {}
    seen: set[str] = set()
    for key, value in raw.items():
        canonical = spellings.get(key) if isinstance(key, str) else None
        if canonical is None:
            reject_key(
                key,
                f"as an unknown {name} sub-key {key!r}; "
                f"{expected_one_of(canonical_names)}",
            )
            continue
        if canonical in seen:
            reject_key(
                key,
                f"as the second spelling of {canonical!r} (the face declares "
                "it twice); the first spelling wins",
            )
            continue
        seen.add(canonical)
        normalized[canonical] = value
    return normalized


def normalize_icon_face(
    raw: object,
    *,
    owner: str,
    subject: str | None = None,
    source: str | None = None,
) -> dict[str, object] | None:
    """Normalize one `foliplus={"icon": {...}}` face declaration.

    Returns the canonical record (`glyph`, `color`, `color_opacity` - only the
    keys the author declared and every one of them usable) when the face is a
    mapping, else `None`. "Not declared" and "declared but unusable" are the
    same state downstream: the panel keeps its derived icon face rather than
    showing a value the author never saw validated.

    The SHAPE is gated here - a non-empty glyph name, a CSS hex (expanded and
    lowered exactly as the JS reader normalizes it), a 0-100 integer percent.
    The glyph VOCABULARY is the JS panel's verdict (the FontAwesome stylesheet
    it probes), so an unknown glyph name survives this reader and is surfaced by
    the panel - the same split marker_color follows for its preset table.
    """
    face = normalize_face_keys(
        raw,
        keys=_ICON_FACE_KEYS,
        name=DeclarationKey.ICON,
        owner=owner,
        subject=subject,
        source=source,
    )
    if face is None:
        return None

    declared = source or f"foliplus[{DeclarationKey.ICON!r}]"

    reject = face_key_rejector(
        owner, subject, face_key=DeclarationKey.ICON, declared=declared
    )

    normalized: dict[str, object] = {}
    if FaceKey.GLYPH in face:
        glyph = face[FaceKey.GLYPH]
        if isinstance(glyph, str) and trim_declared_string(glyph):
            normalized[FaceKey.GLYPH] = trim_declared_string(glyph)
        else:
            reject("glyph", f"as {glyph!r}; expected a non-empty string")
    if FaceKey.COLOR in face:
        color = face[FaceKey.COLOR]
        if color is None:
            # A null color is a declared-but-unusable value, not "absent": the
            # JS reader warns on it, and a silent drop here would be exactly the
            # one-side-warns/one-side-silent split this channel retired.
            reject("color", "as None; expected a CSS hex (#rgb or #rrggbb)")
        else:
            # _declared_hex trims with the shared declared-string trim; the
            # color path must not carry a second, host-default strip(). The
            # adapter routes the shared two-arg Reject into the face's
            # sub-key reporter.
            normalized_color = _declared_hex(
                color, lambda message, _reason: reject("color", message)
            )
            if normalized_color is not None:
                normalized[FaceKey.COLOR] = normalized_color
    if FaceKey.COLOR_OPACITY in face:
        opacity = face[FaceKey.COLOR_OPACITY]
        if opacity is None:
            reject(
                FaceKey.COLOR_OPACITY,
                "as None; expected a whole number from 0 to 100",
            )
        else:
            normalized_opacity = normalize_color_opacity(
                opacity,
                owner=owner,
                subject=subject,
                source=f"{declared}[{FaceKey.COLOR_OPACITY!r}]",
            )
            if normalized_opacity is not None:
                normalized[FaceKey.COLOR_OPACITY] = normalized_opacity
    return normalized


def normalize_marker_face(
    raw: object,
    *,
    owner: str,
    subject: str | None = None,
    source: str | None = None,
) -> dict[str, object] | None:
    """Normalize one `foliplus={"marker": {...}}` face declaration.

    The marker face carries the chassis alpha only: the chassis COLOR is the
    top-level `marker_color` declaration, so a face-level `color` is a
    misspelling and warns instead of silently reading as "not declared".
    """
    face = normalize_face_keys(
        raw,
        keys=_MARKER_FACE_KEYS,
        name=DeclarationKey.MARKER,
        owner=owner,
        subject=subject,
        source=source,
    )
    if face is None:
        return None

    declared = source or f"foliplus[{DeclarationKey.MARKER!r}]"
    normalized: dict[str, object] = {}
    if FaceKey.COLOR_OPACITY in face:
        opacity = face[FaceKey.COLOR_OPACITY]
        if opacity is None:
            # Declared but unusable, not absent - the JS reader warns too.
            face_key_rejector(
                owner, subject, face_key=DeclarationKey.MARKER, declared=declared
            )(FaceKey.COLOR_OPACITY, "as None; expected a whole number from 0 to 100")
        else:
            normalized_opacity = normalize_color_opacity(
                opacity,
                owner=owner,
                subject=subject,
                source=f"{declared}[{FaceKey.COLOR_OPACITY!r}]",
            )
            if normalized_opacity is not None:
                normalized[FaceKey.COLOR_OPACITY] = normalized_opacity
    return normalized
