"""Table-vs-set diff shared by the documentation and registry guards.

Both sides of a contract are hand-written in one place and derived in another:
api.rst/README list controls, component.ts lists components. The guards all
need the same two-way answer ("what is only in the table?" / "what is only in
the derived set?"), so the comparison lives here once instead of being
re-implemented as one-way membership checks.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import NamedTuple


class NameTableDiff(NamedTuple):
    """Names found on only one side of a table/set comparison."""

    table_only: list[str]
    set_only: list[str]


def diff_name_table(rows: Iterable[str], names: Iterable[str]) -> NameTableDiff:
    """Compare a name table against the canonical name set.

    Duplicates are collapsed and both results are sorted, so a guard failure
    reports a stable, actionable list. Pure function: it asserts nothing and
    knows nothing about where either side came from (callers own the
    non-empty/anti-vacuous checks).
    """
    table = set(rows)
    canonical = set(names)
    return NameTableDiff(
        table_only=sorted(table - canonical),
        set_only=sorted(canonical - table),
    )
