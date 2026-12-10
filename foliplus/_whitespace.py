"""The whitespace set shared by the Python and JavaScript hosts.

Python's str.isspace() and JavaScript's WhiteSpace + LineTerminator sets
disagree on U+001C-U+001F / U+0085 (Python only) and U+FEFF (JavaScript only).
A value that crosses the Python-to-JS boundary -- a declared string, a folder
identity key -- must be read identically on both stacks, so both sides
normalise with the UNION of the two host sets rather than either host's
default.

The set is data, not code: foliplus/_whitespace.json is the single
machine-readable source, read here at import time (cached) and rendered into
foliplus/js/platform/whitespaceTable.ts by script/build/emit-whitespace.mjs.
Neither stack keeps a hand-written copy.
"""

from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path

_SOURCE_PATH = Path(__file__).parent / "_whitespace.json"


def _parse_codepoints(source: str) -> tuple[int, ...]:
    """Validate and freeze the machine-readable whitespace table.

    Each entry must be a real code point (an int, not a bool), the table must
    be non-empty, sorted and duplicate-free: the fold regex and the cross-stack
    equality guard both assume one canonical order.
    """
    raw = json.loads(source)
    if not isinstance(raw, list):
        raise TypeError(
            f"whitespace table must be a JSON array, got {type(raw).__name__}"
        )
    codepoints: list[int] = []
    for value in raw:
        if isinstance(value, bool) or not isinstance(value, int):
            raise TypeError(f"whitespace table entry {value!r} is not an integer")
        if not 0 <= value <= 0x10FFFF:
            raise ValueError(f"whitespace table entry {value!r} is not a code point")
        codepoints.append(value)
    if not codepoints:
        raise ValueError("whitespace table is empty")
    if codepoints != sorted(set(codepoints)):
        raise ValueError("whitespace table must be sorted and duplicate-free")
    return tuple(codepoints)


@lru_cache(maxsize=1)
def _shared_whitespace_codepoints() -> tuple[int, ...]:
    """The table from disk, parsed once per process."""
    return _parse_codepoints(_SOURCE_PATH.read_text(encoding="utf-8"))


SHARED_WHITESPACE_CODEPOINTS = _shared_whitespace_codepoints()
_SHARED_WHITESPACE_CHARS = "".join(
    chr(codepoint) for codepoint in SHARED_WHITESPACE_CODEPOINTS
)
_SHARED_WHITESPACE_RUN = re.compile(f"[{re.escape(_SHARED_WHITESPACE_CHARS)}]+")


def fold_shared_whitespace(value: str) -> str:
    """Collapse each run of shared whitespace to one ASCII space."""
    return _SHARED_WHITESPACE_RUN.sub(" ", value)


def trim_shared_whitespace(value: str) -> str:
    """Strip the shared whitespace set from both ends only."""
    return value.strip(_SHARED_WHITESPACE_CHARS)
