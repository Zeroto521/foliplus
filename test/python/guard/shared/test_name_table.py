"""Unit tests for the shared name-table diff used by registry guards."""

from __future__ import annotations

from shared.name_table import NameTableDiff, diff_name_table


def test_empty_sides_have_no_diff():
    assert diff_name_table([], []) == NameTableDiff(tableOnly=[], setOnly=[])


def test_table_only_names_are_reported():
    diff = diff_name_table(["GhostControl", "LayerControl"], ["LayerControl"])
    assert diff.tableOnly == ["GhostControl"]
    assert diff.setOnly == []


def test_set_only_names_are_reported():
    diff = diff_name_table(["LayerControl"], ["LayerControl", "NewControl"])
    assert diff.tableOnly == []
    assert diff.setOnly == ["NewControl"]


def test_duplicates_are_collapsed_and_output_is_sorted():
    diff = diff_name_table(["B", "A", "B"], ["C", "A", "C"])
    assert diff.tableOnly == ["B"]
    assert diff.setOnly == ["C"]


def test_both_sides_can_differ_at_once():
    diff = diff_name_table(["Ghost"], ["Missing"])
    assert diff == NameTableDiff(tableOnly=["Ghost"], setOnly=["Missing"])
