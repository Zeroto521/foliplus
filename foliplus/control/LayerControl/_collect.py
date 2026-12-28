"""Collect the layer list the panel receives in ``CONFIG["data"]``.

Split out of ``control.py``: this is the render-time walk that unions the
control's children with the parent map's, deduplicates by ``get_name()`` and
folds each layer's declarations into one entry. The module stayed over the
300-code-line criterion with this block inline (see
``script/check/module_size_check.py``); moving it leaves ``control.py`` to the
class contract — docstring, constructor and FieldSpecs.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

import folium.map
from branca.element import Element
from folium.map import FeatureGroup, Layer

from foliplus._declaration import (
    FILTER_KEY,
    FOLDER_KEY,
    LABEL_KEY,
    ZOOM_RANGE_KEY,
    warn_foliplus,
)
from foliplus._folium_tree import children_of, parent_of

from ._face import declared_icon, declared_marker
from ._fill_author import fill_author, mounted_colormaps
from ._folder import _folder_key, warn_unclaimed_folders
from ._layer import (
    declared_border,
    declared_fill,
    declared_filter,
    declared_folder,
    declared_icon_size,
    declared_label,
    declared_marker_color,
    declared_zoom_range,
)
from ._opacity import declared_opacity
from ._role import layer_role

if TYPE_CHECKING:
    from .control import LayerControl


# folium 1.0.0 adds LayerGroup as a sibling of FeatureGroup (not a subclass);
# 0.15/0.20 ship FeatureGroup only. Probe the module so both lines work.
_LAYER_GROUP = getattr(folium.map, "LayerGroup", None)
_GROUP_TYPES: tuple[type[Layer], ...] = tuple(
    group for group in (FeatureGroup, _LAYER_GROUP) if group is not None
)


def _is_container(candidate: Layer) -> bool:
    """True for a group row: a group type, or a Layer holding Layer children."""
    return isinstance(candidate, _GROUP_TYPES) or any(
        isinstance(child, Layer) for child in children_of(candidate)
    )


def _warn_nested_folder(item: Layer, folder: str, reason: str) -> None:
    """Ignore a folder declaration that would nest folders (owner ruling).

    Folders are root-only. A container row inside a folder is "folder 套
    group"; a layer that already sits inside a container would be "group 套
    folder" (and a folder claimed by either would allow "folder 套 folder").
    The declaration is dropped, not moved, and the report is once per
    layer+declaration through the shared foliplus warning filter.

    TODO(#1402): the JS read side (declaredFolder.ts / controller.ts placement)
    still accepts the same declarations; mirror this root-only rule there once
    #1402 lands.
    """
    warn_foliplus(
        f"LayerControl:folder-nested:{item.get_name()}:{reason}:{folder}",
        f"LayerControl: layer {item.layer_name!r} is {reason}; "
        f"foliplus={{'folder': {folder!r}}} is ignored (folders are root-only)",
    )


def collect_layer_data(control: LayerControl) -> dict[str, object]:
    """Walk the control and the parent map, one ``data`` entry per layer.

    The union is deduplicated by ``get_name()``; the declarations contribute
    their optional facts (``fill_author`` / ``zoom_range`` / ``folder`` /
    ``filter`` / ``label``)
    and shape warnings happen here, once per rendered control.
    """
    data: list[dict[str, object]] = []
    seen: set[str] = set()
    claimed_folders: set[tuple[str, str]] = set()
    candidates: list[Element] = [*children_of(control)]
    if (parent := parent_of(control)) is not None:
        candidates += [*children_of(parent)]
    # Folders are root-only (owner ruling): a container cannot live inside a
    # folder and a layer inside a container cannot claim one, so the two sets
    # below are what a folder declaration is checked against. The data model
    # still renders author-built container nesting read-only; only the
    # declaration channel is restricted.
    # A container is a group layer (FeatureGroup, including an empty one, which
    # still renders as a container row; folium 1.0.0 adds LayerGroup as a
    # sibling, 0.15/0.20 ship FeatureGroup only) or any Layer holding Layer
    # children. The child filter matters: folium attaches a non-Layer
    # JavaScript element to every rendered GeoJson (`geo_json_<id>_add`), so a
    # truthy `_children` alone would turn each rendered data layer into a
    # false container.
    containers = {
        candidate
        for candidate in candidates
        if isinstance(candidate, Layer) and _is_container(candidate)
    }
    # Walk everything reachable inside a container, at any depth: such a layer
    # never becomes a row (it is not a candidate), so its folder declaration
    # has to be reported from here - the ruling promises "ignored + warned
    # once", not silence. Nested containers join `containers` so their own
    # declarations get the container reason.
    nested: set[Layer] = set()
    nested_order: list[Layer] = []
    frontier = [
        child
        for container in containers
        for child in children_of(container)
        if isinstance(child, Layer)
    ]
    while frontier:
        child = frontier.pop(0)
        if child in nested:
            continue
        nested.add(child)
        nested_order.append(child)
        if _is_container(child):
            containers.add(child)
            frontier.extend(
                grandchild
                for grandchild in children_of(child)
                if isinstance(grandchild, Layer)
            )
    # A layer inside a container never becomes a row (it is not a candidate),
    # so its label declaration cannot ride data[]: the JS panel seeds data[]
    # into rows (LayerControl/index.ts), and a nested child in that list would
    # render as a phantom row. The declaration is collected here instead, into
    # its own CONF key, keyed by the child's folium name — the same id the JS
    # label manager keys its `declared` map with (label/index.ts), so the two
    # channels merge without the child turning into a row. Only children with
    # no row are collected: a layer that is both a root candidate and nested
    # (the author added it to the map and to a container) is a row and carries
    # its label in data[] already.
    row_names = {
        candidate.get_name()
        for candidate in candidates
        if isinstance(candidate, Layer) and candidate.control
    }
    nested_labels: dict[str, dict[str, object]] = {}
    for child in nested_order:
        folder = declared_folder(child, child.layer_name)
        if folder is not None:
            reason = (
                "a container layer"
                if child in containers
                else "a layer inside a container"
            )
            _warn_nested_folder(child, folder, reason)
        if child.get_name() not in row_names:
            if (label := declared_label(child, child.layer_name)) is not None:
                nested_labels[child.get_name()] = label
    # The explore scales live on the map, not on the layer: read them once
    # for the whole pass, from the control's own parent chain (see
    # mounted_colormaps). ``claimed`` keeps one scale per layer.
    colormaps = mounted_colormaps(control)
    claimed: set[int] = set()

    for item in candidates:
        # isinstance first — the control itself is a child but not a Layer
        # (and has no `.control` attribute).
        if not isinstance(item, Layer) or not item.control:
            continue
        if (name := item.get_name()) in seen:
            continue
        seen.add(name)

        entry: dict[str, object] = {
            "name": item.layer_name,
            "id": name,
            # folium.overlay <-> foliplus role: the single mapping point
            # (see _role.py). overlay=True is a data layer, False a basemap.
            "role": layer_role(item),
            "is_shown": bool(item.show),
        }
        author = fill_author(item, colormaps, claimed)
        if author is not None:
            entry["fill_author"] = author
        zoom_range = declared_zoom_range(item, item.layer_name)
        if zoom_range is not None:
            entry[ZOOM_RANGE_KEY] = zoom_range
        folder = declared_folder(item, item.layer_name)
        if folder is not None:
            if item in containers:
                _warn_nested_folder(item, folder, "a container layer")
            elif item in nested:
                _warn_nested_folder(item, folder, "a layer inside a container")
            else:
                entry[FOLDER_KEY] = folder
                claimed_folders.add((layer_role(item), _folder_key(folder)))
        filter_decl = declared_filter(item, item.layer_name)
        if filter_decl is not None:
            entry[FILTER_KEY] = filter_decl
        # The label block is the one declaration the JavaScript panel does not
        # re-read off layer.options.foliplus: the normalized record is the
        # single channel (CONF data[].label), so a key the normalizer rejected
        # cannot reach the browser as an unvalidated label default.
        label_decl = declared_label(item, item.layer_name)
        if label_decl is not None:
            entry[LABEL_KEY] = label_decl
        # A border declaration is read by the JS panel straight off
        # layer.options.foliplus (same channel as fill). Python's
        # only job here is the shape validation + one-time warning: a
        # malformed border warns at collection time instead of silently
        # painting a mode the author never saw validated.
        declared_border(item, item.layer_name)
        # The fill declaration rides the same channel (JS reads it off
        # layer.options.foliplus): Python only shape-validates and warns
        # once, so a malformed solid/value declaration is reported where
        # it was written instead of painting an unvalidated face.
        declared_fill(item, item.layer_name)
        # Marker chassis color and icon pixel size ride the same channel
        # as border: the JS panel reads them straight off
        # layer.options.foliplus (via the shared declared-key reader), so
        # Python's only job is shape validation + one-time warning at
        # collection time - a malformed declaration warns here instead of
        # silently scaling/painting a value the author never saw
        # validated. Neither emits a CONF fact; each is read per layer.
        declared_marker_color(item, item.layer_name)
        declared_icon_size(item, item.layer_name)
        # Whole-layer opacity and the icon / marker face declarations ride the
        # same channel as border: the JS panel reads them straight off
        # layer.options.foliplus, so Python only shape-validates and warns once
        # at collection time. The face readers own the in-face spelling rule
        # (camel and snake both accepted, unknown sub-keys warned) in
        # foliplus._declaration.face - one normalization point, never a
        # per-reader "did you mean" branch.
        declared_opacity(item, item.layer_name)
        declared_icon(item, item.layer_name)
        declared_marker(item, item.layer_name)
        data.append(entry)

    # A folder name shared by several layers is a grouping intent, not a
    # conflict: the JS side merges same-name declarations of the same role
    # into one authorFolderId (folder = role name, one role may
    # hold many member rows). Each declaring layer simply emits the name.

    # A central folders= declaration no layer claims never reaches the
    # panel, so its folded default silently fails: warn once per miss so
    # the author can fix the name (never raise, never drop the entry).
    warn_unclaimed_folders(control.folders, claimed_folders)

    # The data keeps the declaration order: writing order is the contract
    # (CONF.data order is the only source). The overlay-first grouping is the
    # JS side's job - resolve/view.ts splits the rows into rows[role] by
    # ROLE_ORDER, so Python never re-orders here.
    payload: dict[str, object] = {"data": data}
    # `nested_labels` only appears when a container holds a declaring layer:
    # the key stays absent (the schema declares it optional) for the common
    # container-free panel, so CONF does not ship an empty mapping.
    if nested_labels:
        payload["nested_labels"] = nested_labels
    return payload
