"""Face declarations: one normalisation point for a face's declaration sub-keys.

A per-layer face declaration (`foliplus={"icon": {...}}`) carries the
sub-dimensions ONE paint face can set. Python reads the author's RAW dict, before
folium renders it, so it always sees the author's snake spelling
(`color_opacity`). The rendered namespace is version-dependent: newer folium
camelizes the nested dict keys (`colorOpacity`), 0.15.x keeps the author's
spelling - so a reader on either side that looks for one spelling only misses
the other, which is the defect this module closes. It is the one place that
decides the legal spellings of a face sub-key: both the camelCase and the
snake_case spelling are accepted (`colorOpacity` / `color_opacity`) and every
face is normalised to one canonical camelCase shape before any reader looks at
it. The rule mirrors `camelize` in the JS declared-key reader, which does the
same translation for the top-level keys - the two stacks must agree on exactly
one spelling, or a declaration that works in one is dead in the other.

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

from .key import ICON_KEY, MARKER_KEY
from .opacity import normalise_color_opacity
from .paint import _declared_hex, trim_declared_string
from .warning import expected_one_of, warn_foliplus

#: The icon face sub-dimensions: canonical camelCase key -> accepted spellings
#: (canonical first). A multi-word key accepts the snake_case spelling because
#: the author writes the raw Python dict (and older folium keeps it as-is).
_ICON_FACE_KEYS: dict[str, tuple[str, ...]] = {
    "glyph": ("glyph",),
    "color": ("color",),
    "colorOpacity": ("colorOpacity", "color_opacity"),
}

#: The marker face carries the chassis alpha only; the chassis COLOUR is the
#: top-level `marker_color` declaration, not a face sub-key.
_MARKER_FACE_KEYS: dict[str, tuple[str, ...]] = {
    "colorOpacity": ("colorOpacity", "color_opacity"),
}


def _where(owner: str, subject: str | None) -> str:
    return f"{owner}: {subject}" if subject else owner


def normalise_face_keys(
    raw: object,
    *,
    keys: Mapping[str, tuple[str, ...]],
    name: str,
    owner: str,
    subject: str | None = None,
    source: str | None = None,
) -> dict[str, object] | None:
    """Normalise one face declaration's sub-keys to their canonical spelling.

    Returns the face keyed by the canonical camelCase names, or `None` for a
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
    if not isinstance(raw, Mapping):
        # This reader owns its face's value shape: a non-mapping face is
        # reported here, once, and read as "not declared".
        warn_foliplus(
            f"{owner}:{subject or '-'}:{name}:shape",
            f"{_where(owner, subject)} declares "
            f"{source or f'foliplus[{name!r}]'} as {type(raw).__name__}; "
            "expected a mapping - ignored",
        )
        return None

    spellings = {
        spelling: canonical
        for canonical, accepted in keys.items()
        for spelling in accepted
    }
    canonical_names = list(keys)
    where = _where(owner, subject)
    declared = source or f"foliplus[{name!r}]"

    def reject_key(key: object, reason: str) -> None:
        warn_foliplus(
            f"{owner}:{subject or '-'}:{name}:{key}:{reason}",
            f"{where} declares {declared}[{key!r}] {reason} - ignored",
        )

    normalised: dict[str, object] = {}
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
        normalised[canonical] = value
    return normalised


def normalise_icon_face(
    raw: object,
    *,
    owner: str,
    subject: str | None = None,
    source: str | None = None,
) -> dict[str, object] | None:
    """Normalise one `foliplus={"icon": {...}}` face declaration.

    Returns the canonical record (`glyph`, `color`, `colorOpacity` - only the
    keys the author declared and every one of them usable) when the face is a
    mapping, else `None`. "Not declared" and "declared but unusable" are the
    same state downstream: the panel keeps its derived icon face rather than
    showing a value the author never saw validated.

    The SHAPE is gated here - a non-empty glyph name, a CSS hex (expanded and
    lowered exactly as the JS reader normalises it), a 0-100 integer percent.
    The glyph VOCABULARY is the JS panel's verdict (the FontAwesome stylesheet
    it probes), so an unknown glyph name survives this reader and is surfaced by
    the panel - the same split marker_color follows for its preset table.
    """
    face = normalise_face_keys(
        raw,
        keys=_ICON_FACE_KEYS,
        name=ICON_KEY,
        owner=owner,
        subject=subject,
        source=source,
    )
    if face is None:
        return None

    where = _where(owner, subject)
    declared = source or f"foliplus[{ICON_KEY!r}]"

    def reject(key: str, reason: str) -> None:
        warn_foliplus(
            f"{owner}:{subject or '-'}:{ICON_KEY}:{key}:{reason}",
            f"{where} declares {declared}[{key!r}] {reason} - ignored",
        )

    normalised: dict[str, object] = {}
    if "glyph" in face:
        glyph = face["glyph"]
        if isinstance(glyph, str) and trim_declared_string(glyph):
            normalised["glyph"] = trim_declared_string(glyph)
        else:
            reject("glyph", f"as {glyph!r}; expected a non-empty string")
    if "color" in face:
        color = face["color"]
        if color is None:
            # A null colour is a declared-but-unusable value, not "absent": the
            # JS reader warns on it, and a silent drop here would be exactly the
            # one-side-warns/one-side-silent split this channel retired.
            reject("color", "as None; expected a CSS hex (#rgb or #rrggbb)")
        else:
            # _declared_hex trims with the shared declared-string trim; the
            # colour path must not carry a second, host-default strip().
            normalised_color = _declared_hex(
                color, lambda reason: reject("color", reason)
            )
            if normalised_color is not None:
                normalised["color"] = normalised_color
    if "colorOpacity" in face:
        opacity = face["colorOpacity"]
        if opacity is None:
            reject(
                "colorOpacity",
                "as None; expected a whole number from 0 to 100",
            )
        else:
            normalised_opacity = normalise_color_opacity(
                opacity,
                owner=owner,
                subject=subject,
                source=f"{declared}['colorOpacity']",
            )
            if normalised_opacity is not None:
                normalised["colorOpacity"] = normalised_opacity
    return normalised


def normalise_marker_face(
    raw: object,
    *,
    owner: str,
    subject: str | None = None,
    source: str | None = None,
) -> dict[str, object] | None:
    """Normalise one `foliplus={"marker": {...}}` face declaration.

    The marker face carries the chassis alpha only: the chassis COLOUR is the
    top-level `marker_color` declaration, so a face-level `color` is a
    misspelling and warns instead of silently reading as "not declared".
    """
    face = normalise_face_keys(
        raw,
        keys=_MARKER_FACE_KEYS,
        name=MARKER_KEY,
        owner=owner,
        subject=subject,
        source=source,
    )
    if face is None:
        return None

    where = _where(owner, subject)
    declared = source or f"foliplus[{MARKER_KEY!r}]"
    normalised: dict[str, object] = {}
    if "colorOpacity" in face:
        opacity = face["colorOpacity"]
        if opacity is None:
            # Declared but unusable, not absent - the JS reader warns too.
            reason = "as None; expected a whole number from 0 to 100"
            warn_foliplus(
                f"{owner}:{subject or '-'}:{MARKER_KEY}:colorOpacity:{reason}",
                f"{where} declares {declared}['colorOpacity'] {reason} - ignored",
            )
        else:
            normalised_opacity = normalise_color_opacity(
                opacity,
                owner=owner,
                subject=subject,
                source=f"{declared}['colorOpacity']",
            )
            if normalised_opacity is not None:
                normalised["colorOpacity"] = normalised_opacity
    return normalised
