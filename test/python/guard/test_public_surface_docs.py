"""Guard: every public identifier the docs name still exists.

A symbol can be retired or renamed while the Unreleased CHANGELOG and the guide
prose still advertise it - `core.layer.readLayerPaint` did. The existing guards
cover the guide's member table against the interface, but nothing reads the
prose or the CHANGELOG. This guard reuses DEB's one LayerAPI member extraction
(:func:`collect_public_surface`) and scans only:

* the CHANGELOG **Unreleased** section - released notes are history and must
  never be rewritten; and
* ``doc/source/guide/*.md``.

Every ``LayerAPI.<name>`` must be a member of the interface and every
``core.layer.<name>`` must be an export of ``core/layer``. A line-level
allowlist keys an exact ``(path, stripped line)`` with a reason and asserts the
line still exists, so an allowance cannot outlive what it excused.
"""

from __future__ import annotations

import re
import runpy
from collections.abc import Iterable, Sequence
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
CHANGELOG = "CHANGELOG.md"
GUIDE_DIR = "doc/source/guide"
CORE_LAYER = "foliplus/js/core/layer"

# The check script is not an installed package (no __init__.py chain), so load
# it by path like test/python/script/check/test_dead_barrel_export.py does.
_DEAD_BARREL = runpy.run_path(str(ROOT / "script" / "check" / "dead_barrel_export.py"))
collect_public_surface = _DEAD_BARREL["collect_public_surface"]
parse_file = _DEAD_BARREL["parse_file"]

TOKEN_RE = re.compile(r"\b(LayerAPI|core\.layer)\.([A-Za-z_$][\w$]*)")
UNRELEASED_RE = re.compile(r"^## \[Unreleased\]")
RELEASE_HEADING_RE = re.compile(r"^## \[")
Line = tuple[int, str]

# Reviewed allowances: (relative path, exact stripped line) -> why.
# Empty today: the one historical claim (`LayerAPI.setVisible`) lives in a
# released section, which is never scanned. A key that no longer matches a line
# is a failure, never a silent no-op.
ALLOWED: dict[tuple[str, str], str] = {}


def unreleased_lines(text: str) -> list[Line]:
    """The CHANGELOG Unreleased body as (1-based line number, line).

    Empty means the section is absent or empty; the caller fails closed.
    """
    lines = text.splitlines()
    start = next((i for i, line in enumerate(lines) if UNRELEASED_RE.match(line)), None)
    if start is None:
        return []
    end = next(
        (j for j in range(start + 1, len(lines)) if RELEASE_HEADING_RE.match(lines[j])),
        len(lines),
    )
    return list(enumerate(lines[start + 1 : end], start + 2))


def core_layer_exports(root: Path) -> set[str]:
    """Every name the ``core/layer`` barrel namespace can expose."""
    names: set[str] = set()
    pending = sorted((root / CORE_LAYER).rglob("*.ts"))
    seen: set[Path] = set()
    while pending:
        path = pending.pop()
        if path in seen:
            continue
        seen.add(path)
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        analysis = parse_file(str(path), text, str(root))
        names |= set(analysis.exports)
        names |= set(analysis.named_re_exports)
        # A star re-export outside the directory would otherwise lose names;
        # relative targets are already covered by the union over every file.
        for source in analysis.star_re_exports:
            if not source.startswith("."):
                continue
            target = (path.parent / source).resolve()
            if target.suffix == ".js":
                target = target.with_suffix(".ts")
            if target.is_file():
                pending.append(target)
    return names


def token_problems(
    lines: Iterable[Line],
    path: str,
    members: set[str],
    core_exports: set[str],
    allowed: dict[tuple[str, str], str] | None = None,
) -> list[str]:
    """Stale public identifiers, one problem per token, with real line numbers."""
    allowed = ALLOWED if allowed is None else allowed
    problems: list[str] = []
    for lineno, line in lines:
        for match in TOKEN_RE.finditer(line):
            namespace, name = match.groups()
            if (path, line.strip()) in allowed:
                continue
            known = members if namespace == "LayerAPI" else core_exports
            if name not in known:
                problems.append(
                    f"{path}:{lineno}: {namespace}.{name} is not a known symbol"
                )
    return problems


def stale_allowlist(
    scanned: dict[str, list[Line]], allowed: dict[tuple[str, str], str] | None = None
) -> list[str]:
    """Allowlist keys that no longer match an exact scanned line."""
    allowed = ALLOWED if allowed is None else allowed
    problems: list[str] = []
    for path, key in allowed:
        actual = {line.strip() for _, line in scanned.get(path, [])}
        if key not in actual:
            problems.append(f"{path}: stale allowlist entry: {key}")
    return problems


def precondition_problems(
    members: set[str],
    core_exports: set[str],
    unreleased: Sequence[Line],
    guide_count: int,
) -> list[str]:
    """Anti-vacuous gates: a moved interface or an empty scan must fail loudly."""
    problems: list[str] = []
    if not members:
        problems.append(f"{CORE_LAYER}: no LayerAPI members found")
    if not core_exports:
        problems.append(f"{CORE_LAYER}: no exports found")
    if not unreleased:
        problems.append(f"{CHANGELOG}: no Unreleased section")
    if guide_count == 0:
        problems.append(f"{GUIDE_DIR}: no guide pages found")
    return problems


def scan_problems(root: Path = ROOT) -> list[str]:
    """The full guard over a checkout."""
    members = collect_public_surface(str(root))
    core_exports = core_layer_exports(root)
    changelog = (root / CHANGELOG).read_text(encoding="utf-8")
    unreleased = unreleased_lines(changelog)
    scanned: dict[str, list[Line]] = {CHANGELOG: unreleased}
    for page in sorted((root / GUIDE_DIR).glob("*.md")):
        rel = f"{GUIDE_DIR}/{page.name}"
        scanned[rel] = list(enumerate(page.read_text(encoding="utf-8").splitlines(), 1))

    problems = precondition_problems(
        members, core_exports, unreleased, len(scanned) - 1
    )
    for path, lines in scanned.items():
        problems.extend(token_problems(lines, path, members, core_exports))
    problems.extend(stale_allowlist(scanned))
    return problems


# --- tests -----------------------------------------------------------------


def test_flags_an_unknown_layerapi_member() -> None:
    problems = token_problems(
        [(1, "`LayerAPI.ghost(id)`")], "x.md", {"getStyle"}, {"read"}
    )
    assert problems == ["x.md:1: LayerAPI.ghost is not a known symbol"]


def test_flags_an_unknown_core_layer_export() -> None:
    problems = token_problems(
        [(1, "`core.layer.ghost`")], "x.md", {"getStyle"}, {"read"}
    )
    assert problems == ["x.md:1: core.layer.ghost is not a known symbol"]


def test_released_section_is_not_scanned() -> None:
    text = "## [Unreleased]\n- fine\n## [0.4.0]\n- `LayerAPI.setVisible` was removed\n"
    assert [line for _, line in unreleased_lines(text)] == ["- fine"]


def test_nested_capability_access_checks_the_first_segment_only() -> None:
    lines = [(1, "`LayerAPI.capabilities.events`")]
    assert token_problems(lines, "x.md", {"capabilities"}, set()) == []


def test_a_module_path_is_not_a_token() -> None:
    assert (
        token_problems([(1, "see core/layer/registry.ts")], "x.md", set(), set()) == []
    )


def test_allowlist_matches_an_exact_line() -> None:
    allowed = {("x.md", "`LayerAPI.ghost` is historical"): "released note"}
    lines = [(1, "`LayerAPI.ghost` is historical")]
    assert token_problems(lines, "x.md", set(), set(), allowed) == []


def test_allowlist_that_no_longer_matches_is_stale() -> None:
    allowed = {("x.md", "`LayerAPI.ghost` is historical"): "released note"}
    scanned = {"x.md": [(1, "rewritten")]}
    assert stale_allowlist(scanned, allowed) == [
        "x.md: stale allowlist entry: `LayerAPI.ghost` is historical"
    ]


def test_missing_unreleased_section_is_a_problem() -> None:
    assert unreleased_lines("## [0.4.0]\n- old") == []
    assert precondition_problems({"getStyle"}, {"read"}, [], 1) == [
        "CHANGELOG.md: no Unreleased section"
    ]


def test_empty_member_set_is_rejected() -> None:
    problems = precondition_problems(set(), set(), [(2, "- x")], 0)
    assert "foliplus/js/core/layer: no LayerAPI members found" in problems
    assert "foliplus/js/core/layer: no exports found" in problems
    assert "doc/source/guide: no guide pages found" in problems


def test_real_tree_is_clean() -> None:
    # End to end: the checked-out tree names only symbols that exist.
    assert scan_problems() == []
