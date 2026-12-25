#!/usr/bin/env python3
"""Enforce code-style rules on foliplus/js/*.ts and foliplus/css/*.css files.

  1. One value export block at the end of the file, optionally followed by
     a single `export type { ... }` block. Inline type in a value export
     (`export { a, type B }`) must be split. Re-exports from another module
     are barrel-only (`export *` and `export { X } from`). Barrels
     (`index.ts`) and type-collection files (`type.ts` / `types.ts`) are
     exempt.

  2. Singular file names. Applies to `foliplus/js/*.ts`, every Python module
     under (`foliplus/**/*.py`) and build-tool modules
     (`script/**/*.{mjs,cjs,js,py}`). A trailing `-s` is the plural signal,
     so singular nouns that end in `-s` (pelias, focus, canvas, EventBus,
     args, css, ...) need an exact `PLURAL_WHITELIST` entry. A Python mirror
     test reuses its subject's entry: the leading `test_` names the test,
     not the noun, so it is stripped first — `test_arg_alias.py` is judged
     as `arg_alias` and needs no second entry.

  3. American spelling in identifiers and string literals (colour → color,
     normalise → normalize, ...). Comments (English prose) are exempt.
     Identifiers are matched by word segment: snake_case ``_`` and camelCase
     boundaries are split first, so ``normalise_face_keys`` and
     ``normaliseFaceKeys`` are caught, while a longer word that merely
     contains a British substring (``abnormal``) is not flagged. Python files
     are checked on ``tokenize.NAME`` tokens only (see
     ``check_python_spelling``): string literals, docstrings and comments are
     exempt, so data values like ``"colour"`` and this file's own mapping
     keys never self-flag.

  4. CSS custom properties must carry the `--foliplus-` namespace prefix
     AND definitions must live in `token.css`. A bare `--token` breaks the
     namespace contract; a `--foliplus-x: value` outside `token.css`
     fragments the single source of truth. Both are rejected in
     declarations, `var()` references, and JS string literals alike.

  5. File and sibling-directory name collision. `ui/focus.ts` next to
     `ui/focus/` makes `./focus.js` and `./focus/index.js` resolve to
     different modules — B-type stutter. Both creation directions are
     caught: `foo.ts` + `foo/` (file lands on a directory) and
     `foo/index.ts` + `foo.ts` (dir lands on a file — the reverse
     refactor). Move the file into the directory (as its `index.ts`) or
     rename it.

Note: `function` declarations and inline exports (`export const x`) are
covered by eslint's `func-style` and `no-restricted-syntax` rules — see
`config/eslint/base.mjs`. This script does not duplicate them.

Check-only: reports violations with `file:line: message` and exits 1 if
any. Cannot auto-fix — refactor in the editor.

Usage (called by pre-commit, filenames as arguments):
    python script/check/style_check.py file1 file2 ...
"""

from __future__ import annotations

import io
import re
import sys
import tokenize
from pathlib import Path

# Rule 1: export blocks. `export { ... }` (value) vs `export type { ... }` (type).
BLOCK_EXPORT_RE = re.compile(r"^\s*export\s+(type\s+)?\{")
# Re-export from another module (`export { X } from "./x.js"`).
RE_EXPORT_RE = re.compile(r"^\s*export\s+(?:type\s+)?\{[^}]*\}\s+from\b")
STAR_EXPORT_RE = re.compile(r"^\s*export\s+\*\s+from\b")
# Inline `type X` mixed into a value export: `export { a, type B, c }`.
INLINE_TYPE_IN_EXPORT_RE = re.compile(r"\btype\s+[A-Za-z_$][\w$]*")

# Rule 2: plural detection whitelist (proper nouns / abbreviations / verbs).
# Sorted; add new entries alphabetically. Every entry is load-bearing: the
# rule only reports names ending in `-s`, so an entry without that suffix
# can never fire and is rejected by the tests. Python mirror tests are not
# listed here — `test_` is stripped before the check, so `test_arg_alias.py`
# is judged as `arg_alias` and reuses that entry.
PLURAL_WHITELIST = {
    "arg_alias",  # singular noun phrase (argument alias), not a plural
    "args",
    "canvas",
    "chassis",  # singular noun (marker chassis), not a plural
    "compress",  # verb (script/build/compress.mjs), not a plural noun
    "css",
    "dismiss",  # verb (ui/dismiss.ts), not a plural noun
    "eventbus",
    "focus",
    "js",
    "pelias",
    "ts",
}

# Rule 3: American spelling — identifiers and string literals only.
# Comments are exempt (English prose). Lowercase keys; matching is
# case-insensitive with word boundaries.
BRITISH_TO_AMERICAN = {
    "colour": "color",
    "colours": "colors",
    "coloured": "colored",
    "colouring": "coloring",
    "colourful": "colorful",
    "recolour": "recolor",
    "recoloured": "recolored",
    "normalise": "normalize",
    "normalised": "normalized",
    "normalises": "normalizes",
    "normalising": "normalizing",
    "normaliser": "normalizer",
    "normalisers": "normalizers",
    "behaviour": "behavior",
    "behaviours": "behaviors",
    "centre": "center",
    "centres": "centers",
    "centred": "centered",
    "centring": "centering",
    "honoured": "honored",
    "honouring": "honoring",
    "recognised": "recognized",
    "recognise": "recognize",
    "recognises": "recognizes",
    "neighbour": "neighbor",
    "neighbours": "neighbors",
}
BRITISH_RE = re.compile(
    r"(?<![\w$])(?:"
    + "|".join(sorted(BRITISH_TO_AMERICAN, key=len, reverse=True))
    + r")(?![\w$])",
    re.IGNORECASE,
)

# Identifier tokens (TS) and NAME tokens (Python) are matched per word
# segment: split on ``_``/``$`` and on camelCase boundaries (lower/digit ->
# upper, and acronym -> Capitalized word), then look each segment up in the
# map. This catches ``normalise_face_keys``, ``normaliseFaceKeys`` and
# ``TestNormaliseFill`` that the plain word-boundary regex above misses,
# because ``_`` and letters are both ``\w``.
IDENTIFIER_RE = re.compile(r"[A-Za-z_$][\w$]*")
_CAMEL_BOUNDARY_RE = re.compile(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])")


def identifier_segments(name: str) -> list[str]:
    """Split an identifier into word segments on ``_``/``$`` and camelCase."""
    segments: list[str] = []
    for part in re.split(r"[_\$]", name):
        if part:
            segments.extend(s for s in _CAMEL_BOUNDARY_RE.split(part) if s)
    return segments


def _spelling_violation(word: str, segment: str) -> tuple[int, str]:
    fix = BRITISH_TO_AMERICAN[segment.lower()]
    return (0, f"British spelling `{word}` — use `{fix}`")


# File-name exemptions for Rule 1 (barrel + type-collection).
BARREL_RE = re.compile(r"(^|/)index\.ts$")
TYPE_FILE_RE = re.compile(r"(^|/)types?\.ts$")

# Rule 4: CSS custom properties must be namespaced as --foliplus-* AND
# definitions must live in token.css. Matches any `--name` custom property in
# declarations, `var()` calls, and JS string literals. The guard on foliplus/*
# source keeps the host-page override surface namespaced; test files are out
# of scope. Definitions outside token.css are rejected — the single source of
# truth for tokens is token.css, organized by tier with section comments.
BARE_CUSTOM_PROPERTY_RE = re.compile(r"--[a-zA-Z][\w-]*")
FOLIPLUS_PREFIX = "--foliplus-"
TOKEN_CSS = "foliplus/css/common/token.css"
# After a --foliplus-* name, optional whitespace then a colon = a definition.
DEFINITION_RE = re.compile(r"\s*:")


def check_custom_property_prefix(
    lines: list[str], filename: str = ""
) -> list[tuple[int, str]]:
    """Rule 4: report bare (non-`--foliplus-`) custom property names, and
    definitions outside token.css."""
    violations: list[tuple[int, str]] = []
    is_token = filename.endswith("token.css")
    for lineno, raw in enumerate(lines, 1):
        for m in BARE_CUSTOM_PROPERTY_RE.finditer(raw):
            name = m.group(0)
            if name.startswith(FOLIPLUS_PREFIX):
                # Definition = property name followed by optional whitespace + colon.
                if not is_token and DEFINITION_RE.match(raw, m.end()):
                    violations.append(
                        (
                            lineno,
                            f"CSS custom property definition `{name}` must live in {TOKEN_CSS} — move it there with its tier section.",
                        )
                    )
                continue
            violations.append(
                (
                    lineno,
                    f"CSS custom property `{name}` is missing the "
                    f"`--foliplus-` prefix — rename to `--foliplus-{name[2:]}`",
                )
            )
    return violations


def _scan_line(line: str, in_block: bool, blank_strings: bool) -> tuple[str, bool]:
    """Scan one line for comments and strings, returning (code, in_block).

    Both callers share this single pass:
      - ``strip_comments_and_strings`` blanks string contents and truncates
        at a ``//`` line comment — used to keep export matching honest.
      - ``strip_comments_line`` keeps string literals verbatim (their content
        is checked for spelling) and tracks ``/* */`` block comments across
        lines.
    ``in_block`` is True when the previous line opened a block comment that
    this line continues; its value is carried through and returned.
    """
    out: list[str] = []
    i = 0
    n = len(line)
    while i < n:
        c = line[i]
        if in_block:
            if c == "*" and i + 1 < n and line[i + 1] == "/":
                i += 2
                in_block = False
            else:
                i += 1
            continue
        if c in "\"'`":
            quote = c
            out.append(" " if blank_strings else c)
            i += 1
            while i < n and line[i] != quote:
                if line[i] == "\\" and i + 1 < n:
                    if not blank_strings:
                        out.append(line[i : i + 2])
                    i += 2
                    continue
                out.append(" " if blank_strings else line[i])
                i += 1
            if i < n:
                out.append(" " if blank_strings else line[i])
                i += 1
            continue
        if c == "/" and i + 1 < n:
            if line[i + 1] == "/":
                break
            if line[i + 1] == "*":
                i += 2
                in_block = True
                continue
        out.append(c)
        i += 1
    return "".join(out), in_block


def strip_comments_and_strings(line: str) -> str:
    """Blank out comments and string literals so brace counting and export
    matching aren't confused by `// export { }` or `"{"`."""
    code, _ = _scan_line(line, False, True)
    return code


def strip_comments_line(line: str, in_block: bool) -> tuple[str, bool]:
    """Strip comments from one line, tracking multi-line block comments.

    String literals are kept verbatim so spelling checks cover user-facing
    strings. Returns (code, in_block_after_line) — `in_block` tells the
    caller whether the previous line opened a `/*` that this line continues.
    """
    return _scan_line(line, in_block, False)


def check_spelling(lines: list[str]) -> list[tuple[int, str]]:
    """Rule 3 (TS/CSS): British spellings in identifiers and string literals.

    Two passes per line, sharing the one ``BRITISH_TO_AMERICAN`` map:

    - identifiers: every identifier token is split into segments
      (``normalise_face_keys`` -> ``normalise``/``face``/``keys``,
      ``TestNormaliseFill`` -> ``Test``/``Normalise``/``Fill``) and each
      segment is looked up, so compound names are caught without flagging a
      longer word that merely contains a British substring (``abnormal``).
    - strings: the legacy word-boundary scan still covers string-literal
      prose (``"pick a colour"``). Identifier segments inside strings are
      not double-reported — the word scan already covers them.
    """
    violations: list[tuple[int, str]] = []
    in_block = False
    for lineno, raw in enumerate(lines, 1):
        code, in_block = strip_comments_line(raw, in_block)
        for m in IDENTIFIER_RE.finditer(code):
            for segment in identifier_segments(m.group(0)):
                if segment.lower() in BRITISH_TO_AMERICAN:
                    _, message = _spelling_violation(segment, segment)
                    violations.append((lineno, message))
        # String-literal prose: whole-word scan over the same code. Skip a
        # match already reported as an identifier segment on this line so a
        # bare `colour` is not counted twice.
        reported = {msg for ln, msg in violations if ln == lineno}
        for m in BRITISH_RE.finditer(code):
            word = m.group(0)
            fix = BRITISH_TO_AMERICAN[word.lower()]
            message = f"British spelling `{word}` — use `{fix}`"
            if message not in reported:
                violations.append((lineno, message))
    return violations


def check_python_spelling(filepath: str) -> list[tuple[int, str]]:
    """Rule 3 (Python): British spellings in ``tokenize.NAME`` identifiers.

    Only NAME tokens are inspected, split into segments like the TS path.
    STRING tokens (including docstrings) and COMMENT tokens are skipped by
    construction, so data values (``"colour"``), prose and this file's own
    ``"normalise"`` mapping keys are exempt. A file that fails to tokenize
    degrades to no violations (other linters own syntax errors); the
    pre-commit hook must never crash on a half-written file.
    """
    try:
        source = Path(filepath).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return []
    violations: list[tuple[int, str]] = []
    try:
        tokens = tokenize.generate_tokens(io.StringIO(source).readline)
        for tok in tokens:
            if tok.type != tokenize.NAME:
                continue
            for segment in identifier_segments(tok.string):
                if segment.lower() in BRITISH_TO_AMERICAN:
                    _, message = _spelling_violation(segment, segment)
                    violations.append((tok.start[0], message))
    except (tokenize.TokenError, IndentationError, SyntaxError):
        return violations
    return violations


def check_export_blocks(lines: list[str], filepath: str) -> list[tuple[int, str]]:
    """Rule 1: report files with >1 value export block, inline type in a
    value export, or re-exports in non-barrel files."""
    violations: list[tuple[int, str]] = []
    basename = Path(filepath).name
    if BARREL_RE.search(basename) or TYPE_FILE_RE.search(basename):
        return violations  # barrel / type-collection — exempt

    value_blocks = 0
    type_blocks = 0
    first_value_lineno = 0
    first_type_lineno = 0

    for lineno, raw in enumerate(lines, 1):
        stripped = strip_comments_and_strings(raw).strip()

        # Re-export from another module.
        #   `export { X } from "./x.js"`   — value re-export, barrel-only.
        #   `export type { X } from "./x"` — type re-export, allowed in
        #     non-barrels as the single type block (e.g. layerFactory.ts).
        if STAR_EXPORT_RE.match(stripped):
            violations.append(
                (
                    lineno,
                    "`export * from` in non-barrel file — use a barrel (`index.ts`)",
                )
            )
            continue
        if RE_EXPORT_RE.match(stripped):
            is_type_reexport = stripped.startswith("export type")
            if is_type_reexport:
                if type_blocks == 0:
                    first_type_lineno = lineno
                type_blocks += 1
            else:
                violations.append(
                    (
                        lineno,
                        "`export { ... } from` (value re-export) in non-barrel "
                        "file — collect symbols locally or move to `index.ts`",
                    )
                )
            continue

        m = BLOCK_EXPORT_RE.match(stripped)
        if m:
            is_type = bool(m.group(1))
            if is_type:
                if type_blocks == 0:
                    first_type_lineno = lineno
                type_blocks += 1
            else:
                if INLINE_TYPE_IN_EXPORT_RE.search(stripped):
                    violations.append(
                        (
                            lineno,
                            "inline `type X` in value export — split into "
                            "`export { ... }` then `export type { ... }`",
                        )
                    )
                if value_blocks == 0:
                    first_value_lineno = lineno
                value_blocks += 1
            continue

    if value_blocks > 1:
        violations.append(
            (
                first_value_lineno,
                f"{value_blocks} value export blocks — collapse into one "
                "`export { a, b, c }` block at file end",
            )
        )
    if type_blocks > 1:
        violations.append(
            (
                first_type_lineno,
                f"{type_blocks} type export blocks — collapse into one "
                "`export type { ... }` block",
            )
        )

    return violations


# Extensions whose basenames are checked for plural names (rule 2).
NAME_CHECK_EXTS = (".ts", ".mjs", ".cjs", ".js", ".py")

#: Python mirror tests are named ``test_<stem>.py`` (see
#: ``test/python/guard/test_path_mirror.py``). The prefix names the test, not
#: the noun, so it is normalized away before the plural check; without this
#: every whitelisted singular noun needed a second ``test_<noun>`` entry.
TEST_NAME_PREFIX = "test_"


def check_plural_names(filepath: str) -> list[tuple[int, str]]:
    """Rule 2: report plural-looking file names (basename only).

    A Python mirror test is judged as its subject: the leading ``test_`` is
    stripped before the whitelist lookup and the ``-s`` test, so
    ``test_arg_alias.py`` passes on the ``arg_alias`` entry while
    ``test_arg_aliases.py`` stays RED. The prefix is Python-only — JS/TS
    tests are ``<stem>.test.ts`` — so the other extensions keep the old
    behaviour.
    """
    violations: list[tuple[int, str]] = []
    basename = Path(filepath).name
    base = basename
    extension = ""
    for known in NAME_CHECK_EXTS:
        if basename.lower().endswith(known):
            base = basename[: -len(known)]
            extension = known
            break
    lower = base.lower()
    if extension == ".py" and lower.startswith(TEST_NAME_PREFIX):
        lower = lower[len(TEST_NAME_PREFIX) :]
    if lower in PLURAL_WHITELIST:
        return violations
    # Compound basenames whose last segment is an allowed abbreviation
    # (`merge-css`, `bundle-size` is not — size is not whitelisted) are
    # not plurals: the trailing `s` belongs to the abbreviation. The split
    # runs on the normalized name, so a mirror of `merge-css` passes too.
    last = lower.rsplit("-", 1)[-1]
    if last in PLURAL_WHITELIST:
        return violations
    if lower.endswith("s"):
        violations.append((0, f"name `{base}` looks plural — use singular"))
    return violations


def _btype_message(module: str, sibling: str) -> str:
    """Shared wording for a file/dir name collision (B-type stutter)."""
    return (
        f"`{module}` and {sibling} share a name — `./{module}.js` and "
        f"`./{module}/index.js` resolve to different modules; move the "
        f"file into the dir or rename it"
    )


def check_sibling_dir_collision(filepath: str) -> list[tuple[int, str]]:
    """Rule 5: report files whose name collides with a sibling dir.

    B-type stutter: ``ui/focus.ts`` next to ``ui/focus/`` makes ``./focus.js``
    and ``./focus/index.js`` resolve to different modules. Two directions —
    pre-commit only sees changed files, so the reverse creation order must
    also be caught:

    Direction 1: file basename matches a sibling directory in the same
        directory (``foo.ts`` + ``foo/``).
    Direction 2: this file's own directory basename matches a sibling
        source file one level up (``foo/index.ts`` + ``foo.ts``).

    Barrels (``foo/index.ts``) are naturally exempt from direction 1 —
    their basename is ``index``, never ``foo`` — but direction 2 still
    guards them, which is the whole point (the ``focus.ts`` → ``focus/``
    refactor is exactly the reverse direction).
    """
    path = Path(filepath)
    directory = path.parent
    base = path.stem
    has_dir = str(directory) not in ("", ".")

    sibling_dir = directory / base if has_dir else Path(base)
    if sibling_dir.is_dir():
        return [(0, _btype_message(base, f"sibling dir `{base}/`"))]

    if has_dir:
        parent = directory.parent
        dir_name = directory.name
        if dir_name and str(parent) not in ("", "."):
            for ext in (".ts", ".js"):
                sibling_file = parent / f"{dir_name}{ext}"
                if sibling_file.is_file():
                    return [(0, _btype_message(dir_name, f"dir `{dir_name}/`"))]

    return []


def check_file(filepath: str) -> list[tuple[int, str]]:
    try:
        lines = Path(filepath).read_text(encoding="utf-8").splitlines(keepends=True)
    except (OSError, UnicodeDecodeError):
        return []

    if filepath.endswith(".css"):
        # CSS: the whole line is scanned — declarations, `var()` references,
        # and comments alike, since a bare token anywhere is a namespace break.
        return check_custom_property_prefix(lines, filepath)

    # TS: check custom properties only in code (string literals), not comment
    # prose, so an em-dash or a descriptive "the --x token" note is exempt.
    code_lines: list[str] = []
    in_block = False
    for raw in lines:
        code, in_block = strip_comments_line(raw, in_block)
        code_lines.append(code)

    return (
        check_export_blocks(lines, filepath)
        + check_plural_names(filepath)
        + check_spelling(lines)
        + check_custom_property_prefix(code_lines, filepath)
        + check_sibling_dir_collision(filepath)
    )


def main() -> int:
    if len(sys.argv) < 2:
        return 0

    total = 0
    for filepath in sys.argv[1:]:
        if filepath.endswith(".css") or filepath.endswith(".ts"):
            violations = check_file(filepath)
        elif filepath.endswith(".py"):
            # Python modules: singular names + Rule 3 on NAME tokens only.
            # The TS rules (export blocks, custom properties, sibling-dir)
            # deliberately do NOT apply to .py — running check_file here
            # would explode unrelated violations across the test tree.
            violations = check_plural_names(filepath) + check_python_spelling(filepath)
        elif filepath.endswith((".mjs", ".cjs", ".js")):
            # Script modules: singular names only.
            violations = check_plural_names(filepath)
        else:
            continue
        for lineno, msg in violations:
            loc = f"{filepath}:{lineno}" if lineno else filepath
            print(f"{loc}: {msg}")
            total += 1

    if total:
        print(
            f"\n{total} code-style violation(s). Rules: (1) one value export "
            "block at file end + optional `export type { ... }`, "
            "(2) singular file names, (3) American spelling in code/strings, "
            "(4) CSS custom properties namespaced as `--foliplus-*` with "
            "definitions in `token.css`, (5) file/sibling-dir name collision. "
            "Function declarations and inline exports are covered by eslint "
            "(func-style, no-restricted-syntax).",
            file=sys.stderr,
        )
        return 1

    return 0


if __name__ == "__main__":
    sys.exit(main())
