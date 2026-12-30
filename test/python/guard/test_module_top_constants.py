"""Guard: every module-level data assignment sits before the first function/class.

A module-level ``Assign`` / ``AnnAssign`` in ``foliplus/**/*.py`` declares a
module attribute that lives as long as the module and shapes the module's
surface. The rule is one sentence: such a declaration must appear before the
first ``def`` / ``async def`` / ``class`` in the module body, so a reader sees
the module's data up front and no constant is buried under implementation.

The one structural exception is a constant that must evaluate a symbol declared
below it at import time (a ``NamedTuple`` / dataclass factory result, a call to
a module-level function, a runtime instance). Those are allowlisted one by one
with a reason and a stale assertion. A module-level ``__all__`` placed at the
tail is also allowed with a reason, when the repo keeps it there.

The scan parses every ``.py`` under ``foliplus/`` with ``ast`` and flags any
module-level ``Assign`` / ``AnnAssign`` whose body index is after the first
function/class definition.

The allowlist below is exact: every entry names one (file, name) pair that
still genuinely sits after the first function/class. A stale entry (the
declaration moved up, was renamed or deleted) fails, so an exception is a
decision on record, not a permanent pass.
"""

from __future__ import annotations

import ast
from collections.abc import Iterator
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
SCAN_ROOT = REPO_ROOT / "foliplus"

#: Reviewed late module-level assignments, keyed by (repo-relative POSIX path,
#: name). Two kinds:
#: * Files owned by the in-flight ``refactor/py-naming-b1`` (#2634): the
#:   module-top placement for those files lands in that PR, so they are out of
#:   this PR's write scope. The stale assertion below fails once #2634 lands
#:   and removes the late declarations, forcing the allowlist to shrink.
#: * ``foliplus/_whitespace.py``: three constants that call a module-level
#:   function at import time, so they must follow the function they invoke.
ALLOWLIST: dict[tuple[str, str], str] = {
    ("foliplus/_asset.py", "_LOCALE_TABLES_SLOT"): (
        "owned by in-flight refactor/py-naming-b1 (#2634); module-top placement "
        "for this file lands there, out of this PR's write scope"
    ),
    ("foliplus/_asset.py", "_COMPONENT_TABLES_SLOT"): (
        "owned by in-flight refactor/py-naming-b1 (#2634); module-top placement "
        "for this file lands there, out of this PR's write scope"
    ),
    ("foliplus/_asset.py", "_SCHEMA_SLOT"): (
        "owned by in-flight refactor/py-naming-b1 (#2634); module-top placement "
        "for this file lands there, out of this PR's write scope"
    ),
    ("foliplus/_asset.py", "_TEMPLATE_DIR"): (
        "owned by in-flight refactor/py-naming-b1 (#2634); module-top placement "
        "for this file lands there, out of this PR's write scope"
    ),
    ("foliplus/_asset.py", "_TEMPLATE_ENV"): (
        "owned by in-flight refactor/py-naming-b1 (#2634); module-top placement "
        "for this file lands there, out of this PR's write scope"
    ),
    ("foliplus/_asset.py", "_CSS_VAR"): (
        "owned by in-flight refactor/py-naming-b1 (#2634); module-top placement "
        "for this file lands there, out of this PR's write scope"
    ),
    ("foliplus/_asset.py", "_JS_VAR"): (
        "owned by in-flight refactor/py-naming-b1 (#2634); module-top placement "
        "for this file lands there, out of this PR's write scope"
    ),
    ("foliplus/_asset.py", "_SHARED_ASSETS_NAME"): (
        "owned by in-flight refactor/py-naming-b1 (#2634); module-top placement "
        "for this file lands there, out of this PR's write scope"
    ),
    ("foliplus/_asset.py", "_FileStamp"): (
        "owned by in-flight refactor/py-naming-b1 (#2634); type-shape constant "
        "built from a module-level tuple; module-top placement lands there"
    ),
    ("foliplus/_asset.py", "_DistStamp"): (
        "owned by in-flight refactor/py-naming-b1 (#2634); type-shape constant "
        "built from a module-level tuple; module-top placement lands there"
    ),
    ("foliplus/_config_schema/arg_alias.py", "ZOOM_RANGE_ARG"): (
        "the shared zoom_range alias is annotated ZoomRange | None and must "
        "follow the ZoomRange TypedDict it references; the guard's data-before-"
        "implementation rule therefore excepts it (a constant whose position "
        "is forced by a preceding class it evaluates)"
    ),
    ("foliplus/control/LayerControl/_spec.py", "LAYER_DATA_FIELDS"): (
        "the data alias is annotated list[LayerData] and must follow the "
        "LayerData TypedDict it references (and LayerData follows FillAuthor / "
        "LabelRecord); the guard's data-before-implementation rule therefore "
        "excepts it — a constant whose position is forced by a preceding class "
        "it evaluates"
    ),
    ("foliplus/_config_schema/tag.py", "SUPPORTED_TAGS"): (
        "derived from the ShapeTag enum members and FOREIGN_TAGS, so it must "
        "follow the ShapeTag class it evaluates; the guard's data-before-"
        "implementation rule therefore excepts it (a constant whose position "
        "is forced by a preceding class it evaluates)"
    ),
    ("foliplus/_config_schema/tag.py", "SHAPE_PRIMITIVES"): (
        "derived from the ShapeTag enum members (leaf_tags()), so it must "
        "follow the ShapeTag class it evaluates; the guard's data-before-"
        "implementation rule therefore excepts it (a constant whose position "
        "is forced by a preceding class it evaluates)"
    ),
    ("foliplus/_config_schema/tag.py", "SHAPE_TAG_VALUES"): (
        "derived from the ShapeTag enum members (their values), so it must "
        "follow the ShapeTag class it evaluates; the guard's data-before-"
        "implementation rule therefore excepts it (a constant whose position "
        "is forced by a preceding class it evaluates)"
    ),
    ("foliplus/_config_schema/spec.py", "ControlSchema"): (
        "owned by in-flight refactor/py-naming-b1 (#2634); type alias "
        "(Annotated/Union), not a runtime data constant; placement lands there"
    ),
    ("foliplus/_config_schema/spec.py", "COMMON_SCHEMA"): (
        "owned by in-flight refactor/py-naming-b1 (#2634); shared spec-table "
        "constant built from helper calls; module-top placement lands there"
    ),
    ("foliplus/_config_schema/spec.py", "PRIMITIVE_TAGS"): (
        "owned by in-flight refactor/py-naming-b1 (#2634); shared spec-table "
        "constant built from helper calls; module-top placement lands there"
    ),
    ("foliplus/_config_schema/spec.py", "ARRAY_TAGS"): (
        "owned by in-flight refactor/py-naming-b1 (#2634); shared spec-table "
        "constant built from helper calls; module-top placement lands there"
    ),
    ("foliplus/_config_schema/spec.py", "DICT_TAGS"): (
        "owned by in-flight refactor/py-naming-b1 (#2634); shared spec-table "
        "constant built from helper calls; module-top placement lands there"
    ),
    ("foliplus/_config_schema/spec.py", "COMMON_PARAMS"): (
        "owned by in-flight refactor/py-naming-b1 (#2634); shared spec-table "
        "constant built from helper calls; module-top placement lands there"
    ),
    ("foliplus/_typing.py", "Zoom"): (
        "owned by in-flight refactor/py-naming-b1 (#2634); type alias, not a "
        "runtime data constant; placement lands there"
    ),
    ("foliplus/_typing.py", "PositiveInt"): (
        "owned by in-flight refactor/py-naming-b1 (#2634); type alias, not a "
        "runtime data constant; placement lands there"
    ),
    ("foliplus/_typing.py", "UnitInterval"): (
        "owned by in-flight refactor/py-naming-b1 (#2634); type alias, not a "
        "runtime data constant; placement lands there"
    ),
    ("foliplus/_typing.py", "ControlPosition"): (
        "owned by in-flight refactor/py-naming-b1 (#2634); type alias, not a "
        "runtime data constant; placement lands there"
    ),
    ("foliplus/_whitespace.py", "SHARED_WHITESPACE_CODEPOINTS"): (
        "calls the module-level function _shared_whitespace_codepoints() at "
        "import time, so the constant must follow the function it invokes"
    ),
    ("foliplus/_whitespace.py", "_SHARED_WHITESPACE_CHARS"): (
        "derived from SHARED_WHITESPACE_CODEPOINTS (a module-level call result), "
        "so it must follow the constant it derives from"
    ),
    ("foliplus/_whitespace.py", "_SHARED_WHITESPACE_RUN"): (
        "built with re.compile() from _SHARED_WHITESPACE_CHARS (a module-level "
        "call result), so it must follow the constant it derives from"
    ),
}


def _py_files() -> Iterator[Path]:
    yield from sorted(SCAN_ROOT.rglob("*.py"))


def _late_module_assignments(source: str) -> list[tuple[str, int]]:
    """(name, line) pairs of module-level data after the first function/class."""
    tree = ast.parse(source)
    first_code_index = -1
    for i, stmt in enumerate(tree.body):
        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            first_code_index = i
            break
    if first_code_index < 0:
        return []
    hits: list[tuple[str, int]] = []
    for stmt in tree.body[first_code_index + 1 :]:
        if isinstance(stmt, ast.Assign):
            for target in stmt.targets:
                name = (
                    target.id if isinstance(target, ast.Name) else ast.unparse(target)
                )
                hits.append((name, stmt.lineno))
        elif isinstance(stmt, ast.AnnAssign):
            target = stmt.target
            name = target.id if isinstance(target, ast.Name) else ast.unparse(target)
            hits.append((name, stmt.lineno))
    return hits


def _scan() -> tuple[dict[tuple[str, str], int], int]:
    """Return ({(rel_path, name): line}, total_files) of late assignments."""
    violations: dict[tuple[str, str], int] = {}
    total = 0
    for path in _py_files():
        total += 1
        source = path.read_text(encoding="utf-8")
        for name, line in _late_module_assignments(source):
            rel = path.relative_to(REPO_ROOT).as_posix()
            violations[(rel, name)] = line
    return violations, total


def test_no_module_data_after_first_function() -> None:
    """No late module-level assignment may survive; the allowlist must be exact."""
    violations, _ = _scan()
    offenders = sorted(set(violations) - set(ALLOWLIST))
    assert offenders == [], offenders
    # The allowlist may only excuse a declaration that genuinely still sits
    # after the first function/class — a stale entry means it moved up and the
    # exception must be deleted.
    stale = sorted(set(ALLOWLIST) - set(violations))
    assert stale == [], f"stale allowlist entries (no longer late): {stale}"
    for rel_name in ALLOWLIST:
        assert violations.get(rel_name), f"{rel_name} allowlisted but not late"
        assert ALLOWLIST[rel_name].strip(), f"{rel_name} allowlisted without a reason"


def test_scan_reads_real_files() -> None:
    """The scan must cover the tree, or an empty violation list proves nothing."""
    _, total = _scan()
    assert total >= 20, f"expected a real scan of foliplus .py files, got {total}"


def test_red_injection_caught() -> None:
    """RED: a module-level constant after a def must be flagged.

    The scanner runs over a real source file's text with one late constant
    injected in memory (nothing is written to disk), so the RED evidence is
    against the actual tree, not a synthetic shape. Removing the injection
    must make the file clean again.
    """
    real = next(path for path in _py_files() if path.name == "_whitespace.py")
    source = real.read_text(encoding="utf-8")
    injected = source.replace(
        "def fold_shared_whitespace(value: str) -> str:\n",
        "_INJECTED_LATE = 1\n\n\ndef fold_shared_whitespace(value: str) -> str:\n",
        1,
    )
    assert injected != source
    hits = _late_module_assignments(injected)
    assert any(name == "_INJECTED_LATE" for name, _ in hits), (
        "injected late constant not detected (RED)"
    )


def test_red_legal_top_is_clean() -> None:
    """A module-level constant before the first function is never a violation."""
    source = (
        "from __future__ import annotations\n"
        "import os\n"
        "VERSION = 2\n"
        "TABLE = {'a': 1}\n"
        "\n"
        "def helper() -> int:\n"
        "    return VERSION\n"
    )
    assert _late_module_assignments(source) == []
