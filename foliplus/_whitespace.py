"""The whitespace set shared by the Python and JavaScript hosts.

Python's str.isspace() and JavaScript's WhiteSpace + LineTerminator sets
disagree on U+001C-U+001F / U+0085 (Python only) and U+FEFF (JavaScript only).
A value that crosses the Python-to-JS boundary -- a declared string, a folder
identity key -- must be read identically on both stacks, so both sides
normalise with the UNION of the two host sets, spelled out as explicit code
points rather than either host's default.

KEEP IN STEP with SHARED_WHITESPACE_CODEPOINTS in
foliplus/js/platform/whitespace.ts: the cross-stack guard
(test/python/guard/test_face_vocabulary.py) compares both literals.
"""

from __future__ import annotations

import re

SHARED_WHITESPACE_CODEPOINTS: tuple[int, ...] = (
    0x09,  # horizontal tab
    0x0A,  # line feed
    0x0B,  # vertical tab
    0x0C,  # form feed
    0x0D,  # carriage return
    0x1C,  # file separator
    0x1D,  # group separator
    0x1E,  # record separator
    0x1F,  # unit separator
    0x20,  # space
    0x85,  # next line (NEL)
    0xA0,  # no-break space
    0x1680,  # ogham space mark
    0x2000,  # en quad
    0x2001,  # em quad
    0x2002,  # en space
    0x2003,  # em space
    0x2004,  # three-per-em space
    0x2005,  # four-per-em space
    0x2006,  # six-per-em space
    0x2007,  # figure space
    0x2008,  # punctuation space
    0x2009,  # thin space
    0x200A,  # hair space
    0x2028,  # line separator
    0x2029,  # paragraph separator
    0x202F,  # narrow no-break space
    0x205F,  # medium mathematical space
    0x3000,  # ideographic space
    0xFEFF,  # zero-width no-break space (BOM)
)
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
