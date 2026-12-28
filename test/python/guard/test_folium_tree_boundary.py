"""The folium/branca private tree surface has exactly one read point.

branca's ``Element`` exposes ``add_child``/``add_to`` publicly but keeps
``_children`` and ``_parent`` private, so production reads of the tree
shape must go through ``foliplus._folium_tree``. This guard scans the
production Python tree for dot and string-form reaches at those two
fields and allows only that module — the Python counterpart of the JS
``leafletAdapter`` guard. Test files are not intercepted: contract
tests (for example ``test/python/base_control/test_rendering.py`` pinning
the header table) read the real folium tree on purpose and are the loud
failure the adapter relies on when folium changes shape.
"""

from __future__ import annotations

import ast
import re
from pathlib import Path

import pytest

_REPO_ROOT = Path(__file__).resolve().parents[3]
_PRODUCTION_ROOT = _REPO_ROOT / "foliplus"
_ALLOWLIST = {(_PRODUCTION_ROOT / "_folium_tree.py").resolve()}
_PRIVATE_FIELDS = ("_children", "_parent")

_ACCESSOR_RE = re.compile(
    r"\b(?:getattr|setattr|hasattr)\s*\([^,]+,\s*['\"](_children|_parent)['\"]"
)
_DOT_RE_CACHE: dict[str, re.Pattern[str]] = {}


def _dot_pattern(field: str) -> re.Pattern[str]:
    pattern = _DOT_RE_CACHE.get(field)
    if pattern is None:
        pattern = re.compile(rf"\.{re.escape(field)}\b")
        _DOT_RE_CACHE[field] = pattern
    return pattern


def _code_lines(source: str) -> list[str]:
    """Source lines with comments and docstrings blanked out.

    A reach mentioned in prose (for example a docstring saying the walk
    follows ``_parent``) is documentation, not an access; stripping it
    keeps the guard about code while still catching real accesses.
    """
    try:
        tree = ast.parse(source)
    except SyntaxError:
        return source.splitlines()
    spans: list[tuple[int, int, int, int]] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant):
            if isinstance(node.value.value, str):
                spans.append(
                    (
                        node.value.lineno,
                        node.value.col_offset,
                        node.value.end_lineno or node.value.lineno,
                        node.value.end_col_offset or node.value.col_offset,
                    )
                )
    lines = source.splitlines()
    for start, col, end, end_col in spans:
        if start == end:
            line = lines[start - 1]
            lines[start - 1] = line[:col] + " " * (end_col - col) + line[end_col:]
        else:
            first = lines[start - 1]
            lines[start - 1] = first[:col] + " " * (len(first) - col)
            for middle in range(start, end - 1):
                lines[middle] = " " * len(lines[middle])
            last = lines[end - 1]
            lines[end - 1] = " " * end_col + last[end_col:]
    stripped: list[str] = []
    for line in lines:
        hash_at = line.find("#")
        stripped.append(line[:hash_at] if hash_at >= 0 else line)
    return stripped


def find_reaches(source: str) -> list[tuple[int, str]]:
    """Every private-tree reach in ``source`` as (1-based line, field)."""
    hits: list[tuple[int, str]] = []
    for lineno, line in enumerate(_code_lines(source), start=1):
        accessor = _ACCESSOR_RE.search(line)
        for field in _PRIVATE_FIELDS:
            # A string-form reach is one hit for its named field: counting
            # the other field too would double-report a single reach.
            if accessor is not None:
                if accessor.group(1) == field:
                    hits.append((lineno, field))
            elif _dot_pattern(field).search(line):
                hits.append((lineno, field))
    return hits


def _production_files() -> list[Path]:
    return sorted(_PRODUCTION_ROOT.rglob("*.py"))


class TestFoliumTreeBoundary:
    """No production reach at the private tree surface outside the adapter."""

    def test_only_the_adapter_reads_the_private_tree_surface(self):
        offenders: list[str] = []
        scanned = 0
        for path in _production_files():
            scanned += 1
            if path.resolve() in _ALLOWLIST:
                continue
            for lineno, field in find_reaches(path.read_text(encoding="utf-8")):
                rel = path.relative_to(_REPO_ROOT).as_posix()
                offenders.append(f"{rel}:{lineno} reaches {field}")
        assert scanned > 0, "guard scanned no production files (vacuous)"
        assert offenders == []

    def test_the_allowlisted_adapter_genuinely_reads_both_fields(self):
        """Anti-vacuous: the single allowed file must actually be the reader."""
        adapter = next(iter(_ALLOWLIST))
        fields = {
            field for _, field in find_reaches(adapter.read_text(encoding="utf-8"))
        }
        assert fields == {"_children", "_parent"}

    @pytest.mark.parametrize(
        ("source", "field"),
        [
            ("value = node._children.values()\n", "_children"),
            ("parent = node._parent\n", "_parent"),
            ('kids = getattr(node, "_children", {})\n', "_children"),
            ('parent = getattr(node, "_parent", None)\n', "_parent"),
            ('setattr(node, "_parent", other)\n', "_parent"),
        ],
    )
    def test_injected_reaches_are_caught(self, source, field):
        """RED injection: each reach shape must be reported."""
        assert find_reaches(source) == [(1, field)]

    def test_prose_mentions_are_not_reaches(self):
        """Docstring/comment mentions of the fields stay legal for callers."""
        source = '"""The walk follows _parent upwards."""\n# reads _children\nx = 1\n'
        assert find_reaches(source) == []

    def test_the_pre_adapter_call_sites_would_have_been_caught(self):
        """The old shapes at the three migrated files are exactly what trips it."""
        old_shapes = [
            "for child in figure.header._children.values():\n",
            "while name in figure.header._children:\n",
            'stack.extend(getattr(child, "_children", {}).values())\n',
            "candidates = [*control._children.values()]\n",
            "parent = control._parent\n",
            'children = getattr(node, "_children", None)\n',
            'node = getattr(node, "_parent", None)\n',
        ]
        for shape in old_shapes:
            assert find_reaches(shape), f"guard misses pre-adapter shape: {shape!r}"
