"""Unit tests for the shared name-table diff used by registry guards."""

from __future__ import annotations

from kit.name_table import NameTableDiff, diff_name_table


def test_empty_sides_have_no_diff():
    """Two empty sides differ in nothing.

    The assertion that both sides are non-empty lives in the guard layer that
    feeds this diff: an empty table would be a silent no-op there, so this
    unit test pins the empty-vs-empty case and the guard pins that its
    inputs are not empty.
    """
    assert diff_name_table([], []) == NameTableDiff(table_only=[], set_only=[])


def test_table_only_names_are_reported():
    diff = diff_name_table(["GhostControl", "LayerControl"], ["LayerControl"])
    assert diff.table_only == ["GhostControl"]
    assert diff.set_only == []


def test_set_only_names_are_reported():
    diff = diff_name_table(["LayerControl"], ["LayerControl", "NewControl"])
    assert diff.table_only == []
    assert diff.set_only == ["NewControl"]


def test_duplicates_are_collapsed_and_output_is_sorted():
    diff = diff_name_table(["B", "A", "B"], ["C", "A", "C"])
    assert diff.table_only == ["B"]
    assert diff.set_only == ["C"]


def test_both_sides_can_differ_at_once():
    diff = diff_name_table(["Ghost"], ["Missing"])
    assert diff == NameTableDiff(table_only=["Ghost"], set_only=["Missing"])
