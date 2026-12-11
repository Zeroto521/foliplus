#!/usr/bin/env python3
"""Keep the declaration-key index in the guide generated from the Python vocabulary.

``doc/source/guide/declaration.md`` used to carry a hand-written key table, so a
new ``*_KEY`` in ``foliplus/_declaration/key.py`` could ship without the guide
noticing. The marked block is now generated from two Python sources that are
cross-checked here:

* ``FOLIPLUS_KEYS`` (``control/LayerControl/_layer.py``) is the accepted key set;
* the ``*_KEY`` assignments in ``_declaration/key.py`` give each key its
  constant name and its declaration order.

Both files are parsed statically (no folium import), so the check runs cheaply in
CI. The block between ``<!-- declaration-keys-start -->`` and
``<!-- declaration-keys-end -->`` is the only region this script writes.

Usage:
    python script/check/declaration_key_index.py --check
    python script/check/declaration_key_index.py --write
"""

from __future__ import annotations

import argparse
import ast
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
GUIDE = REPO_ROOT / "doc" / "source" / "guide" / "declaration.md"
KEY_MODULE = REPO_ROOT / "foliplus" / "_declaration" / "key.py"
LAYER_MODULE = REPO_ROOT / "foliplus" / "control" / "LayerControl" / "_layer.py"

START = "<!-- declaration-keys-start -->"
END = "<!-- declaration-keys-end -->"

# The two face keys share one guide section; every other key documents itself.
DETAIL_ANCHOR = {"icon": "icon_face", "marker": "icon_face"}


def key_pairs(source: str) -> list[tuple[str, str]]:
    """(constant name, declaration key) in the order key.py declares them."""
    pairs: list[tuple[str, str]] = []
    for node in ast.parse(source).body:
        if not isinstance(node, ast.Assign) or len(node.targets) != 1:
            continue
        target = node.targets[0]
        if not isinstance(target, ast.Name) or not target.id.endswith("_KEY"):
            continue
        if isinstance(node.value, ast.Constant) and isinstance(node.value.value, str):
            pairs.append((target.id, node.value.value))
    return pairs


def accepted_key_names(source: str) -> list[str]:
    """The constant names inside FOLIPLUS_KEYS = frozenset({...})."""
    for node in ast.parse(source).body:
        if not isinstance(node, ast.Assign):
            continue
        if not any(
            isinstance(target, ast.Name) and target.id == "FOLIPLUS_KEYS"
            for target in node.targets
        ):
            continue
        call = node.value
        if (
            isinstance(call, ast.Call)
            and call.args
            and isinstance(call.args[0], ast.Set)
        ):
            return [
                element.id
                for element in call.args[0].elts
                if isinstance(element, ast.Name)
            ]
    return []


def render_index(pairs: list[tuple[str, str]], anchors: dict[str, str]) -> str:
    # Prettier pads markdown tables; the ignore directive keeps the generated
    # bytes exact so --check can compare them verbatim.
    lines = [
        "<!-- prettier-ignore -->",
        "| Key | Python constant | Detail |",
        "| --- | --- | --- |",
    ]
    for constant, key in pairs:
        lines.append(f"| `{key}` | `{constant}` | {{ref}}`{anchors.get(key, key)}` |")
    return "\n".join(lines)


def replace_block(text: str, block: str, newline: str = "\n") -> str:
    if text.count(START) != 1 or text.count(END) != 1:
        raise ValueError(
            "the guide must contain exactly one declaration-keys marker pair"
        )
    start = text.index(START) + len(START)
    end = text.index(END)
    if end < start:
        raise ValueError("the declaration-keys markers are out of order")
    return text[:start] + newline + block + newline + text[end:]


def source_problems(
    guide: str,
    pairs: list[tuple[str, str]],
    accepted: list[str],
    anchors: dict[str, str],
) -> list[str]:
    """Problems ``--write`` cannot repair: markers, sources or anchors."""
    problems: list[str] = []
    if not pairs:
        problems.append("key.py declares no *_KEY assignment")
        return problems
    values = [key for _, key in pairs]
    if len(set(values)) != len(values):
        problems.append("key.py declares the same declaration key twice")
    constants = {name for name, _ in pairs}
    missing = sorted(constants - set(accepted))
    extra = sorted(set(accepted) - constants)
    if missing or extra:
        problems.append(
            f"FOLIPLUS_KEYS disagrees with key.py: missing {missing}, extra {extra}"
        )
    for key in values:
        anchor = anchors.get(key, key)
        if f"({anchor})=" not in guide:
            problems.append(
                f"detail anchor '({anchor})=' for key '{key}' is missing from the guide"
            )
    for key in anchors:
        if key not in values:
            problems.append(f"DETAIL_ANCHOR entry '{key}' matches no declared key")
    if guide.count(START) != 1 or guide.count(END) != 1:
        problems.append(
            "the guide must contain exactly one declaration-keys marker pair"
        )
    return problems


def block_problems(
    guide: str,
    pairs: list[tuple[str, str]],
    anchors: dict[str, str],
) -> list[str]:
    """Problems inside the marked block, all repairable by ``--write``."""
    if not pairs or guide.count(START) != 1 or guide.count(END) != 1:
        return []
    problems: list[str] = []
    current = guide[guide.index(START) + len(START) : guide.index(END)].strip()
    expected = render_index(pairs, anchors)
    current_rows = [line for line in current.splitlines() if line.startswith("| `")]
    expected_rows = [line for line in expected.splitlines() if line.startswith("| `")]
    for row in expected_rows:
        if row not in current_rows:
            problems.append(f"missing key row: {row}")
    for row in current_rows:
        if row not in expected_rows:
            problems.append(f"unexpected key row: {row}")
    if current != expected and current_rows == expected_rows:
        problems.append("the generated declaration-key index is stale: run --write")
    return problems


def index_problems(
    guide: str,
    pairs: list[tuple[str, str]],
    accepted: list[str],
    anchors: dict[str, str],
) -> list[str]:
    """The whole invariant: ``--check`` and the tests run this."""
    return source_problems(guide, pairs, accepted, anchors) + block_problems(
        guide, pairs, anchors
    )


def _file_newline(original: str) -> str:
    """The one line ending the file uses; mixed endings are refused."""
    lf = original.count("\n")
    crlf = original.count("\r\n")
    if crlf not in (0, lf):
        raise RuntimeError(
            "refusing to write: the guide mixes CRLF and LF line endings"
        )
    return "\r\n" if crlf else "\n"


def write_index(path: Path, block: str) -> None:
    # Raw line endings: text I/O would translate on read and write, so the
    # "only the marked block changes" promise would silently fail whenever the
    # file convention differs from os.linesep.
    with path.open(encoding="utf-8", newline="") as handle:
        original = handle.read()
    newline = _file_newline(original)
    block = block.replace("\n", newline)
    updated = replace_block(original, block, newline)
    start = original.index(START) + len(START)
    end = original.index(END)
    if updated[:start] != original[:start] or not updated.endswith(original[end:]):
        raise RuntimeError("refusing to write: the change would leave the marked block")
    if replace_block(updated, block, newline) != updated:
        raise RuntimeError("refusing to write: the generated block is not idempotent")
    with path.open("w", encoding="utf-8", newline="") as handle:
        handle.write(updated)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Check the generated declaration-key index in the guide."
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="verify only (default)")
    mode.add_argument("--write", action="store_true", help="rewrite the marked block")
    parser.add_argument("--guide", type=Path, default=GUIDE)
    parser.add_argument("--key-module", type=Path, default=KEY_MODULE)
    parser.add_argument("--layer-module", type=Path, default=LAYER_MODULE)
    args = parser.parse_args(argv)

    pairs = key_pairs(args.key_module.read_text(encoding="utf-8"))
    accepted = accepted_key_names(args.layer_module.read_text(encoding="utf-8"))
    guide = args.guide.read_text(encoding="utf-8")
    problems = index_problems(guide, pairs, accepted, DETAIL_ANCHOR)
    if args.write:
        blocking = source_problems(guide, pairs, accepted, DETAIL_ANCHOR)
        if blocking:
            print("\n".join(blocking), file=sys.stderr)
            return 1
        write_index(args.guide, render_index(pairs, DETAIL_ANCHOR))
        print(f"wrote {len(pairs)} declaration key(s) to {args.guide}")
        return 0
    if problems:
        print(
            "\n".join(f"declaration.md: {problem}" for problem in problems),
            file=sys.stderr,
        )
        return 1
    print(f"declaration key index is current ({len(pairs)} keys)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
