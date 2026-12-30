#!/usr/bin/env python3
"""Keep the declaration-key index in the guide generated from the Python vocabulary.

``doc/source/guide/declaration.md`` used to carry a hand-written key table, so a
new ``*_KEY`` in ``foliplus/_declaration/key.py`` could ship without the guide
noticing. The marked block is now generated from two Python sources that are
cross-checked here:

* ``FOLIPLUS_KEYS`` (``control/LayerControl/_layer.py``) is the accepted key set;
* the ``DeclarationKey`` StrEnum members in ``_declaration/key.py`` give each key
  its constant name and its declaration order;
* the ``readDeclaredKey`` call sites in ``control/LayerControl/declared/``
  are the JS side that actually consumes a key, extracted by a balanced-argument
  scan (comments and string contents are masked, so only real calls count). The scan asserts it found something (a vacuous scan is a problem),
  so a renamed helper cannot silently pass the cross-check.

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
import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
GUIDE = REPO_ROOT / "doc" / "source" / "guide" / "declaration.md"
KEY_MODULE = REPO_ROOT / "foliplus" / "_declaration" / "key.py"
LAYER_MODULE = REPO_ROOT / "foliplus" / "control" / "LayerControl" / "_layer.py"
DECLARED_DIR = REPO_ROOT / "foliplus" / "js" / "control" / "LayerControl" / "declared"

START = "<!-- declaration-keys-start -->"
END = "<!-- declaration-keys-end -->"

# The two face keys share one guide section; every other key documents itself.
DETAIL_ANCHOR = {"icon": "icon_face", "marker": "icon_face"}


def key_pairs(source: str) -> list[tuple[str, str]]:
    """(member name, declaration key) in the order DeclarationKey declares them.

    The top-level namespace keys are exactly the ``DeclarationKey`` StrEnum
    members; the sub-key domains (``LabelKey`` / ``FilterKey`` / ``ConfKey`` /
    ...) are NOT declaration keys, so scanning every ``*_KEY`` assignment would
    misread them as top-level keys. The member name is the FOLIPLUS_KEYS
    cross-check identity; the guide renders it as ``DeclarationKey.<MEMBER>``.
    """
    for node in ast.parse(source).body:
        if not isinstance(node, ast.ClassDef) or node.name != "DeclarationKey":
            continue
        pairs: list[tuple[str, str]] = []
        for item in node.body:
            if (
                not isinstance(item, ast.Assign)
                or len(item.targets) != 1
                or not isinstance(item.targets[0], ast.Name)
                or not isinstance(item.value, ast.Constant)
                or not isinstance(item.value.value, str)
            ):
                continue
            pairs.append((item.targets[0].id, item.value.value))
        return pairs
    return []


def accepted_key_names(source: str) -> list[str]:
    """The member names inside FOLIPLUS_KEYS = frozenset({...})."""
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
                element.attr
                for element in call.args[0].elts
                if isinstance(element, ast.Attribute)
                and isinstance(element.value, ast.Name)
                and element.value.id == "DeclarationKey"
            ]
    return []


# A call name, not a substring of a longer identifier.
READ_CALL = re.compile(r"(?<![A-Za-z0-9_$])readDeclaredKey(?![A-Za-z0-9_$])")
QUOTES = ('"', "'", chr(96))
ESCAPE = chr(92)
NEWLINE = chr(10)


def masked_source(text: str) -> str:
    """Same-length copy with comment and string contents blanked.

    A textual readDeclaredKey( inside a comment or a string is not a call.
    Blanking (instead of deleting) keeps every offset aligned, so the key
    argument can still be read from the original text. A template literal's
    text is blanked, but its ${...} expression is code: a call inside it stays
    visible.
    """
    out = list(text)
    i, n = 0, len(text)
    # One frame per open template: "template" while in its text, or an int
    # brace depth while in a ${...} expression.
    frames: list[object] = []
    mode = "code"
    quote = ""
    while i < n:
        ch = text[i]
        if mode == "code":
            if ch == "/" and i + 1 < n and text[i + 1] == "/":
                while i < n and text[i] != NEWLINE:
                    out[i] = " "
                    i += 1
            elif ch == "/" and i + 1 < n and text[i + 1] == "*":
                out[i] = out[i + 1] = " "
                i += 2
                while i + 1 < n and not (text[i] == "*" and text[i + 1] == "/"):
                    out[i] = " "
                    i += 1
                if i + 1 < n:
                    out[i] = out[i + 1] = " "
                    i += 2
            elif ch in ('"', "'"):
                mode = "string"
                quote = ch
                i += 1
            elif ch == chr(96):
                frames.append("template")
                mode = "template"
                i += 1
            elif ch == "{" and frames and isinstance(frames[-1], int):
                frames[-1] = int(frames[-1]) + 1
                i += 1
            elif ch == "}" and frames and isinstance(frames[-1], int):
                frames[-1] = int(frames[-1]) - 1
                if frames[-1] == 0:
                    frames.pop()
                    mode = "template"
                i += 1
            else:
                i += 1
        elif mode == "string":
            if ch == ESCAPE:
                out[i] = " "
                if i + 1 < n:
                    out[i + 1] = " "
                i += 2
            elif ch == quote:
                mode = "code"
                i += 1
            else:
                out[i] = " "
                i += 1
        else:  # template text
            if ch == ESCAPE:
                out[i] = " "
                if i + 1 < n:
                    out[i + 1] = " "
                i += 2
            elif ch == chr(96):
                frames.pop()
                mode = "code"
                i += 1
            elif ch == "$" and i + 1 < n and text[i + 1] == "{":
                out[i] = out[i + 1] = " "
                frames.append(1)
                mode = "code"
                i += 2
            else:
                out[i] = " "
                i += 1
    return "".join(out)


def call_arguments(masked: str, text: str, open_paren: int) -> list[str] | None:
    """Top-level comma-separated arguments of the call at open_paren.

    Balances parentheses, brackets and braces, so an earlier argument may
    hold a call (getLayer()) or a function type, and reads from the original
    text so a string argument keeps its content.
    """
    depth = 0
    spans: list[tuple[int, int]] = []
    start = open_paren + 1
    i = open_paren
    while i < len(masked):
        ch = masked[i]
        if ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
            if depth == 0:
                spans.append((start, i))
                return [text[s:e].strip() for s, e in spans]
        elif ch == "," and depth == 1:
            spans.append((start, i))
            start = i + 1
        i += 1
    return None


def js_read_arguments(text: str) -> list[str]:
    """The third argument of every real readDeclaredKey call in one source.

    Generic arguments are skipped by balancing angle brackets (a
    parenthesized group inside them is skipped whole), so a generic or a
    first argument like getLayer() cannot hide the call.
    """
    masked = masked_source(text)
    arguments: list[str] = []
    for match in READ_CALL.finditer(masked):
        i = match.end()
        while i < len(masked) and masked[i].isspace():
            i += 1
        if i < len(masked) and masked[i] == "<":
            depth = 0
            while i < len(masked):
                if masked[i] == "<":
                    depth += 1
                elif masked[i] == ">":
                    depth -= 1
                    if depth == 0:
                        i += 1
                        break
                elif masked[i] == "=" and i + 1 < len(masked) and masked[i + 1] == ">":
                    # An arrow function type: the ">" belongs to "=>", not to
                    # the generic's angle brackets.
                    i += 1
                elif masked[i] == "(":
                    pdepth = 0
                    while i < len(masked):
                        if masked[i] == "(":
                            pdepth += 1
                        elif masked[i] == ")":
                            pdepth -= 1
                            if pdepth == 0:
                                break
                        i += 1
                i += 1
            while i < len(masked) and masked[i].isspace():
                i += 1
        if i >= len(masked) or masked[i] != "(":
            continue
        found = call_arguments(masked, text, i)
        if found is not None and len(found) >= 3:
            arguments.append(found[2])
    return arguments


# The key argument is a DECLARED_KEY member (or a bare string in a test).
DECLARED_MEMBER = re.compile(r"DECLARED_KEY\.([A-Z_][A-Z0-9_]*)")
DECLARED_TABLE = re.compile(r"^\s*([A-Z_][A-Z0-9_]*):\s*\"([a-z_]+)\",?$", re.MULTILINE)

# Keys the JS side reads outside the shared skeleton (the panel order tree, the
# label channel, the filter host and the zoom-range policy). Each reason names
# its owner; an entry the scan now finds, or one Python no longer declares, is
# stale and reported.
JS_READS_ELSEWHERE = {
    "filter": "read by the filter host/store, not a declared reader",
    "folder": "read by the order tree and layerFactory options",
    "label": "read by the label channel (labelControl + label manager)",
    "zoom_range": "read by core/leaflet/zoomRange",
}


def js_declared_keys(directory: Path) -> list[str]:
    """Declaration keys the JS readers pass to readDeclaredKey, one per call site.

    The shared skeleton keeps no key table (see key.ts: "no schema, no key
    list"), so the call sites are the source. A member argument is resolved
    through the DECLARED_KEY table in const.ts; a bare string is taken as-is.
    """
    sources = sorted(directory.glob("*.ts"))
    table_source = (directory / "const.ts").read_text(encoding="utf-8")
    table = dict(DECLARED_TABLE.findall(table_source))
    keys: list[str] = []
    for path in sources:
        text = path.read_text(encoding="utf-8")
        for argument in js_read_arguments(text):
            member = DECLARED_MEMBER.fullmatch(argument.strip())
            if member:
                resolved = table.get(member.group(1))
                if resolved is None:
                    raise ValueError(
                        f"{path.name}: DECLARED_KEY.{member.group(1)} is not in const.ts"
                    )
                value = resolved
            else:
                literal = re.fullmatch(r"\"([a-z_]+)\"", argument.strip())
                if literal is None:
                    continue
                value = literal.group(1)
            # One entry per call site: the test pins the exact multiset, so a
            # missed call compensated by a duplicate cannot net out.
            keys.append(value)
    return keys


def js_problems(
    pairs: list[tuple[str, str]],
    js_keys: list[str],
    elsewhere: dict[str, str] | None = None,
) -> list[str]:
    """The cross-stack drift check: Python vocabulary vs JS call sites.

    Three classes are reported: a key the JS side reads but Python never
    declares, a Python key no JS reader consumes, and the vacuous scan where
    the regex found nothing on either side.
    """
    problems: list[str] = []
    elsewhere = JS_READS_ELSEWHERE if elsewhere is None else elsewhere
    python_keys = [key for _, key in pairs]
    if not js_keys:
        # A scan that matches nothing must not pass: it says the extraction
        # broke (or the tree is empty), not that the two sides agree.
        problems.append("no readDeclaredKey key was found in declared/ (vacuous scan)")
    if not python_keys and not js_keys:
        problems.append("both the Python vocabulary and the JS call sites are empty")
        return problems
    js_extra = sorted(set(js_keys) - set(python_keys))
    python_extra = sorted(set(python_keys) - set(js_keys) - set(elsewhere))
    if js_extra:
        problems.append(f"JS reads keys Python does not declare: {js_extra}")
    if python_extra:
        problems.append(f"Python declares keys no JS reader reads: {python_extra}")
    for key in sorted(elsewhere):
        if key not in python_keys:
            problems.append(
                f"stale elsewhere-read entry {key!r}: Python declares no such key"
            )
        elif key in js_keys:
            problems.append(
                f"stale elsewhere-read entry {key!r}: the shared skeleton now reads it"
            )
    return problems


def render_index(pairs: list[tuple[str, str]], anchors: dict[str, str]) -> str:
    # Prettier pads markdown tables; the ignore directive keeps the generated
    # bytes exact so --check can compare them verbatim.
    lines = [
        "<!-- prettier-ignore -->",
        "| Key | Python constant | Detail |",
        "| --- | --- | --- |",
    ]
    for constant, key in pairs:
        lines.append(
            f"| `{key}` | `DeclarationKey.{constant}` | "
            f"{{ref}}`{anchors.get(key, key)}` |"
        )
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
    js_keys: list[str] | None = None,
) -> list[str]:
    """The whole invariant: ``--check`` and the tests run this.

    ``js_keys`` is optional so a caller with no JS tree (or a unit test of the
    guide half alone) keeps its old call; ``--check`` always passes the scan.
    """
    problems = source_problems(guide, pairs, accepted, anchors) + block_problems(
        guide, pairs, anchors
    )
    if js_keys is not None:
        problems += js_problems(pairs, js_keys)
    return problems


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
    parser.add_argument("--declared-dir", type=Path, default=DECLARED_DIR)
    args = parser.parse_args(argv)

    pairs = key_pairs(args.key_module.read_text(encoding="utf-8"))
    accepted = accepted_key_names(args.layer_module.read_text(encoding="utf-8"))
    guide = args.guide.read_text(encoding="utf-8")
    problems = index_problems(
        guide, pairs, accepted, DETAIL_ANCHOR, js_declared_keys(args.declared_dir)
    )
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
