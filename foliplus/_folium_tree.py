"""foliplus/_folium_tree.py — the single read point for folium/branca trees.

branca's ``Element`` exposes no public child enumeration or parent
lookup: ``_children`` (an insertion-ordered name -> child mapping) and
``_parent`` are private, while the write side (``add_child`` /
``add_to``) is public. Every read of that private surface in foliplus
goes through this module, so a folium/branca shape change is fixed in
one place instead of at each call site. Business code imports only the
typed narrow helpers below; there is deliberately no generic
``getattr(obj, "_x")`` escape hatch.

Degradation is part of the contract and matches the call sites this
module absorbed: a node with no child table (a non-Element child such
as a raw JavaScript element) yields empty results, and a parent walk
ends at the root with ``None``.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from branca.colormap import LinearColormap, StepColormap
from branca.element import Element, Figure

if TYPE_CHECKING:
    from foliplus.BaseControl import BaseControl


def _child_table(node: object) -> dict[str, Any]:
    """The node's private child table, or an empty mapping when absent."""
    table = getattr(node, "_children", None)
    return table if isinstance(table, dict) else {}


def children_of(node: object) -> tuple[Element, ...]:
    """The node's direct children in insertion order (empty when none)."""
    return tuple(_child_table(node).values())


def named_child_keys(node: object) -> frozenset[str]:
    """The node's direct-child names (empty when the node has no table)."""
    return frozenset(_child_table(node))


def header_children(figure: Figure) -> tuple[Element, ...]:
    """The figure header's direct children (shared-asset dedupe use)."""
    return children_of(figure.header)


def header_child_names(figure: Figure) -> frozenset[str]:
    """The figure header's direct-child names (collision suffix use)."""
    return named_child_keys(figure.header)


def parent_of(node: object) -> Element | None:
    """The node's branca parent, or ``None`` at/above the root."""
    parent = getattr(node, "_parent", None)
    return parent if isinstance(parent, Element) else None


def figure_controls(figure: Figure) -> tuple[BaseControl, ...]:
    """Every ``BaseControl`` anywhere under a figure, nested included.

    Moved verbatim from ``BaseControl._figure_controls``: one walk
    serves the component set and the locale decision, so the two can
    never disagree about which controls a page has.
    """
    from foliplus.BaseControl import BaseControl

    controls: list[BaseControl] = []
    stack: list[object] = list(children_of(figure))
    while stack:
        child = stack.pop()
        if isinstance(child, BaseControl):
            controls.append(child)
        stack.extend(children_of(child))
    return tuple(controls)


def ancestor_colormaps(node: object) -> list[Any]:
    """The branca scales mounted on ``node``'s ancestor chain.

    Moved verbatim from ``map_colormaps``: the walk starts at the node
    and follows the parent chain upwards (cycle-guarded), so a control
    attached to a group still reaches the map's scales.
    """
    colormaps: list[Any] = []
    visited: set[int] = set()
    current: object = node
    while current is not None and id(current) not in visited:
        visited.add(id(current))
        colormaps.extend(
            child
            for child in children_of(current)
            if isinstance(child, (LinearColormap, StepColormap))
        )
        current = parent_of(current)
    return colormaps
