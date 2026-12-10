"""Tests for ``script/check/declaration_keys.py`` -- the generated declaration-key index.

The declaration guide's key table used to be hand-written, so a new ``*_KEY```
in the Python vocabulary could ship without the guide noticing. The checker
regenerates the marked block from the two Python sources and fails on any
drift; these tests run the same pure helpers the CLI runs.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parents[3]
SCRIPT = REPO_ROOT / "script" / "check" / "declaration_keys.py"

_spec = importlib.util.spec_from_file_location("declaration_keys", SCRIPT)
mod = importlib.util.module_from_spec(_spec)  # type: ignore[arg-type]
_spec.loader.exec_module(mod)  # type: ignore[union-attr]


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def _sources() -> tuple[list[tuple[str, str]], list[str]]:
    pairs = mod.key_pairs(_read(mod.KEY_MODULE))
    accepted = mod.accepted_key_names(_read(mod.LAYER_MODULE))
    return pairs, accepted


def test_key_pairs_keep_declaration_order() -> None:
    pairs, _ = _sources()
    assert len(pairs) == 11
    assert [key for _, key in pairs] == [
        "zoom_range",
        "folder",
        "fill",
        "label",
        "filter",
        "border",
        "marker_color",
        "icon_size",
        "opacity",
        "icon",
        "marker",
    ]
    assert len({key for _, key in pairs}) == len(pairs)


def test_foliplus_keys_are_the_key_constants() -> None:
    pairs, accepted = _sources()
    assert len(accepted) == 11
    assert set(accepted) == {name for name, _ in pairs}


def test_the_guide_index_is_current() -> None:
    pairs, accepted = _sources()
    problems = mod.index_problems(_read(mod.GUIDE), pairs, accepted, mod.DETAIL_ANCHOR)
    assert problems == []


def test_a_missing_key_is_reported() -> None:
    pairs, accepted = _sources()
    guide = _read(mod.GUIDE).replace("| `opacity` |", "| `opacity-removed` |")
    problems = mod.index_problems(guide, pairs, accepted, mod.DETAIL_ANCHOR)
    assert any("opacity" in problem for problem in problems)


def test_a_ghost_key_is_reported() -> None:
    pairs, accepted = _sources()
    guide = _read(mod.GUIDE).replace(
        "<!-- declaration-keys-end -->",
        "| `ghost` | `GHOST_KEY` | {ref}`ghost` |\n<!-- declaration-keys-end -->",
    )
    problems = mod.index_problems(guide, pairs, accepted, mod.DETAIL_ANCHOR)
    assert any("ghost" in problem for problem in problems)


def test_missing_markers_are_reported() -> None:
    pairs, accepted = _sources()
    guide = _read(mod.GUIDE).replace("<!-- declaration-keys-start -->", "")
    problems = mod.index_problems(guide, pairs, accepted, mod.DETAIL_ANCHOR)
    assert any("marker" in problem.lower() for problem in problems)


def test_a_missing_detail_anchor_is_reported() -> None:
    pairs, accepted = _sources()
    guide = _read(mod.GUIDE).replace("(icon_face)=", "(icon-face-moved)=")
    problems = mod.index_problems(guide, pairs, accepted, mod.DETAIL_ANCHOR)
    assert any("icon_face" in problem for problem in problems)


def test_a_stale_anchor_entry_is_reported() -> None:
    pairs, accepted = _sources()
    anchors = {**mod.DETAIL_ANCHOR, "retired_key": "retired_anchor"}
    problems = mod.index_problems(_read(mod.GUIDE), pairs, accepted, anchors)
    assert any("retired_key" in problem for problem in problems)


def test_disagreeing_sources_are_reported() -> None:
    pairs, accepted = _sources()
    problems = mod.index_problems(
        _read(mod.GUIDE), pairs, accepted[:-1], mod.DETAIL_ANCHOR
    )
    assert any("FOLIPLUS_KEYS" in problem for problem in problems)


def test_write_touches_only_the_block_and_is_idempotent(tmp_path: Path) -> None:
    pairs, _ = _sources()
    block = mod.render_index(pairs, mod.DETAIL_ANCHOR)
    guide = tmp_path / "declaration.md"
    original = _read(mod.GUIDE)
    guide.write_text(original, encoding="utf-8")

    mod.write_index(guide, block)
    written = _read(guide)

    start = original.index(mod.START) + len(mod.START)
    end = original.index(mod.END)
    assert written[:start] == original[:start]
    assert written.endswith(original[end:])
    assert block in written

    mod.write_index(guide, block)
    assert _read(guide) == written


def test_the_index_is_not_vacuous() -> None:
    pairs, _ = _sources()
    assert len(pairs) > 0
    block = mod.render_index(pairs, mod.DETAIL_ANCHOR)
    rows = [line for line in block.splitlines() if line.startswith("| `")]
    assert len(rows) == len(pairs)
