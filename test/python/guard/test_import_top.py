"""Guard: every Python import sits at module top level — never inside a function.

A function-level ``import`` / ``from ... import`` runs at call time, not at
collection/import time, so a reader scanning the top of a module sees a partial
dependency contract and an optional dependency hides behind a call site. The
user directive is "全仓所有 import 都提到顶部": the import order becomes the
module's one dependency contract.

The scan parses every ``.py`` under ``foliplus/``, ``script/`` and
``test/python/`` with ``ast`` and flags any ``Import`` / ``ImportFrom`` whose
enclosing scope is a ``FunctionDef`` or ``AsyncFunctionDef`` (methods count;
module-level ``if TYPE_CHECKING:`` blocks and module-level
``try: import x except ImportError:`` do not).

One documented exception (``ALLOWLIST``): ``script/check/smoke_wheel.py`` must
keep ``import folium`` / ``import foliplus`` inside ``main()`` because
``test_smoke_wheel.py`` loads the module without pulling in the heavy stack
(numpy/pandas/branca) and stubs ``sys.modules`` for the call only — hoisting
the import would make the test stub ineffective and defeat the source-checkout
detection. That exception is exactly one file and the reason is real (see
``test/python/script/check/test_smoke_wheel.py`` docstring).
"""

from __future__ import annotations

import ast
from collections.abc import Iterator
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
SCAN_ROOTS = (
    REPO_ROOT / "foliplus",
    REPO_ROOT / "script",
    REPO_ROOT / "test" / "python",
)

#: Documented exceptions, keyed by repo-relative POSIX path. Two kinds:
#: * Files whose function-level imports are hoisted in the parallel #2634 PR
#:   (out of this PR's write scope) — these are a burn-down allowance: the
#:   stale assertion below fails once #2634 lands and removes them.
#: * `script/check/smoke_wheel.py`, the one structural exception (see the
#:   module docstring): the test isolation design forbids a top-level import.
ALLOWLIST = {
    "foliplus/_config_schema/export.py": "function imports hoisted in #2634",
    "foliplus/_folium_tree.py": "function imports hoisted in #2634",
    "script/check/smoke_wheel.py": (
        "test_smoke_wheel.py loads the module without the heavy stack and stubs "
        "sys.modules for main() only; hoisting folium/foliplus would make the "
        "stub ineffective and defeat the source-checkout detection."
    ),
    "test/python/BaseControl/test_rendering.py": "function imports hoisted in #2634",
    "test/python/_config_schema/test_derive.py": "function imports hoisted in #2634",
    "test/python/_config_schema/test_export.py": "function imports hoisted in #2634",
    "test/python/_config_schema/test_spec.py": "function imports hoisted in #2634",
    "test/python/_declaration/test_paint.py": "function imports hoisted in #2634",
    "test/python/control/ExportControl/helper.py": "function imports hoisted in #2634",
    "test/python/control/HeatmapControl/test_filter.py": (
        "function imports hoisted in #2634"
    ),
    "test/python/control/LayerControl/shell/test_quickstart_browser.py": (
        "function imports hoisted in #2634"
    ),
    "test/python/control/LayerControl/test__collect.py": "function imports hoisted in #2634",
    "test/python/control/LayerControl/test__layer.py": "function imports hoisted in #2634",
    "test/python/guard/test_package_export.py": "function imports hoisted in #2634",
    "test/python/script/build/test_asset.py": "function imports hoisted in #2634",
}


def _py_files() -> Iterator[Path]:
    for root in SCAN_ROOTS:
        yield from sorted(root.rglob("*.py"))


def _parents(tree: ast.AST) -> dict[ast.AST, ast.AST]:
    """Child -> parent map so a node's enclosing scope is walkable."""
    parents: dict[ast.AST, ast.AST] = {}
    for parent in ast.walk(tree):
        for child in ast.iter_child_nodes(parent):
            parents[child] = parent
    return parents


def _func_import_lines(source: str) -> list[int]:
    """Line numbers of imports nested inside a FunctionDef/AsyncFunctionDef."""
    tree = ast.parse(source)
    parents = _parents(tree)
    hits: list[int] = []
    for node in ast.walk(tree):
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            cur = parents.get(node)
            while cur is not None:
                if isinstance(cur, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    hits.append(node.lineno)
                    break
                cur = parents.get(cur)
    return sorted(hits)


def _scan() -> tuple[dict[str, list[int]], int]:
    """Return ({rel_path: [lines]}, total_files) of function-level imports."""
    violations: dict[str, list[int]] = {}
    total = 0
    for path in _py_files():
        total += 1
        source = path.read_text(encoding="utf-8")
        lines = _func_import_lines(source)
        if lines:
            rel = path.relative_to(REPO_ROOT).as_posix()
            violations[rel] = lines
    return violations, total


def test_no_import_inside_a_function() -> None:
    """No function-level import may survive; the allowlist must be exact."""
    violations, _ = _scan()
    offenders = sorted(set(violations) - set(ALLOWLIST))
    assert offenders == [], offenders
    # The allowlist may only excuse a file that genuinely still carries a
    # function-level import — a stale entry means the file was fixed and the
    # exception must be deleted.
    stale = sorted(set(ALLOWLIST) - set(violations))
    assert stale == [], f"stale allowlist entries (file no longer violates): {stale}"
    # Every allowlisted file must still actually violate, or it is dead weight.
    for rel in ALLOWLIST:
        assert violations.get(rel), f"{rel} allowlisted but has no function import"


def test_scan_reads_real_files() -> None:
    """The scan must cover the tree, or an empty violation list proves nothing."""
    _, total = _scan()
    assert total >= 200, f"expected a real scan of .py files, got {total}"


def test_red_injection_caught() -> None:
    """RED: a function-level import must be flagged, even in a real module.

    The scanner runs over a real source file's text with one function-level
    ``import`` injected (in memory — nothing is written to disk), so the RED
    evidence is against the actual tree, not a synthetic shape. Removing the
    injection must make the file clean again.
    """
    real = next(path for path in _py_files() if path.name == "test_import_top.py")
    source = real.read_text(encoding="utf-8")
    injected = source.replace(
        "def test_scan_reads_real_files() -> None:\n",
        "def test_scan_reads_real_files() -> None:\n    import json\n",
        1,
    )
    assert injected != source
    assert _func_import_lines(injected), "injected function import not detected (RED)"
    assert _func_import_lines(source) == [], "clean source must have no function import"


def test_red_module_level_import_is_clean() -> None:
    """A module-level import (even under a block) is never a violation."""
    source = (
        "import os\n"
        "if TYPE_CHECKING:\n"
        "    from typing import Any\n"
        "try:\n"
        "    import psutil\n"
        "except ImportError:\n"
        "    psutil = None\n"
        "def f():\n"
        "    return os\n"
    )
    assert _func_import_lines(source) == []
