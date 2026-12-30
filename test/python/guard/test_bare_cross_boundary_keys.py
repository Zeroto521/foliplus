"""Guard: cross-boundary string words are spelled from one vocabulary table.

The author-facing declaration surface (``foliplus={"label": {...}}``) and the
CONF payload LayerControl emits are the cross-boundary words: Python writes
them into the page and the JS panel reads them, so one spelling must be the
contract. ``foliplus/_declaration/key.py`` owns those words (``LabelKey``,
``ZoomRangeKey``, ``ConfKey``/..., the fill-author and face
words); the declaration readers and the LayerControl payload modules must use
the constants, never a second bare string that can drift.

This guard scans every ``.py`` under ``foliplus/_declaration/`` and
``foliplus/control/LayerControl/`` with ``ast`` and flags a bare string literal
at a *key position*:

* a ``dict`` key (``{"name": ...}``);
* a ``subscript`` slice (``raw["name"]``);
* a string-comparison operand (``"name" in raw`` / ``raw == "name"``).

A bare literal there is exactly the drift the vocabulary exists to prevent. The
value positions (the shape descriptors' ``"string"``/``("bool", "?")``, the
discriminator tags, the ``config_key`` FieldSpec kwargs) are NOT scanned: they
are compile-time type/tag words, not cross-boundary keys.

The ``ALLOWLIST`` holds the documented exceptions. Two kinds exist, each with a
real reason:

* the face vocabulary *tables* (``_ICON_FACE_KEYS`` /
  ``_MARKER_FACE_KEYS`` in ``foliplus/_declaration/face.py``) — their dict keys
  ARE the canonical
  camelCase words by design, and ``test_face_vocabulary.py`` reads those tables
  through ``ast.literal_eval``, so the keys must stay string literals;
* the filter ``kind`` discriminator comparison (``kind == "range"`` in
  ``foliplus/_declaration/filter.py``) — a compile-time discriminated-union tag,
  which the AGENTS.md cross-boundary vocabulary rule deliberately keeps out of
  the vocabulary tables.

Known boundary: a bare string inside a set/sequence literal used as a
membership test (``key in {"min", "max"}``) is a ``Set``/``List`` node, not a
string-comparison operand, so it is not flagged. The vocabulary conversions
already put every such set behind constants; a future regression must use the
constants too.
"""

from __future__ import annotations

import ast
from collections.abc import Iterator
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
SCAN_ROOTS = (
    REPO_ROOT / "foliplus" / "_declaration",
    REPO_ROOT / "foliplus" / "control" / "LayerControl",
)

#: (repo-relative path, lineno, kind, value) -> reason. A pinned entry must
#: match the current scan exactly; a stale entry (the file changed, the literal
#: moved or was converted) fails the stale assertion and forces a re-derivation.
ALLOWLIST: dict[tuple[str, int, str, str], str] = {
    (
        "foliplus/_declaration/face.py",
        60,
        "dict",
        "glyph",
    ): "the icon face vocabulary table key; test_face_vocabulary.py reads "
    "_ICON_FACE_KEYS via ast.literal_eval, so it must stay a string literal",
    (
        "foliplus/_declaration/face.py",
        61,
        "dict",
        "color",
    ): "the icon face vocabulary table key; test_face_vocabulary.py reads "
    "_ICON_FACE_KEYS via ast.literal_eval, so it must stay a string literal",
    (
        "foliplus/_declaration/face.py",
        62,
        "dict",
        "color_opacity",
    ): "the icon face vocabulary table key; test_face_vocabulary.py reads "
    "_ICON_FACE_KEYS via ast.literal_eval, so it must stay a string literal",
    (
        "foliplus/_declaration/face.py",
        69,
        "dict",
        "color_opacity",
    ): "the marker face vocabulary table key; test_face_vocabulary.py reads "
    "_MARKER_FACE_KEYS via ast.literal_eval, so it must stay a string literal",
    (
        "foliplus/_declaration/filter.py",
        185,
        "compare",
        "range",
    ): "the filter kind discriminator tag (kind == 'range'); a compile-time "
    "discriminated-union value, which the AGENTS.md cross-boundary vocabulary "
    "rule keeps out of the vocabulary",
    (
        "foliplus/control/LayerControl/_spec.py",
        48,
        "subscript",
        "equal",
    ): "a single-value Literal type annotation (method: Literal['equal'] | None) "
    "in the AuthorScale TypedDict — a compile-time value word Python's Literal "
    "requires spelled literally, so no vocabulary constant can substitute it; "
    "the AST subscript scan cannot distinguish the type literal from a runtime "
    "raw['equal'] key access, so the type word is excepted here",
}


def _py_files() -> Iterator[Path]:
    for root in SCAN_ROOTS:
        yield from sorted(root.rglob("*.py"))


def _bare_literals(source: str) -> list[tuple[int, str, str]]:
    """(lineno, kind, value) for bare string literals at key positions."""
    tree = ast.parse(source)
    hits: list[tuple[int, str, str]] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Dict):
            for key in node.keys:
                if isinstance(key, ast.Constant) and isinstance(key.value, str):
                    hits.append((key.lineno, "dict", key.value))
        elif isinstance(node, ast.Subscript):
            sl = node.slice
            if isinstance(sl, ast.Constant) and isinstance(sl.value, str):
                hits.append((sl.lineno, "subscript", sl.value))
        elif isinstance(node, ast.Compare):
            for comp in node.comparators:
                if isinstance(comp, ast.Constant) and isinstance(comp.value, str):
                    hits.append((comp.lineno, "compare", comp.value))
    return hits


def _scan() -> tuple[dict[str, list[tuple[int, str, str]]], int]:
    """({rel_path: [(lineno, kind, value)]}, total_files)."""
    violations: dict[str, list[tuple[int, str, str]]] = {}
    total = 0
    for path in _py_files():
        total += 1
        source = path.read_text(encoding="utf-8")
        hits = _bare_literals(source)
        if hits:
            rel = path.relative_to(REPO_ROOT).as_posix()
            violations[rel] = hits
    return violations, total


def test_no_bare_cross_boundary_key() -> None:
    """No bare key-position literal may survive; the allowlist must be exact."""
    violations, _ = _scan()
    offenders = [
        (rel, lineno, kind, value)
        for rel, hits in sorted(violations.items())
        for lineno, kind, value in hits
        if (rel, lineno, kind, value) not in ALLOWLIST
    ]
    assert offenders == [], f"bare cross-boundary keys: {offenders}"
    # Every allowlisted entry must actually still match a live literal — a
    # stale entry means the file was converted and the exception must be cut.
    current = {
        (rel, lineno, kind, value)
        for rel, hits in violations.items()
        for lineno, kind, value in hits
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
    """RED: a bare dict key must be flagged, even in a real module.

    The scanner runs over a real source file's text with one bare key injected
    (in memory — nothing is written to disk), so the RED evidence is against
    the actual tree. Removing the injection must make the file clean again.
    """
    real = next(path for path in _py_files() if path.name == "_collect.py")
    source = real.read_text(encoding="utf-8")
    injected = source.replace(
        "payload: dict[str, object] = {ConfKey.DATA: data}",
        'payload: dict[str, object] = {ConfKey.DATA: data, "__red__": None}',
        1,
    )
    assert injected != source
    assert _bare_literals(injected), "injected bare key not detected (RED)"
    assert _bare_literals(source) == [], "clean source must have no bare key"
