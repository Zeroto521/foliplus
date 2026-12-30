"""Guard: the layer-role words are spelled from LayerRole, never a bare string.

The overlay/base grouping is ONE word (``LayerRole``, mirrored by JS
``core/layer/role.ts``). A bare ``"overlay"``/``"base"`` string constant in a
production module is a second spelling of the role vocabulary that can drift:
``_role.py`` reads folium's native ``overlay`` attribute by name, so the
attribute name must come from ``LayerRole.OVERLAY`` (the same word, single
source) rather than a literal.

This guard scans every ``.py`` under ``foliplus/`` with ``ast`` and flags any
string constant equal to ``"overlay"`` or ``"base"``. Docstrings are naturally
excluded (a docstring is one larger constant, never exactly the role word), and
comments are not in the AST.

The ``ALLOWLIST`` holds the documented exceptions, each with a real reason:

* ``_role.py`` — the vocabulary definition itself (``BASE = "base"`` /
  ``OVERLAY = "overlay"``): the enum members ARE the words, so they must stay
  string literals;
* ``_validate.py`` — ``getattr(rule, "base", None)``: the validation rule's
  native attribute name ``base``, which is not a layer-role word.
"""

from __future__ import annotations

import ast
from collections.abc import Iterator
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
SCAN_ROOT = REPO_ROOT / "foliplus"

ROLE_WORDS = frozenset({"overlay", "base"})

#: (repo-relative path, lineno, value) -> reason. A pinned entry must match the
#: current scan exactly; a stale entry (the literal moved, was converted to the
#: enum, or the file changed) fails the stale assertion and forces a re-derivation.
ALLOWLIST: dict[tuple[str, int, str], str] = {
    (
        "foliplus/control/LayerControl/_role.py",
        38,
        "base",
    ): "the LayerRole vocabulary definition (BASE = 'base'); the enum member IS the word",
    (
        "foliplus/control/LayerControl/_role.py",
        39,
        "overlay",
    ): "the LayerRole vocabulary definition (OVERLAY = 'overlay'); the enum member IS the word",
    (
        "foliplus/_validate.py",
        148,
        "base",
    ): "the validation rule's native attribute name 'base' (getattr(rule, 'base', None)); "
    "not a layer-role word",
}


def _py_files() -> Iterator[Path]:
    yield from sorted(SCAN_ROOT.rglob("*.py"))


def _role_literals(source: str) -> list[tuple[int, str]]:
    """(lineno, value) for every bare role-word string constant in one source."""
    tree = ast.parse(source)
    hits: list[tuple[int, str]] = []
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Constant)
            and isinstance(node.value, str)
            and node.value in ROLE_WORDS
        ):
            hits.append((node.lineno, node.value))
    return hits


def _scan() -> tuple[dict[str, list[tuple[int, str]]], int]:
    """({rel_path: [(lineno, value)]}, total_files)."""
    violations: dict[str, list[tuple[int, str]]] = {}
    total = 0
    for path in _py_files():
        total += 1
        source = path.read_text(encoding="utf-8")
        hits = _role_literals(source)
        if hits:
            rel = path.relative_to(REPO_ROOT).as_posix()
            violations[rel] = hits
    return violations, total


def test_no_bare_role_literal() -> None:
    """No bare role-word literal may survive; the allowlist must be exact."""
    violations, _ = _scan()
    offenders = [
        (rel, lineno, value)
        for rel, hits in sorted(violations.items())
        for lineno, value in hits
        if (rel, lineno, value) not in ALLOWLIST
    ]
    assert offenders == [], f"bare role literals: {offenders}"
    # Every allowlisted entry must still match a live literal — a stale entry
    # means the file was converted and the exception must be cut.
    current = {
        (rel, lineno, value)
        for rel, hits in violations.items()
        for lineno, value in hits
    }
    stale = sorted(set(ALLOWLIST) - current)
    assert stale == [], f"stale allowlist entries: {stale}"
    for key in ALLOWLIST:
        assert key in current, f"{key} allowlisted but no longer present"


def test_scan_reads_real_files() -> None:
    """The scan must cover the tree, or an empty violation list proves nothing."""
    _, total = _scan()
    assert total >= 20, f"expected a real scan of .py files, got {total}"


def test_red_injection_caught() -> None:
    """RED: a bare role literal must be flagged, even in a real module.

    The scanner runs over a real source file's text with one role literal
    injected (in memory — nothing is written to disk), so the RED evidence is
    against the actual tree. Removing the injection must make the file clean.
    """
    real = next(path for path in _py_files() if path.name == "_role.py")
    source = real.read_text(encoding="utf-8")
    injected = source.replace(
        "return LayerRole.OVERLAY if getattr(layer, LayerRole.OVERLAY, False) else LayerRole.BASE",
        'return LayerRole.OVERLAY if getattr(layer, "overlay", False) else LayerRole.BASE',
        1,
    )
    assert injected != source
    assert _role_literals(injected), "injected bare role literal not detected (RED)"
    # The clean source has exactly the allowlisted enum definitions, no free word.
    assert [
        (lineno, value)
        for lineno, value in _role_literals(source)
        if (str(real.relative_to(REPO_ROOT).as_posix()), lineno, value) in ALLOWLIST
    ] == _role_literals(source)
