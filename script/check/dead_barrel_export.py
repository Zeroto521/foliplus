#!/usr/bin/env python3
"""Detect dead exports and marker-contract violations in foliplus/js.

Two checks share this hook (no new dependency, no new pre-commit action):

1. Export graph: scans every production .ts under foliplus/js - barrels,
   type collections, and regular modules - for named re-exports, star
   re-exports, export type lists, and inline definitions. It builds a
   (file, symbol) dependency graph across production and test .ts files
   and reports exports with no reachable consumer. A consumer imports the
   symbol (a bare re-export is not consumption) and is a real code file,
   test file, or a Python string reference. Barrel chains are resolved by BFS.

2. JSDoc marker contracts: declarations explicitly tagged @internal must
   have at least one code reference outside their declaration file, and
   declarations tagged @public must be listed in the LayerAPI public
   surface registry (under foliplus/js/core/layer). Untagged
   declarations are not checked. Comments and string contents never count
   as references; the declaration file itself never counts (a method
   calling itself is not a consumer), and neither is a bare re-export in
   another file: forwarding is not using. References from test/js DO count:
   the guard targets repo-wide zero-reference dead code, so test-only
   seams remain legal. This is the boundary between a dead declaration
   and a test fixture surface.

Known limits (deliberate; this hook does no TypeScript symbol analysis):
- Reference counting is identifier-level text matching, not symbol resolution.
  An unrelated same-named identifier in another file can satisfy @internal,
  and a same-named LayerAPI member can satisfy @public.
- A reference is counted per file, not per call site: a test that merely
  mentions the name is a consumer, by design.
- A JSDoc block followed by an intervening line or block comment is not
  associated with the declaration, so its marker is missed.
- Template literal contents, including `${expressions}`, are masked
  with strings; a sole consumer inside one is not seen (a false RED).

Exemptions from the export graph (Python Jinja loads these at runtime):
- 8 IIFE component entry index.ts files (contain new XxxControl(...))
- config-schema.ts (the Python _config_schema package reads it)

Usage (called by pre-commit with pass_filenames: false):
    python script/check/dead_barrel_export.py
"""

from __future__ import annotations

import builtins
import keyword
import re
import sys
from collections import defaultdict, deque
from pathlib import Path
from typing import NamedTuple

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parents[1]

# Directories to scan for .ts files (graph construction).
TS_SCAN_DIRS = ("foliplus/js", "test/js")
# Python directory for symbol string references.
PY_SCAN_DIR = "foliplus"

# Hard-coded exemptions.
CONFIG_SCHEMA = "foliplus/js/config-schema.ts"

# Directory that holds one sub-directory per control; each control's IIFE entry
# is its ``index.ts``. Enumerating the directory (rather than trusting a regex
# against file content) means renaming a control or adding a ninth one is picked
# up automatically -- a content regex would silently stop matching and the
# renamed entry would be reported as a dead export.
CONTROL_DIR = "foliplus/js/control"

# Public-surface registry: the LayerAPI members a host may rely on. A
# @public declaration must be named here; the registry is the interface
# itself so the contract has a single source in TypeScript. Its file moved
# during the layer type split, so discover it under core/layer instead of
# pinning a path that goes stale on the next relocation.
PUBLIC_SURFACE_DIR = "foliplus/js/core/layer"
PUBLIC_SURFACE_TYPE = "LayerAPI"


def _control_entry_paths() -> set[str]:
    """Return the repo-relative ``index.ts`` path of every shipped control.

    Reads the directory so the set is discovered, not maintained by hand. A
    control directory that exists but has no ``index.ts`` is skipped (it is
    not an IIFE entry); a renamed control therefore changes the set in the
    same commit as the rename, keeping the exemption honest.
    """
    root = REPO_ROOT / CONTROL_DIR
    if not root.is_dir():
        return set()
    return {
        (CONTROL_DIR + "/" + child.name + "/index.ts")
        for child in sorted(root.iterdir())
        if child.is_dir() and (child / "index.ts").is_file()
    }


# ---------------------------------------------------------------------------
# Path helpers (pure-pathlib replacements for os.path.normpath / os.path.relpath)
# ---------------------------------------------------------------------------


def _normpath(path: str | Path) -> Path:
    """Lexically normalise a path (collapse ``.``/``..``) without touching disk.

    Mirrors ``os.path.normpath`` for the relative/absolute paths used here:
    leading ``..`` segments are preserved, inner ``..`` collapse a parent.
    """
    p = Path(path)
    anchor = p.anchor
    parts: list[str] = []
    for part in p.parts:
        if part == "..":
            if parts and parts[-1] != ".." and parts[-1] != anchor:
                parts.pop()
            elif parts and parts[-1] == anchor:
                # Clamped at the root/drive anchor: a leading ".." cannot
                # escape it (os.path.normpath keeps the anchor).
                continue
            else:
                parts.append(part)
        else:
            parts.append(part)
    return Path(*parts)


def _relpath(path: str | Path, base: str | Path) -> str:
    """Return *path* relative to *base*, forward-slash separated.

    Mirrors ``os.path.relpath(path, base).replace(os.sep, "/")``.
    """
    return Path(path).relative_to(Path(base)).as_posix()


# IIFE entry detection: ``new XxxControl(...)`` at the file bottom.
IIFE_ENTRY_RE = re.compile(r"new\s+\w+Control\s*\(")

# ---------------------------------------------------------------------------
# Regex patterns for parsing TS imports/exports
# ---------------------------------------------------------------------------

# Named import: `import { X, Y as Z } from "./g.js"` (with optional `type`)
IMPORT_NAMED_RE = re.compile(
    r'import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+["\']([^"\']+)["\'];?',
    re.MULTILINE | re.DOTALL,
)
# Star import: `import * as ns from "./g.js"`
IMPORT_STAR_RE = re.compile(
    r'import\s+\*\s+as\s+\w+\s+from\s+["\']([^"\']+)["\'];?',
    re.MULTILINE | re.DOTALL,
)
# Default import: `import X from "./g.js"`
IMPORT_DEFAULT_RE = re.compile(
    r'import\s+(?!type\b)(?!type\s*\{)(\w+)\s+from\s+["\']([^"\']+)["\'];?',
    re.MULTILINE,
)

# Named re-export: `export { X, Y as Z } from "./g.js"` (with optional `type`)
EXPORT_RE_EXPORT_RE = re.compile(
    r'export\s+(?:type\s+)?\{([^}]+)\}\s+from\s+["\']([^"\']+)["\'];?',
    re.MULTILINE | re.DOTALL,
)
# Star re-export: `export * from "./g.js"`
EXPORT_STAR_RE = re.compile(
    r'export\s+\*\s+from\s+["\']([^"\']+)["\'];?',
    re.MULTILINE | re.DOTALL,
)
# Named export (no `from`): `export { X, Y }` or `export type { X }`
EXPORT_NAMED_RE = re.compile(
    r"export\s+(?:type\s+)?\{([^}]+)\}\s*(?!\s*from)",
    re.MULTILINE | re.DOTALL,
)
# Inline export: `export const X`, `export function X`, `export class X`,
# `export interface X`, `export type X`, `export enum X`
INLINE_EXPORT_RE = re.compile(
    r"export\s+(?:const|let|var|function|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)",
    re.MULTILINE,
)

# ---------------------------------------------------------------------------
# Comment / string stripping for parsing
# ---------------------------------------------------------------------------


def strip_for_parsing(text: str) -> str:
    """Strip comments only (preserve string contents for import paths).

    Preserves newlines so line numbers survive. Strings are kept verbatim
    so import/export specifiers (``"./g.js"``) remain parseable.
    """
    result: list[str] = []
    i = 0
    n = len(text)
    in_block = False
    in_string: str | None = None
    while i < n:
        c = text[i]
        if in_block:
            if c == "*" and i + 1 < n and text[i + 1] == "/":
                result.append("  ")
                i += 2
                in_block = False
            else:
                result.append("\n" if c == "\n" else " ")
                i += 1
            continue
        if in_string:
            result.append(c)
            if c == "\\" and i + 1 < n:
                result.append(text[i + 1])
                i += 2
                continue
            if c == in_string:
                in_string = None
            i += 1
            continue
        if c in "\"'`":
            in_string = c
            result.append(c)
            i += 1
            continue
        if c == "/" and i + 1 < n:
            if text[i + 1] == "/":
                # Replace line comment with spaces (preserve length for offsets).
                result.append("  ")
                i += 2
                while i < n and text[i] != "\n":
                    result.append(" ")
                    i += 1
                # Preserve the newline so line numbers survive.
                if i < n:
                    result.append("\n")
                    i += 1
                continue
            if text[i + 1] == "*":
                result.append("  ")
                i += 2
                in_block = True
                continue
        result.append(c)
        i += 1
    return "".join(result)


# ---------------------------------------------------------------------------
# JSDoc marker contracts
# ---------------------------------------------------------------------------

JSDOC_RE = re.compile(r"/\*\*(.*?)\*/", re.DOTALL)
MARKER_RE = re.compile(r"@(internal|public)\b")
EXPORT_LIST_RE = re.compile(r"^\s*export\s+(?:type\s+)?\{([^}]*)\}")
_DECL_MODIFIERS = (
    r"(?:export|declare|default|abstract|public|private|protected|"
    r"static|readonly|async|override|accessor)\s+"
)
_DECL_KEYWORDS = frozenset(
    {"const", "let", "var", "function", "class", "interface", "type", "enum"}
)
_DECL_START_RE = re.compile(
    r"^\s*(?:"
    + _DECL_MODIFIERS
    + r")*(?:(?:const|let|var|function|class|interface|type|enum)\s+)?"
    r"([A-Za-z_$][\w$]*)"
)
_DECL_KEYWORD_RE = re.compile(
    r"^\s*(?:(?:export|declare|default|abstract|public|private|protected|"
    r"static|readonly|async|override|accessor)\s+)*"
    r"(?:const|let|var|function|class|interface|type|enum)\b"
)
_DECL_CONTINUATION = ("(", "<", "=", "?", ":", ";", "{", ",", "=>")
_PUBLIC_MEMBER_RE = re.compile(r"^\s*(?:readonly\s+)?([A-Za-z_$][\w$]*)\s*[?:(=]")
_STRING_QUOTES = chr(34) + chr(39) + chr(96)
# A bare re-export only forwards a name; it is not a use. The export graph
# already excludes it from the sink set, so the marker check must too.
REEXPORT_STMT_RE = re.compile(
    r"export\s+(?:type\s+)?\{[^}]*\}\s*(?:\bfrom\b[^\n;]*)?;?"
    r"|export\s+\*\s*\bfrom\b[^\n;]*;?",
    re.MULTILINE | re.DOTALL,
)


class MarkedDeclaration(NamedTuple):
    """A declaration carrying an explicit JSDoc marker.

    kind is "internal" or "public"; filepath is repo-relative so diagnostics
    are stable regardless of the checkout location.
    """

    name: str
    kind: str
    line: int
    filepath: str


def mask_string_contents(text: str) -> str:
    """Blank string-literal contents while preserving code and line numbers.

    Applied after comment stripping so a name mentioned only in a log message
    is not mistaken for a code reference. Template expressions are blanked
    with the rest of the literal (a deliberate conservative choice: missing
    a consumer is preferable to inventing one).
    """
    out: list[str] = []
    quote: str | None = None
    i = 0
    while i < len(text):
        c = text[i]
        if quote is not None:
            if c == "\\" and i + 1 < len(text):
                out.append("  ")
                i += 2
                continue
            if c == quote:
                quote = None
                out.append(c)
            else:
                out.append("\n" if c == "\n" else " ")
            i += 1
            continue
        if c in _STRING_QUOTES:
            quote = c
        out.append(c)
        i += 1
    return "".join(out)


def code_for_references(text: str) -> str:
    """Code-only view of a .ts file used for marker reference counting.

    Re-export statements are blanked: forwarding a name is not consuming it,
    matching the export graph's own definition of a sink.
    """
    code = mask_string_contents(strip_for_parsing(text))
    return REEXPORT_STMT_RE.sub(lambda m: re.sub(r"[^\n]", " ", m.group(0)), code)


def _decl_names_after(text: str, end: int) -> list[str]:
    """Names declared immediately after a JSDoc block ending at offset *end*."""
    tail = text[end : end + 600]
    stripped = tail.lstrip()
    if not stripped or stripped[0] in "*/#@":
        return []
    export_list = EXPORT_LIST_RE.match(stripped)
    if export_list:
        return [local for local, _source in _parse_symbol_list(export_list.group(1))]
    line = stripped.split("\n", 1)[0].strip()
    match = _DECL_START_RE.match(line)
    if match is None:
        return []
    name = match.group(1)
    if name in _DECL_KEYWORDS:
        return []
    rest = line[match.end() :].lstrip()
    if rest and not rest.startswith(_DECL_CONTINUATION):
        return []
    if not rest and _DECL_KEYWORD_RE.match(line) is None:
        return []
    return [name]


def parse_marked_declarations(
    filepath: str, text: str, repo_root: str
) -> list[MarkedDeclaration]:
    """Find declarations whose JSDoc block carries @internal or @public."""
    rel = _relpath(filepath, repo_root)
    found: list[MarkedDeclaration] = []
    if not rel.startswith("foliplus/js/"):
        return found
    for match in JSDOC_RE.finditer(text):
        marker = MARKER_RE.search(match.group(1))
        if marker is None:
            continue
        lineno = _line_of_offset(text, match.start())
        for name in _decl_names_after(text, match.end()):
            found.append(MarkedDeclaration(name, marker.group(1), lineno, rel))
    return found


def collect_public_surface(repo_root: str) -> set[str]:
    """Read the LayerAPI member names that form the public-surface registry.

    Searches every .ts under core/layer so relocating the interface does not
    silently turn every @public declaration into a violation.
    """
    root = Path(repo_root) / PUBLIC_SURFACE_DIR
    if not root.is_dir():
        return set()
    header = re.compile(
        r"(?:export\s+)?(?:interface|type)\s+"
        + re.escape(PUBLIC_SURFACE_TYPE)
        + r"\b[^\{]*\{"
    )
    owners: list[tuple[str, str, re.Match[str]]] = []
    for path in sorted(root.rglob("*.ts")):
        try:
            candidate = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        candidate_code = code_for_references(candidate)
        found = header.search(candidate_code)
        if found is not None:
            owners.append((_relpath(str(path), repo_root), candidate_code, found))
    if len(owners) > 1:
        names = ", ".join(name for name, _code, _match in owners)
        raise ValueError(
            f"duplicate LayerAPI registry declarations at {names} — "
            "keep exactly one public-surface owner and delete or rename the others"
        )
    if not owners:
        return set()
    _owner, code, match = owners[0]
    depth = 0
    end = -1
    for index in range(match.end() - 1, len(code)):
        if code[index] == "{":
            depth += 1
        elif code[index] == "}":
            depth -= 1
            if depth == 0:
                end = index
                break
    if end == -1:
        return set()
    names: set[str] = set()
    for line in code[match.end() : end].splitlines():
        member = _PUBLIC_MEMBER_RE.match(line)
        if member:
            names.add(member.group(1))
    return names


def find_marker_violations(
    marked: dict[str, list[MarkedDeclaration]],
    reference_texts: dict[str, str],
    public_surface: set[str],
    repo_root: str,
) -> list[tuple[str, MarkedDeclaration, str]]:
    """Check every marked declaration against its contract.

    @internal needs at least one code reference outside its own file (tests
    count); @public needs an entry in the LayerAPI registry. A bare re-export
    counts as code, but comments and string contents were already blanked.
    """
    violations: list[tuple[str, MarkedDeclaration, str]] = []
    for filepath, declarations in marked.items():
        for decl in declarations:
            if decl.kind == "public":
                if decl.name not in public_surface:
                    violations.append(
                        (decl.filepath, decl, "not registered in the public surface")
                    )
                continue
            pattern = re.compile(r"\b" + re.escape(decl.name) + r"\b")
            consumed = False
            for other, code in reference_texts.items():
                if other == filepath:
                    continue
                other_rel = _relpath(other, repo_root)
                if not (
                    other_rel.startswith("foliplus/js/")
                    or other_rel.startswith("test/js/")
                ):
                    continue
                if pattern.search(code):
                    consumed = True
                    break
            if not consumed:
                violations.append(
                    (decl.filepath, decl, "no consumer outside the declaration file")
                )
    return violations


# ---------------------------------------------------------------------------
# File analysis
# ---------------------------------------------------------------------------

# Per-file analysis result.
# exports: set of symbol names this file exports (defined or re-exported)
# exports_by_line: dict of symbol name → (line_no, export_kind)
#   export_kind: "define" | "re-export" | "star-re-export"
# named_imports: dict of symbol → (source_file, original_symbol)
#   original_symbol is the source-side name (differs from local on alias)
# star_imports: set of source files (import * as ns from ...)
# named_re_exports: dict of local_symbol → (source_file, source_symbol)
# star_re_exports: set of source files
# imports_any: set of all locally-imported symbol names (named + default)
# is_pure_barrel: True if file has only imports and re-exports (no code)
# is_iife_entry: True if file contains `new XxxControl(`
# is_test_file: True if in test/js/ or test/python/
# is_exempt: True if config-schema.ts


class FileAnalysis:
    __slots__ = (
        "filepath",
        "exports",
        "exports_by_line",
        "named_imports",
        "star_imports",
        "named_re_exports",
        "star_re_exports",
        "star_reexport_lines",
        "imports_any",
        "is_pure_barrel",
        "is_iife_entry",
        "is_test_file",
        "is_exempt",
        "is_barrel_scope",
    )

    def __init__(self, filepath: str):
        self.filepath = filepath
        self.exports: set[str] = set()
        # symbol → (lineno, kind) where kind ∈ {"define", "re-export", "star-re-export"}
        self.exports_by_line: dict[str, tuple[int, str]] = {}
        # local_symbol → (source_file, source_symbol)
        self.named_imports: dict[str, tuple[str, str]] = {}
        self.star_imports: set[str] = set()
        # local_symbol → (source_file, source_symbol)
        self.named_re_exports: dict[str, tuple[str, str]] = {}
        self.star_re_exports: set[str] = set()
        # source_file → lineno (for reporting star-reexported symbols)
        self.star_reexport_lines: dict[str, int] = {}
        # All locally-imported symbol names (for sink detection)
        self.imports_any: set[str] = set()
        self.is_pure_barrel = True
        self.is_iife_entry = False
        self.is_test_file = False
        self.is_exempt = False
        # Whether this file is in the barrel scan scope (index.ts or type.ts)
        self.is_barrel_scope = False


def _parse_symbol_list(text: str) -> list[tuple[str, str]]:
    """Parse a symbol list from ``{ X, Y as Z }`` → ``[(X, X), (Z, Y)]``.

    Returns list of (local_name, source_name) pairs.
    """
    pairs: list[tuple[str, str]] = []
    for part in text.split(","):
        part = part.strip()
        if not part:
            continue
        # Handle `type X` (inline type qualifier in named export)
        if part.startswith("type "):
            part = part[5:].strip()
        if " as " in part:
            source, local = [s.strip() for s in part.split(" as ", 1)]
            pairs.append((local, source))
        else:
            pairs.append((part, part))
    return pairs


def _line_of_offset(text: str, offset: int) -> int:
    """Return 1-based line number of an offset in text."""
    return text.count("\n", 0, offset) + 1


def parse_file(filepath: str, text: str, repo_root: str) -> FileAnalysis:
    """Parse a .ts file into a FileAnalysis."""
    fa = FileAnalysis(filepath)

    # Detect IIFE entry, test file, exempt file, barrel scope.
    # An IIFE entry is identified by path -- it is one of the per-control
    # ``index.ts`` files enumerated from ``control/`` -- with the content
    # regex as the fallback for a test fixture that synthesises an entry
    # outside the real tree. Path identity is what keeps a renamed control
    # from silently dropping out of the exemption.
    rel = _relpath(filepath, repo_root)
    fa.is_iife_entry = rel in _control_entry_paths() or bool(IIFE_ENTRY_RE.search(text))
    fa.is_test_file = rel.startswith("test/js/") or rel.startswith("test/python/")
    fa.is_exempt = rel == CONFIG_SCHEMA
    fa.is_barrel_scope = (
        rel in ("index.ts", "type.ts", "types.ts")
        or rel.endswith("/index.ts")
        or rel.endswith("/type.ts")
        or rel.endswith("/types.ts")
    )

    # Check if file is a pure barrel (only imports and re-exports)
    code = strip_for_parsing(text)

    # Remove import/export lines to check remaining code
    remaining = re.sub(
        r'import\s+(?:[^;]*|"[^"]*"|\'[^\']*\');?\s*',
        "",
        code,
        flags=re.MULTILINE | re.DOTALL,
    )
    remaining = re.sub(
        r'export\s+(?:\*|[^;]*|"[^"]*"|\'[^\']*\');?\s*',
        "",
        remaining,
        flags=re.MULTILINE | re.DOTALL,
    )
    remaining = re.sub(r"import\s", "", remaining)
    remaining = re.sub(r"export\s", "", remaining)
    remaining = re.sub(r"\s+", " ", remaining).strip()
    # A pure barrel has no remaining code
    fa.is_pure_barrel = remaining == ""

    # Parse named imports
    for m in IMPORT_NAMED_RE.finditer(code):
        symbols_text = m.group(1)
        specifier = m.group(2)
        source = _resolve_import(filepath, specifier, repo_root)
        if source is None:
            continue
        for local, source_sym in _parse_symbol_list(symbols_text):
            fa.named_imports[local] = (source, source_sym)
            fa.imports_any.add(local)

    # Parse star imports
    for m in IMPORT_STAR_RE.finditer(code):
        specifier = m.group(1)
        source = _resolve_import(filepath, specifier, repo_root)
        if source:
            fa.star_imports.add(source)

    # Parse default imports
    for m in IMPORT_DEFAULT_RE.finditer(code):
        local = m.group(1)
        specifier = m.group(2)
        source = _resolve_import(filepath, specifier, repo_root)
        if source:
            fa.named_imports[local] = (source, "default")
            fa.imports_any.add(local)

    # Parse named re-exports
    for m in EXPORT_RE_EXPORT_RE.finditer(code):
        symbols_text = m.group(1)
        specifier = m.group(2)
        source = _resolve_import(filepath, specifier, repo_root)
        if source is None:
            continue
        for local, source_sym in _parse_symbol_list(symbols_text):
            fa.named_re_exports[local] = (source, source_sym)
            fa.exports.add(local)
            if local not in fa.exports_by_line:
                fa.exports_by_line[local] = (
                    _line_of_offset(text, m.start()),
                    "re-export",
                )

    # Parse star re-exports
    for m in EXPORT_STAR_RE.finditer(code):
        specifier = m.group(1)
        source = _resolve_import(filepath, specifier, repo_root)
        if source:
            fa.star_re_exports.add(source)
            fa.star_reexport_lines[source] = _line_of_offset(text, m.start())

    # Parse named exports (no `from`)
    for m in EXPORT_NAMED_RE.finditer(code):
        symbols_text = m.group(1)
        for local, _ in _parse_symbol_list(symbols_text):
            fa.exports.add(local)
            if local not in fa.exports_by_line:
                fa.exports_by_line[local] = (
                    _line_of_offset(text, m.start()),
                    "define",
                )

    # Parse inline exports
    for m in INLINE_EXPORT_RE.finditer(code):
        sym = m.group(1)
        fa.exports.add(sym)
        if sym not in fa.exports_by_line:
            fa.exports_by_line[sym] = (
                _line_of_offset(text, m.start()),
                "define",
            )

    return fa


def _resolve_import(from_file: str, specifier: str, repo_root: str) -> str | None:
    """Resolve an import specifier to an absolute file path.

    Handles:
    - Relative paths: ``./x.js``, ``../x.js``
    - Path aliases: ``#platform/x.js``, ``#core/x.js``, ``#foliplus/x.js``
    - Extension: ``.js`` → ``.ts``
    - Directory: ``./x.js`` → ``./x/index.ts`` if x is a directory
    """
    if specifier.startswith("#platform/"):
        base = Path(repo_root) / "foliplus/js/platform"
        spec = specifier[len("#platform/") :]
    elif specifier.startswith("#core/"):
        base = Path(repo_root) / "foliplus/js/core"
        spec = specifier[len("#core/") :]
    elif specifier.startswith("#foliplus/"):
        base = Path(repo_root) / "foliplus/js"
        spec = specifier[len("#foliplus/") :]
    elif specifier.startswith("#control/"):
        # New component namespace (foliplus/js/control/), same shape as #core:
        # the barrel/type graph must resolve it or test-file consumer edges
        # vanish and live exports go spuriously dead.
        base = Path(repo_root) / "foliplus/js/control"
        spec = specifier[len("#control/") :]
    elif specifier.startswith("#ui/"):
        # The ui layer (foliplus/js/ui/), same shape as #common: the barrel
        # (#ui/index.js) re-exports the ui modules, so the graph must resolve
        # it or the barrel's re-exports are judged dead.
        base = Path(repo_root) / "foliplus/js/ui"
        spec = specifier[len("#ui/") :]
    elif specifier.startswith("#script/"):
        base = Path(repo_root) / "script"
        spec = specifier[len("#script/") :]
    elif specifier.startswith("./") or specifier.startswith("../"):
        base = Path(from_file).parent
        spec = specifier
    else:
        return None  # External module (e.g., "leaflet", "lodash")

    # Resolve the path
    full_path = _normpath(base / spec)

    # Try .ts extension (strip .js if present)
    if str(full_path).endswith(".js"):
        full_path = full_path.with_suffix("")

    # Try direct .ts file
    ts_path = Path(str(full_path) + ".ts")
    if ts_path.is_file():
        return str(_normpath(ts_path))

    # Try /index.ts (directory import)
    index_path = _normpath(full_path / "index.ts")
    if index_path.is_file():
        return str(index_path)

    return None


# ---------------------------------------------------------------------------
# Graph construction
# ---------------------------------------------------------------------------


def find_ts_files(repo_root: str) -> set[str]:
    """Find all .ts files in the scan directories."""
    files: set[str] = set()
    for subdir in TS_SCAN_DIRS:
        path = Path(repo_root) / subdir
        if path.is_dir():
            files.update(str(p) for p in path.rglob("*.ts"))
    return files


def find_python_files(repo_root: str) -> set[str]:
    """Find all .py files in the foliplus/ directory."""
    files: set[str] = set()
    path = Path(repo_root) / PY_SCAN_DIR
    if path.is_dir():
        for fn in path.iterdir():
            if fn.name.endswith(".py"):
                files.add(str(fn))
    return files


def collect_python_references(
    python_files: set[str],
) -> set[str]:
    """Collect symbol names referenced as strings in Python files.

    Crude heuristic: any TS identifier that appears as a whole word in a
    Python file is considered a reference. False positives are acceptable
    (they only prevent false negatives). Filters out short names (1-2 chars)
    and Python keywords/builtins to reduce noise — the stdlib set replaces a
    hand-maintained list that drifted (dupes, and builtins like ``eval`` /
    ``exec`` were missing).
    """
    _PY_KEYWORDS: frozenset[str] = frozenset(keyword.kwlist) | frozenset(dir(builtins))
    refs: set[str] = set()
    for pyfile in python_files:
        try:
            with open(pyfile, encoding="utf-8") as f:
                text = f.read()
        except OSError:
            continue
        for m in re.finditer(r"\b[A-Za-z_$][\w$]*\b", text):
            token = m.group(0)
            if len(token) >= 3 and token not in _PY_KEYWORDS:
                refs.add(token)
    return refs


def build_graph(
    analyses: dict[str, FileAnalysis],
    repo_root: str,
) -> dict[tuple[str, str], list[tuple[str, str]]]:
    """Build the dependency graph: (source_file, source_symbol) → [(dest_file, dest_symbol), ...].

    Edges represent "source provides symbol to dest":
    - Import edge: dest imports symbol from source
    - Re-export edge: dest re-exports symbol from source

    Star imports/re-exports are expanded to named symbols via fixed-point
    iteration.
    """
    # First, compute the transitive closure of exports for each file
    # (needed to expand star exports/re-exports).
    file_exports: dict[str, set[str]] = {}
    for fp, fa in analyses.items():
        file_exports[fp] = set(fa.exports)

    # Fixed-point: expand star re-exports
    changed = True
    while changed:
        changed = False
        for fp, fa in analyses.items():
            for source in fa.star_re_exports:
                if source in file_exports:
                    for sym in file_exports[source]:
                        if sym not in file_exports[fp]:
                            file_exports[fp].add(sym)
                            changed = True

    # Write the star-reexport closure back into FileAnalysis.exports so
    # find_dead_exports checks symbols forwarded via `export * from` too
    # (they are invisible in parse_file, which cannot know the target's
    # exports yet). Line info comes from the star statement itself.
    for fp, fa in analyses.items():
        for source in fa.star_re_exports:
            if source in file_exports and source in fa.star_reexport_lines:
                lineno = fa.star_reexport_lines[source]
                for sym in file_exports[source]:
                    fa.exports.add(sym)
                    fa.exports_by_line.setdefault(sym, (lineno, "star-re-export"))

    # Now build the adjacency list
    graph: dict[tuple[str, str], list[tuple[str, str]]] = defaultdict(list)

    # Import edges: source provides symbol to dest
    for fp, fa in analyses.items():
        for local_sym, (source, source_sym) in fa.named_imports.items():
            graph[(source, source_sym)].append((fp, local_sym))

        for source in fa.star_imports:
            if source in file_exports:
                for sym in file_exports[source]:
                    graph[(source, sym)].append((fp, sym))

    # Re-export edges: source provides symbol to dest (re-exporter).
    # Two directions needed for BFS:
    #   (source, sym) → (barrel, sym)  — source feeds barrel (for barrel chains)
    #   (barrel, sym) → (source, sym)  — barrel forwards to source (for BFS to
    #       reach consumers via the source file's import edges)
    for fp, fa in analyses.items():
        for local_sym, (source, source_sym) in fa.named_re_exports.items():
            graph[(source, source_sym)].append((fp, local_sym))
            graph[(fp, local_sym)].append((source, source_sym))

        for source in fa.star_re_exports:
            if source in file_exports:
                for sym in file_exports[source]:
                    graph[(source, sym)].append((fp, sym))
                    graph[(fp, sym)].append((source, sym))

    return dict(graph)


# ---------------------------------------------------------------------------
# Sink computation
# ---------------------------------------------------------------------------


def compute_sinks(
    analyses: dict[str, FileAnalysis],
    graph: dict[tuple[str, str], list[tuple[str, str]]],
    python_refs: set[str],
) -> set[tuple[str, str]]:
    """Compute the set of sink nodes.

    A node (file, symbol) is a sink if:
    1. The file is an IIFE entry (Python Jinja loads it).
    2. The file is config-schema.ts (Python Jinja reads it).
    3. The file is a test file AND the file imports the symbol.
    4. The file is a real code file (not pure barrel) AND imports the symbol.
    5. The symbol appears in Python references.
    """
    sinks: set[tuple[str, str]] = set()

    for fp, fa in analyses.items():
        # Rule 1: IIFE entry — any export is a sink
        if fa.is_iife_entry:
            for sym in fa.exports:
                sinks.add((fp, sym))

        # Rule 2: config-schema.ts — any export is a sink
        if fa.is_exempt:
            for sym in fa.exports:
                sinks.add((fp, sym))

        # Rule 3: test file — imports are sinks
        if fa.is_test_file:
            for local_sym in fa.named_imports:
                sinks.add((fp, local_sym))
            for source in fa.star_imports:
                pass  # Star imports in tests: handled below

        # Rule 4: real code file — imports are sinks. An IIFE entry is a real
        # consumer too: its body runs its imports, so the entry cannot be
        # excluded here. Rule 1 already marks the entry's *exports* as sinks
        # (Python Jinja loads them); this marks the entry's *imports* as sinks.
        if not fa.is_pure_barrel and not fa.is_exempt:
            for local_sym in fa.named_imports:
                sinks.add((fp, local_sym))
            for source in fa.star_imports:
                pass  # Star imports: handled below

    # Handle star imports in real code / test files (IIFE entries included:
    # their body consumes the star-imported namespace like any real code file).
    for fp, fa in analyses.items():
        if fa.is_exempt:
            continue
        if fa.is_test_file or not fa.is_pure_barrel:
            for source in fa.star_imports:
                if source in analyses:
                    for sym in analyses[source].exports:
                        sinks.add((fp, sym))

    # Rule 5: Python references — any (file, symbol) where symbol is in refs
    for fp, fa in analyses.items():
        for sym in fa.exports:
            if sym in python_refs:
                sinks.add((fp, sym))

    return sinks


# ---------------------------------------------------------------------------
# Reachability
# ---------------------------------------------------------------------------


def find_dead_exports(
    barrel_files: dict[str, FileAnalysis],
    graph: dict[tuple[str, str], list[tuple[str, str]]],
    sinks: set[tuple[str, str]],
) -> list[tuple[str, int, str, str]]:
    """Find dead exports via BFS reachability from each checked export.

    ``checked_files`` holds the files whose exports are judged (production
    modules). Exempt files (config-schema.ts, IIFE entries) are skipped
    inside. Returns list of (filepath, lineno, symbol, kind) for dead exports.
    """
    dead: list[tuple[str, int, str, str]] = []

    for fp, fa in barrel_files.items():
        # Skip exempt files
        if fa.is_exempt or fa.is_iife_entry:
            continue

        for sym in fa.exports:
            node = (fp, sym)

            # Check if the node itself is a sink
            if node in sinks:
                continue

            # BFS to find a sink
            visited: set[tuple[str, str]] = set()
            queue = deque([node])
            found = False
            while queue:
                current = queue.popleft()
                if current in sinks:
                    found = True
                    break
                if current in visited:
                    continue
                visited.add(current)
                for neighbor in graph.get(current, []):
                    if neighbor not in visited:
                        queue.append(neighbor)

            if not found:
                lineno, kind = fa.exports_by_line.get(sym, (0, "unknown"))
                dead.append((fp, lineno, sym, kind))

    return dead


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def main() -> int:
    repo_root = str(REPO_ROOT)

    # Find and parse all .ts files
    ts_files = find_ts_files(repo_root)
    analyses: dict[str, FileAnalysis] = {}
    texts: dict[str, str] = {}
    marked: dict[str, list[MarkedDeclaration]] = {}
    for filepath in ts_files:
        try:
            with open(filepath, encoding="utf-8") as f:
                text = f.read()
        except (OSError, UnicodeDecodeError):
            continue
        texts[filepath] = text
        analyses[filepath] = parse_file(filepath, text, repo_root)
        marked[filepath] = parse_marked_declarations(filepath, text, repo_root)

    # Find Python references
    py_files = find_python_files(repo_root)
    python_refs = collect_python_references(py_files)

    # Build graph
    graph = build_graph(analyses, repo_root)

    # Compute sinks
    sinks = compute_sinks(analyses, graph, python_refs)

    # Check scope: every production .ts under foliplus/js/ — barrels
    # (index.ts), type collections (type.ts), and regular modules. The graph
    # still spans foliplus/js + test/js so test files and IIFE entries act as
    # consumers; only the *check* narrows to production. find_dead_exports
    # skips the explicit exemptions (config-schema.ts, IIFE entries).
    prod_files = {
        fp: fa
        for fp, fa in analyses.items()
        if _relpath(fp, repo_root).startswith("foliplus/js/")
    }

    # Find dead exports
    dead = find_dead_exports(prod_files, graph, sinks)

    # Sort by file path, then line number
    dead.sort(key=lambda d: (d[0], d[1]))

    # Marker contracts share this hook: comments and strings are blanked
    # before counting references, and the declaring file is excluded.
    reference_texts = {fp: code_for_references(src) for fp, src in texts.items()}
    try:
        public_surface = collect_public_surface(repo_root)
    except ValueError as exc:
        print(f"marker contract error: {exc}", file=sys.stderr)
        return 1
    marker_violations = find_marker_violations(
        marked, reference_texts, public_surface, repo_root
    )

    if not dead and not marker_violations:
        return 0

    # Report dead exports
    for filepath, lineno, sym, kind in dead:
        rel = _relpath(filepath, repo_root)
        loc = f"{rel}:{lineno}" if lineno else rel
        print(
            f"{loc}: dead export '{sym}' — "
            f"no consumer found. Remove export or the symbol."
        )

    # Report broken marker contracts
    for rel, decl, reason in marker_violations:
        print(
            f"{rel}:{decl.line}: {decl.kind} declaration '{decl.name}' — {reason}. "
            "Remove it, or mark it @public and register it in the public surface."
        )

    if dead:
        print(
            f"\n{len(dead)} dead export(s). "
            "An export is alive only if reachable via "
            "import/re-export chain to a real code file, test file, "
            "IIFE entry, config-schema.ts, or Python string reference.",
            file=sys.stderr,
        )
    if marker_violations:
        print(
            f"\n{len(marker_violations)} marker contract violation(s). "
            "@internal requires a code reference outside the declaration file "
            "(test files count); @public requires a LayerAPI registry entry.",
            file=sys.stderr,
        )
    return 1


if __name__ == "__main__":
    sys.exit(main())
