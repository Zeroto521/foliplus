"""Tests for foliplus._folium_tree — the single folium/branca tree reader."""

from __future__ import annotations

import folium
from branca.colormap import LinearColormap
from branca.element import Element, Figure
from folium.map import FeatureGroup

import foliplus
from foliplus._folium_tree import (
    ancestor_colormaps,
    children_of,
    figure_controls,
    header_child_names,
    header_children,
    named_child_keys,
    parent_of,
)


class _NoTable:
    """A stand-in with no child table (a raw JS element child)."""


class _BrokenTable:
    """A stand-in whose ``_children`` is not a mapping at all."""

    _children = "not-a-mapping"  # type: ignore[assignment]


class TestChildrenOf:
    def test_direct_children_in_insertion_order(self):
        parent = Element("p")
        first = Element("1")
        second = Element("2")
        parent.add_child(first, name="first")
        parent.add_child(second, name="second")
        assert children_of(parent) == (first, second)

    def test_a_node_without_a_child_table_yields_nothing(self):
        assert children_of(_NoTable()) == ()

    def test_a_non_mapping_child_table_yields_nothing(self):
        assert children_of(_BrokenTable()) == ()

    def test_named_keys_match_the_child_names(self):
        parent = Element("p")
        parent.add_child(Element("1"), name="alpha")
        parent.add_child(Element("2"), name="beta", index=0)
        assert named_child_keys(parent) == frozenset({"alpha", "beta"})
        assert named_child_keys(_NoTable()) == frozenset()


class TestParentOf:
    def test_parent_round_trips_through_add_child(self):
        parent = Element("p")
        child = Element("c")
        parent.add_child(child)
        assert parent_of(child) is parent

    def test_the_root_has_no_parent(self):
        assert parent_of(Element("root")) is None
        assert parent_of(_NoTable()) is None


class TestHeaderReads:
    def test_header_children_and_names_track_add_child(self):
        figure = Figure()
        added = Element("x")
        figure.header.add_child(added, name="mine")
        assert added in header_children(figure)
        assert "mine" in header_child_names(figure)


class TestFigureControls:
    def test_every_control_under_the_figure_is_found_once(self):
        page = folium.Map(location=[0, 0])
        direct = foliplus.LocateControl()
        direct.add_to(page)
        wrapped = foliplus.ScaleControl()
        group = FeatureGroup(name="g")
        group.add_to(page)
        wrapped.add_to(group)
        found = figure_controls(page.get_root())
        assert set(found) == {direct, wrapped}

    def test_a_figure_without_controls_yields_empty(self):
        page = folium.Map(location=[0, 0])
        assert figure_controls(page.get_root()) == ()


class TestAncestorColormaps:
    def test_a_scale_on_the_map_is_reached_from_a_grouped_control(self):
        page = folium.Map(location=[0, 0])
        scale = LinearColormap(colors=["#000000", "#ffffff"], vmin=0, vmax=1)
        scale.add_to(page)
        group = FeatureGroup(name="g")
        group.add_to(page)
        control = foliplus.LayerControl()
        control.add_to(group)
        assert ancestor_colormaps(control) == [scale]

    def test_no_scale_on_the_chain_yields_empty(self):
        page = folium.Map(location=[0, 0])
        control = foliplus.LayerControl()
        control.add_to(page)
        assert ancestor_colormaps(control) == []

    def test_a_parent_cycle_terminates(self):
        first = Element("1")
        second = Element("2")
        first.add_child(second)
        second.add_child(first)
        assert ancestor_colormaps(first) == []
