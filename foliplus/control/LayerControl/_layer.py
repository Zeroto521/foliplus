from __future__ import annotations

from collections.abc import Mapping

from folium.map import Layer

from foliplus._declaration import (
    DeclarationKey,
    expected_one_of,
    normalize_border,
    normalize_fill,
    normalize_folder,
    normalize_icon_size,
    normalize_label,
    normalize_layer_filter,
    normalize_marker_color,
    normalize_zoom_range,
    warn_foliplus,
)

#: The keys the per-layer foliplus={...} declaration namespace accepts.
#: fill is consumed by the JS panel straight off layer.options.foliplus
#: (folium forwards the unknown keyword into the layer options);
#: zoom_range, folder and label are normalized here into CONFIG
#: data[].zoom_range / data[].folder / data[].label so each policy reads one
#: CONF fact instead of the raw namespace.
FOLIPLUS_KEYS = frozenset(
    {
        DeclarationKey.FILL,
        DeclarationKey.LABEL,
        DeclarationKey.FILTER,
        DeclarationKey.FOLDER,
        DeclarationKey.ZOOM_RANGE,
        DeclarationKey.BORDER,
        DeclarationKey.MARKER_COLOR,
        DeclarationKey.ICON_SIZE,
        DeclarationKey.ICON,
        DeclarationKey.MARKER,
        DeclarationKey.OPACITY,
    }
)


def foliplus_namespace(item: Layer, layer_name: str) -> dict[str, object] | None:
    """Read one layer's foliplus={...} namespace, or None when unusable.

    Returns the raw mapping when the layer declares one, else ``None``: "no
    declaration" and "declared but not a mapping" are the same downstream state
    (each caller keeps its own fact undeclared). This gate owns the NAMESPACE
    shape only: an unknown key is reported here, while each key's value shape is
    the business of that key's own reader (one mistake, one warning).
    """
    # Two declaration channels are accepted so third-party/custom layers
    # declare a folder the same way foliplus layers do:
    #   * attribute: layer.foliplus = {...} - folium's base Layer.__init__
    #     never consumes **kwargs (only attribute assignment), so custom and
    #     extension layers commonly set the attribute directly;
    #   * options: layer.options["foliplus"] - folium forwards the unknown
    #     keyword into the layer options (GeoJson, TileLayer, ...).
    # The attribute channel wins when present; the options channel is the
    # fallback. Malformed containers never raise - a third-party layer written
    # wrong must not break the whole map - and read as "undeclared". A
    # declared-but-not-a-mapping namespace warns once (dedup key omits the
    # layer name so many layers with the same shape error do not spam).
    attr_raw = getattr(item, "foliplus", None)
    if attr_raw is not None:
        raw = attr_raw
    else:
        options = getattr(item, "options", None)
        if not isinstance(options, Mapping):
            return None
        raw = options.get("foliplus")
    if raw is None:
        return None
    if not isinstance(raw, dict):
        warn_foliplus(
            f"shape:{type(raw).__name__}",
            f"LayerControl: layer {layer_name!r} declares foliplus= as "
            f"{type(raw).__name__}; expected a mapping - ignored",
        )
        return None

    for key in raw:
        if key not in FOLIPLUS_KEYS:
            warn_foliplus(
                f"{layer_name}:unknown:{key}",
                f"LayerControl: layer {layer_name!r} declares unknown "
                f"foliplus key {key!r}; "
                f"{expected_one_of(sorted(FOLIPLUS_KEYS))} - ignored",
            )
    return raw


def declared_zoom_range(item: Layer, layer_name: str) -> dict[str, int] | None:
    """Normalize one layer ``foliplus={"zoom_range": {"min": ..., "max": ...}}``.

    Returns ``{"min": int, "max": int}`` when the declaration is usable, else
    ``None``: "not declared" and "declared but invalid" are the same state
    downstream - the visibility policy stays unconstrained rather than hiding
    the layer on a payload the author never saw validated.

    The namespace is a folium passthrough, so nothing validates it at
    construction. This is the single read point for layers, hence the single
    place that warns; every message names the layer so a typo is attributable.
    The shared reader in :mod:`foliplus._declaration` owns the
    ``zoom_range`` shape and the warning family, so layering the same rules
    here and on the controls cannot drift.
    """
    namespace = foliplus_namespace(item, layer_name)
    if namespace is None:
        return None
    return normalize_zoom_range(
        namespace.get(DeclarationKey.ZOOM_RANGE),
        owner="LayerControl",
        subject=f"layer {layer_name!r}",
    )


def declared_folder(item: Layer, layer_name: str) -> str | None:
    """Normalize one layer ``foliplus={"folder": "Name"}``.

    Returns the stripped folder name when the declaration is a non-empty
    string, else ``None``: "not declared" and "declared but invalid" are the
    same state downstream - the layer stays at the section root rather than
    disappearing into a folder the author never saw validated.

    Mirrors :func:`declared_zoom_range`: the same namespace read, the same
    unknown-key warning family, and the same single read point that owns the
    warning for layers. The shared reader in :mod:`foliplus._declaration` owns
    the ``folder`` shape and the warning family, so layering the same rules
    here and on the controls cannot drift.
    """
    namespace = foliplus_namespace(item, layer_name)
    if namespace is None:
        return None
    return normalize_folder(
        namespace.get(DeclarationKey.FOLDER),
        owner="LayerControl",
        subject=f"layer {layer_name!r}",
    )


def declared_filter(item: Layer, layer_name: str) -> dict[str, object] | None:
    """Normalize one layer ``foliplus={"filter": {...}}`` into the shared AST.

    Returns the filter AST when the declaration is usable, else ``None``:
    "not declared" and "declared but invalid" are the same state downstream -
    the layer starts unfiltered, never filtered-to-empty.

    Mirrors :func:`declared_zoom_range`: the same namespace read, the same
    unknown-key warning family, and the same single read point that owns the
    warning for layers. The shared reader in :mod:`foliplus._declaration` owns
    the ``filter`` shape and the warning family, so layering the same rules
    here and on the controls cannot drift.
    """
    namespace = foliplus_namespace(item, layer_name)
    if namespace is None:
        return None
    return normalize_layer_filter(
        namespace.get(DeclarationKey.FILTER),
        owner="LayerControl",
        subject=f"layer {layer_name!r}",
        source=f"foliplus[{DeclarationKey.FILTER!r}]",
    )


def declared_border(item: Layer, layer_name: str) -> dict[str, object] | None:
    """Normalize one layer ``foliplus={"border": {"mode": "follow_fill"}}``.

    Returns the normalized record (``mode`` plus an optional declared
    ``color`` / ``weight``) when the declaration is usable, else
    ``None``: "not declared" and "declared but invalid" are the same state
    downstream - the border stays on its derived default (original/solid)
    rather than painting a mode the author never saw validated.

    Mirrors :func:`declared_zoom_range`: the same namespace read, the same
    unknown-key warning family, and the same single read point that owns the
    warning for layers. The shared reader in :mod:`foliplus._declaration` owns
    the ``border`` shape and the warning family, so layering the same rules
    here and on the controls cannot drift.
    """
    namespace = foliplus_namespace(item, layer_name)
    if namespace is None:
        return None
    return normalize_border(
        namespace.get(DeclarationKey.BORDER),
        owner="LayerControl",
        subject=f"layer {layer_name!r}",
        source=f"foliplus[{DeclarationKey.BORDER!r}]",
    )


def declared_fill(item: Layer, layer_name: str) -> dict[str, object] | None:
    """Normalize one layer `foliplus={"fill": {"mode": "solid", ...}}`.

    Returns the normalized record when the declaration is usable, else
    `None`: "not declared" and "declared but invalid" are the same state
    downstream - the fill stays on its derived default rather than painting a
    face the author never saw validated.

    Mirrors :func:`declared_border`: the same namespace read, the same
    unknown-key warning family, and the same single read point that owns the
    warning for layers. The shared reader in :mod:`foliplus._declaration` owns
    the `fill` shape, so the layer channel and any other reader cannot drift on
    what an author may write; the JS panel reads the raw namespace and validates
    the value-mode fields (the same split border follows).
    """
    namespace = foliplus_namespace(item, layer_name)
    if namespace is None:
        return None
    return normalize_fill(
        namespace.get(DeclarationKey.FILL),
        owner="LayerControl",
        subject=f"layer {layer_name!r}",
        source=f"foliplus[{DeclarationKey.FILL!r}]",
    )


def declared_label(item: Layer, layer_name: str) -> dict[str, object] | None:
    """Normalize one layer foliplus={"label": {...}}.

    Returns the canonical partial label record when the declaration is usable,
    else None: "not declared" and "declared but invalid" are the same state
    downstream - the label config stays on its built-in default rather than
    showing a value the author never saw validated.

    Unlike fill, the label block is not read by the JS panel off
    layer.options.foliplus: the record is the one channel, carried in CONFIG
    data[].label so a rejected key cannot survive into the browser as an
    unvalidated value. Mirrors declared_zoom_range: the same namespace read,
    the same unknown-key warning family, and the same single read point that
    owns the warning for layers; the shared reader in
    foliplus._declaration owns the label values (format vocabulary, hex
    shape, size bounds, key types), so the layer channel and any other reader
    cannot drift on what an author may write.
    """
    namespace = foliplus_namespace(item, layer_name)
    if namespace is None:
        return None
    return normalize_label(
        namespace.get(DeclarationKey.LABEL),
        owner="LayerControl",
        subject=f"layer {layer_name!r}",
        source=f"foliplus[{DeclarationKey.LABEL!r}]",
    )


def declared_marker_color(item: Layer, layer_name: str) -> str | None:
    """Normalize one layer ``foliplus={"marker_color": "<preset>"}`` or
    ``{"marker_color": "#rrggbb"}``.

    Returns the preset name (or the lowered hex) when the declaration is
    usable, else ``None``: "not declared" and "declared but invalid" are the
    same state downstream - the marker keeps its derived chassis color rather
    than painting a name the author never saw validated.

    Mirrors :func:`declared_border`: the same namespace read, the same
    unknown-key warning family, and the same single read point that owns the
    warning for layers. Python gates the string shape (a non-empty string, or
    a valid CSS hex which it lowers) and reports a non-string or blank value at
    collection time; whether a name is one of the runtime's chassis presets, or
    a hex is well-formed, is the JS reader's verdict (the preset and hex
    vocabulary lives in markerColorPreset.ts / color.ts, and the JS panel owns
    that closed set - a malformed hex or unknown preset survives this reader
    and warns once there).
    """
    namespace = foliplus_namespace(item, layer_name)
    if namespace is None:
        return None
    return normalize_marker_color(
        namespace.get(DeclarationKey.MARKER_COLOR),
        owner="LayerControl",
        subject=f"layer {layer_name!r}",
        source=f"foliplus[{DeclarationKey.MARKER_COLOR!r}]",
    )


def declared_icon_size(item: Layer, layer_name: str) -> int | None:
    """Normalize one layer ``foliplus={"icon_size": <px>}``.

    Returns a positive pixel size when the declaration is usable, else
    ``None``: "not declared" and "declared but invalid" are the same state
    downstream - the marker keeps its built-in pixel size rather than scaling
    to a value the author never saw validated.

    Mirrors :func:`declared_border`: the same namespace read, the same
    unknown-key warning family, and the same single read point that owns the
    warning for layers. folium's Icon exposes no pixel-size channel, so this
    is a foliplus-only declaration the JS runtime scales the marker icon by.
    """
    namespace = foliplus_namespace(item, layer_name)
    if namespace is None:
        return None
    return normalize_icon_size(
        namespace.get(DeclarationKey.ICON_SIZE),
        owner="LayerControl",
        subject=f"layer {layer_name!r}",
        source=f"foliplus[{DeclarationKey.ICON_SIZE!r}]",
    )
