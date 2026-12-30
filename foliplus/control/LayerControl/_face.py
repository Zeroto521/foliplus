"""The icon / marker face declarations, read off one layer namespace.

Both face declarations carry the sub-dimensions ONE marker paint face can set:

* `icon` - `glyph` (the FontAwesome name), `color` (the glyph CSS hex) and
  `color_opacity` (the glyph alpha, 0-100 integer percent).
* `marker` - `color_opacity` (the chassis alpha); the chassis color is the
  top-level `marker_color` declaration.

Like the whole-layer opacity they are read-time defaults for the JS panel (the
row starts at them and Reset returns to them), never draw overrides: folium's
own `Icon(icon=/icon_color=)` values remain the author DRAW values. The panel
reads the face straight off `layer.options.foliplus`, so Python's job here is
the shape validation + one-time warning that the author's spelling is usable.

Each reader mirrors :func:`.declared_border`: the same namespace read, the same
unknown-key warning family, and the same single read point that owns the
warning for layers. The shared normalizer in
:mod:`foliplus._declaration.face` owns the in-face spelling rule — one canonical
per stack, one wire spelling. Python normalizes to the snake_case canonical
`color_opacity` (the live-object spelling the author wrote); the JS panel reader
normalizes to the camelCase canonical `colorOpacity` (the wire form folium's
`tojavascript` writes, recursively camelizing the nested dict keys). Each stack
accepts exactly ONE spelling — its own — so the cross-stack contract is the
snake → camel mapping folium makes; the old camel `colorOpacity` author input is
dropped on the Python side and the snake `color_opacity` on a hand-built
namespace is dropped on the JS side (Breaking). The per-value shape is also the
shared normalizer's; the JS panel owns the semantic vocabulary (the glyph name /
stylesheet).
"""

from __future__ import annotations

from folium.map import Layer

from foliplus._declaration import (
    DeclarationKey,
    normalize_icon_face,
    normalize_marker_face,
)

from ._layer import foliplus_namespace


def declared_icon(item: Layer, layer_name: str) -> dict[str, object] | None:
    """Normalize one layer `foliplus={"icon": {...}}` face declaration.

    Returns the canonical record (`glyph` / `color` / `color_opacity`) when
    the face is a mapping, else `None`: \"not declared\" and \"declared but
    unusable\" are the same state downstream - the panel keeps its derived icon
    face rather than showing a value the author never saw validated.

    Mirrors :func:`.declared_border`: the same namespace read, the same
    unknown-key warning family, and the same single read point that owns the
    warning for layers.
    """
    namespace = foliplus_namespace(item, layer_name)
    if namespace is None:
        return None
    return normalize_icon_face(
        namespace.get(DeclarationKey.ICON),
        owner="LayerControl",
        subject=f"layer {layer_name!r}",
        source=f"foliplus[{DeclarationKey.ICON!r}]",
    )


def declared_marker(item: Layer, layer_name: str) -> dict[str, object] | None:
    """Normalize one layer `foliplus={"marker": {...}}` face declaration.

    Returns the canonical record (`color_opacity`) when the face is a mapping,
    else `None`. Mirrors :func:`.declared_icon`: the same namespace read, the
    same unknown-key warning family, and the same single read point that owns
    the warning for layers.
    """
    namespace = foliplus_namespace(item, layer_name)
    if namespace is None:
        return None
    return normalize_marker_face(
        namespace.get(DeclarationKey.MARKER),
        owner="LayerControl",
        subject=f"layer {layer_name!r}",
        source=f"foliplus[{DeclarationKey.MARKER!r}]",
    )
