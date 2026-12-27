"""Guard: a Python docstring or comment may only name symbols that exist.

Docstrings ship as the published API reference and as the first thing a
maintainer reads before touching a module, so a reference to a symbol that was
renamed or retired sends both audiences to nothing. ``foliplus._config_schema
.SCHEMAS`` outlived the schema table it named: the schema is now reflected per
class by ``derive_schema``, and nothing failed while the docstring kept
pointing at the removed table.

The scan reads every docstring (``ast.get_docstring``) and every ``#`` comment
line under ``foliplus/``, then resolves each ``foliplus.<name>...`` token
through ``importlib``. A token that belongs to the JS runtime rather than to the
Python package cannot resolve here, so it is allowlisted by exact token with a
reason; the allowlist asserts every entry is still referenced, so an allowance
cannot outlive what it excused.
"""

from __future__ import annotations

import ast
import importlib
import re
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import foliplus

#: A dotted Python reference, the only shape this guard resolves.
REFERENCE = re.compile(r"foliplus(?:\.\w+)+")

#: Names owned by the JS runtime (``window.foliplus.*``) rather than by the
#: Python package, so ``importlib`` cannot resolve them.
JS_RUNTIME = {
    "foliplus.componentTables": "JS global injected once per map",
    "foliplus.localeTables": "JS global holding the built-in locale tables",
    "foliplus.contractFingerprint": "JS global carrying the CONFIG fingerprint",
}


def _docstrings(package: Path) -> Iterator[tuple[Path, int, str]]:
    for path in sorted(package.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(
                node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)
            ):
                doc = ast.get_docstring(node)
                if doc:
                    yield path, getattr(node, "lineno", 1), doc


def _comment_lines(package: Path) -> Iterator[tuple[Path, int, str]]:
    for path in sorted(package.rglob("*.py")):
        for lineno, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            stripped = line.lstrip()
            if stripped.startswith("#"):
                yield path, lineno, stripped


def _resolves(token: str) -> bool:
    parts = token.split(".")
    obj: Any = importlib.import_module(parts[0])
    for part in parts[1:]:
        if hasattr(obj, part):
            obj = getattr(obj, part)
            continue
        try:
            obj = importlib.import_module(f"{obj.__name__}.{part}")
        except ImportError:
            return False
    return True


def _scan() -> tuple[dict[str, list[str]], list[str]]:
    package = Path(foliplus.__file__).parent
    seen: dict[str, list[str]] = {}
    sources = list(_docstrings(package)) + list(_comment_lines(package))
    for path, lineno, text in sources:
        for token in REFERENCE.findall(text):
            seen.setdefault(token, []).append(
                f"{path.relative_to(package.parent)}:{lineno}"
            )
    offenders = sorted(
        token for token in seen if token not in JS_RUNTIME and not _resolves(token)
    )
    return seen, offenders


def test_every_reference_resolves() -> None:
    """A ``foliplus.*`` name in prose must name something that exists."""
    seen, offenders = _scan()
    assert offenders == [], offenders
    # The scan must have read real prose, or an empty offender list proves nothing.
    assert len(seen) >= 10, sorted(seen)


def test_the_js_allowlist_is_still_referenced() -> None:
    """Every allowlisted name must still be named somewhere, or it is stale."""
    seen, _ = _scan()
    stale = sorted(token for token in JS_RUNTIME if token not in seen)
    assert stale == [], stale
