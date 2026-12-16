#!/usr/bin/env python3
"""Detect dead exports, unused private members and marker-contract violations.

Three checks share this hook (no new dependency, no new pre-commit action):

1. Export graph: scans every production .ts under foliplus/js - barrels,
   type collections, and regular modules - for named re-exports, star
   re-exports, export type lists, and inline definitions. It builds a
   (file, symbol) dependency graph over production files only and reports
   exports with no reachable consumer. Live roots are the component IIFE
   entries, the shared runtime entry, config-schema.ts, Python string
   references and the LayerAPI public-surface registry. A consumer imports
   the symbol; a bare re-export is forwarding, not consumption. Files under
   test/js and fixture modules are outside the graph: a test-only surface is
   not a production consumer. Barrel chains are resolved by BFS.

2. Unused private members: a private method or field that is never mentioned
   again inside its own file has no live caller. Test-side property access
   such as an explicitly cast manager does not make it live. This check
   exists because the export graph cannot see a dead private method behind a
   genuinely imported dependency.

3. JSDoc marker contracts: declarations explicitly tagged @internal must
   have at least one code reference outside their declaration file, and
   declarations tagged @public must be listed in the LayerAPI public
   surface registry. Untagged declarations are not checked. Comments and
   string contents never count as references; the declaration file itself
   never counts, and neither does a bare re-export in another file.
   References from test/js count here: this is a different contract from
   the export graph and pins the existing test-only declaration seams.

Known limits (deliberate; this hook does no TypeScript symbol analysis):
- Reference counting is identifier-level text matching, not symbol resolution.
  An unrelated same-named identifier in another file can satisfy a contract.
- The export graph does not cover private dead methods; check 2 does.
- Template literal contents, including embedded expressions, are masked;
  a sole consumer inside one is not seen (a false RED).

A checked-in baseline lists the existing dead exports and the one unused
private member. Entries carry a numeric owning-card field and an action-only
reason; they may only be removed, never added. New violations fail the hook.

Exemptions from the export graph (Python Jinja loads these at runtime):
- 8 IIFE component entry index.ts files (contain new XxxControl(...))
- config-schema.ts (the Python config-schema package reads it)
- the shared runtime entry index.ts

Usage (called by pre-commit with pass_filenames: false):
    python script/check/dead_barrel_export.py
"""

from __future__ import annotations

import ast
import builtins
import io
import json
import keyword
import re
import sys
import tokenize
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
RUNTIME_ENTRY = "foliplus/js/runtime/index.ts"

# Checked-in burn-down ledger. Cards are stored as plain integers so no
# internal identifier leaks into this source file; reasons name an action.
BASELINE_FILE = SCRIPT_DIR / "dead_barrel_export.baseline.json"
BASELINE_ROOT = SCRIPT_DIR.parents[1]
ALLOWED_CARDS = frozenset({25, 30, 36, 62, 63, 64, 65, 101})
# Burn-down ceilings: the ledger may only shrink from its reviewed size.
# The order-barrel fold removed three re-export entries (deleteEmptyBranch,
# moveBefore, resetOrder) whose live symbols are now published from
# command/operation.ts, so the reviewed ledger shrank from 277 to 274.
# The Heatmap B2 composition removed three more (HeatmapManagerSurface x2,
# surfaceMethods) so the reviewed ledger is 271; the finite-predicate merge then
# retired the isNumericValue define + re-export entries, leaving 269.
# Removing the projectFolderViewOf define + re-export entries leaves 266.
# The ExportControl manager composition removed its two type re-exports,
# leaving 264. The markerIcon split removed six, leaving 258. Removing the
# present/collision type re-exports leaves 251. Splitting ui/panelHost into
# ui/panelFold + ui/rowPanel made six more exports live (the fold helpers are
# now imported by the assembly module), so the merged reviewed ledger is 245.
# The list-cursor move to ui retired three core re-export entries, leaving 242.
# The ui route's remaining dead exports were retired (their consumers are
# internal or gone); the placement move left isDegenerate as the last one,
# so the merged reviewed ledger is 220.
# The second main merge retired three more entries, leaving the reviewed
# ledger at 217.
# The B5+B6 P1 slice retired the resolve/view, tree, filter, snapshot and
# operation entries whose only consumer was the core/layer barrel, leaving 183.
# The B7 core/leaflet + core/overlay batch retired fourteen entries (seven
# symbols; the four overlay types stay exported for their public signatures,
# and readZoomRange stays because its warn-once state is only testable through
# it [superseded: readZoomRange was later retired; its warn-once behaviour is
# pinned on the bind path - see the core10 note below]). Main's ledger had
# shrunk to 167 by then, so the merged reviewed
# ledger is 153.
# The defaultLabelField barrel surface (batch 1) retired two more
# entries, so the reviewed ledger was 151.
# The subscribeLayers preset (batch 2) retired two more entries, so the
# reviewed ledger is 149.
# The ui-remaining partial batch removed five test-support entries (focus hint
# locale key define + re-export, row-model input type, panel spec type, row noun
# key), leaving 144.
# The central descriptor table (dimensions.ts) consumes the nine style
# dimension constants, so they became live roots and eleven stale entries
# were retired, leaving 133.
# The test-only barrel re-exports retired seven more entries,
# so the reviewed ledger is 126.
# The B4 leftover owner defines retired six internal-only exports (their
# tests moved to the public surface or dropped an internal-only assertion),
# leaving 120. G1 retired the ten core/overlay test-only re-exports/defines,
# leaving 110. G3 retired the twelve core/layer barrel re-exports, leaving 98 -
# the cap only ever moves down. G2 border retired three test-only exports,
# leaving 95. Retiring the runtime row types removed the last AppliedProjection
# entry, leaving 78.
# The core10 dead-export batch retired ten entries across seven symbols
# (nominatimUrl, readZoomRange and categoryDomain have two entries each;
# isKeyClaimed, nativeClass, orderKeyOf and readLeafPaints one), leaving 68
# once both sides landed.
# The LayerControl medium batch retired four entries (unmarkOverride,
# buildLayerStates, isFolderFolded, renderPaintDetail), each driven by its
# owner's public entry in the tests instead of the module alias, leaving 64.
# The LayerControl style batch retired eight more entries across the icon,
# marker and zoom helpers (commitIconColor, commitIconColorOpacity,
# layerCanIconColor, buildMarkerColorRow, commitMarkerColor,
# commitMarkerColorOpacity, layerCanMarkerColor, commitZoomRange), leaving 60 -
# the tests drive each through its dimension entry instead of the module alias.
# clearOrderDoc stays (NO-GO: retiring it would move the dead entry from
# persist.ts to layerDoc.ts, a net +1).
# The seedIntentMap helper retired one entry: its test callers now seed the
# store directly through LayerIntentStore.seedValues, leaving 67.
# The four remaining non-LayerControl exports were retired (the geocode
# built-in provider table, the folder display wrapper and the carrier
# declaration type), so the reviewed ledger is 64.
# The LayerControl size batch retired four entries (layerCanSize, buildSizeRow,
# bindSizeRow, commitSize) whose only consumers were tests; the tests now read
# the same behavior through SIZE_DIMENSION's public gate/row/bind/write fields,
# leaving 64.
# The border commit pair retired two test-only exports (commitBorderColor and
# commitBorderWeight): their tests now drive the border dimension's write face,
# keeping the normalize + equal-value no-op in the fixture, leaving 62.
# The baseline file must stay at or below this cap.
# After merging main the ledger was 49; this branch's medium batch removes four
# of those entries, so the cap settles at 45 = 49 - 4.
# The deb-zero batch retires the intent drop and presence helpers first,
# leaving 43; the cap follows the ledger down and the remaining entries stay
# until their own reviewed retirements land on this branch.
# The deb-zero takeover branch retires the rest in reviewed batches. After the
# paint observation chain (observeLayerPaint / observePaint / PaintObservation /
# readLayerPaint / LayerPaint) retired, the ledger holds only the three
# adjudicated residuals: dispatchStateOp and the SURFACE_KINDS /
# surfaceCloserKinds contract pair. The cap settles at 3.
# The SURFACE_KINDS / surfaceCloserKinds pair then retired too: the teardown
# matrix mirrors the kind union at compile time instead of reading a runtime
# list. Only the dispatchStateOp carrier-dispatch exception is left, so the cap
# settles at 1.
BASELINE_MAX_EXPORTS = 1
BASELINE_MAX_PRIVATE = 0
ACTION_PREFIXES = (
    "move to live root",
    "delete export",
    "mark @public",
    "delete the private method",
    "dead: comment-only reference",
    "wire a live-root call",
)
PRIVATE_DECL_RE = re.compile(
    r"\bprivate\s+(?:static\s+)?(?:readonly\s+)?(?:get\s+|set\s+)?"
    r"([A-Za-z_$][\w$]*)\s*(?:<[^<>]*>)?\s*(?:\(|:|=|;)"
)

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

# Every dependency pattern is anchored to the start of a line. String
# contents are preserved by strip_for_parsing (the import specifier IS a
# string), so without the anchor an import-looking sequence inside a string
# literal would register a dependency that does not exist. A statement that
# starts a line is the shape the scanner trusts; a multiline template that
# spells one at a line start stays a documented residual.
_STMT = r"^[ \t]*"

# Named import: `import { X, Y as Z } from "./g.js"` (with optional `type`)
IMPORT_NAMED_RE = re.compile(
    _STMT + r'import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+["\']([^"\']+)["\'];?',
    re.MULTILINE | re.DOTALL,
)
# Star import: `import * as ns from "./g.js"`, also `import type * as ns`
IMPORT_STAR_RE = re.compile(
    _STMT + r'import\s+(?:type\s+)?\*\s+as\s+\w+\s+from\s+["\']([^"\']+)["\'];?',
    re.MULTILINE | re.DOTALL,
)
# Default import: `import X from "./g.js"`, also `import type X from`
IMPORT_DEFAULT_RE = re.compile(
    _STMT + r'import\s+(?!type\s*\{)(?:type\s+)?(\w+)\s+from\s+["\']([^"\']+)["\'];?',
    re.MULTILINE,
)

# Named re-export: `export { X, Y as Z } from "./g.js"` (with optional `type`)
EXPORT_RE_EXPORT_RE = re.compile(
    _STMT + r'export\s+(?:type\s+)?\{([^}]+)\}\s+from\s+["\']([^"\']+)["\'];?',
    re.MULTILINE | re.DOTALL,
)
# Star re-export: `export * from "./g.js"`, also `export * as ns from` and
# `export type * from` - every form forwards the source module.
EXPORT_STAR_RE = re.compile(
    _STMT + r'export\s+(?:type\s+)?\*\s*(?:as\s+\w+\s+)?from\s+["\']([^"\']+)["\'];?',
    re.MULTILINE | re.DOTALL,
)
# Named export (no `from`): `export { X, Y }` or `export type { X }`
EXPORT_NAMED_RE = re.compile(
    _STMT + r"export\s+(?:type\s+)?\{([^}]+)\}\s*(?!\s*from)",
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
        files.update(str(p) for p in path.rglob("*.py") if p.is_file())
    return files


def python_reference_text(text: str) -> str:
    """Blank Python comments and docstrings, keeping executable string values.

    A symbol mentioned only in a comment or a docstring is documentation, not
    an actual Python reference; ordinary string literals remain scannable
    because configs carry JS symbol names as strings.
    """
    chars = list(text)
    line_starts = [0]
    for match in re.finditer(r"\n", text):
        line_starts.append(match.end())

    def blank(line: int, col: int, end_line: int, end_col: int) -> None:
        start = line_starts[line - 1] + col
        stop = line_starts[end_line - 1] + end_col
        for i in range(start, min(stop, len(chars))):
            if chars[i] != "\n":
                chars[i] = " "

    try:
        for token in tokenize.generate_tokens(io.StringIO(text).readline):
            if token.type == tokenize.COMMENT:
                blank(*token.start, *token.end)
    except (tokenize.TokenError, IndentationError):
        pass
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return "".join(chars)
    for node in ast.walk(tree):
        if not isinstance(
            node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)
        ):
            continue
        body = getattr(node, "body", [])
        if not body:
            continue
        first = body[0]
        if (
            isinstance(first, ast.Expr)
            and isinstance(first.value, ast.Constant)
            and isinstance(first.value.value, str)
        ):
            blank(
                first.lineno,
                first.col_offset,
                first.end_lineno,
                first.end_col_offset,
            )
    return "".join(chars)


def collect_python_references(
    python_files: set[str],
) -> set[str]:
    """Collect symbol names from executable Python text under foliplus/.

    Every nested module counts (control/, _declaration/, helpers). Comments
    and docstrings are blanked first; false positives from ordinary strings
    remain acceptable because they only prevent false negatives.
    """
    _PY_KEYWORDS: frozenset[str] = frozenset(keyword.kwlist) | frozenset(dir(builtins))
    refs: set[str] = set()
    for pyfile in python_files:
        try:
            with open(pyfile, encoding="utf-8") as handle:
                text = python_reference_text(handle.read())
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
            # Forward to the source only for an unaliased re-export: an alias
            # (export { live as alias }) must earn its own consumers, or it
            # silently inherits the source symbol's liveness and can never be
            # reported dead (the childrenOfTree blind spot).
            if local_sym == source_sym:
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
    public_surface: frozenset[str] | set[str] | None = None,
) -> set[tuple[str, str]]:
    """Return the live sinks reachable from production export nodes.

    Live roots are component IIFE entries, the shared runtime entry,
    config-schema.ts, Python string references and public LayerAPI members.
    A real production file's imports are sinks; a pure barrel only forwards
    names. Files under test/js are outside this graph entirely: a test-only
    surface is not a production consumer. The graph rule does not cover
    private dead methods; the private-member check does.
    """
    public = public_surface or frozenset()
    sinks: set[tuple[str, str]] = set()

    for fp, fa in analyses.items():
        if fa.is_test_file:
            continue

        if (
            fa.is_iife_entry
            or fa.is_exempt
            or fp.replace("\\", "/").endswith(RUNTIME_ENTRY)
        ):
            for sym in fa.exports:
                sinks.add((fp, sym))

        if not fa.is_pure_barrel and not fa.is_exempt:
            for sym in fa.named_imports:
                sinks.add((fp, sym))
            for source in fa.star_imports:
                if source in analyses:
                    for sym in analyses[source].exports:
                        sinks.add((fp, sym))

        for sym in fa.exports:
            if sym in python_refs or sym in public:
                sinks.add((fp, sym))

    return sinks


# ---------------------------------------------------------------------------
# Private members and the burn-down baseline
# ---------------------------------------------------------------------------


def find_unused_private_members(
    analyses: dict[str, FileAnalysis],
    repo_root: str,
    codes: dict[str, str] | None = None,
) -> list[tuple[str, int, str]]:
    """Find private methods/fields with no other mention in their own file.

    A test calling through an explicit property cast is not a production
    caller: only the declaring file can make a private member live.
    """
    hits: set[tuple[str, int, str]] = set()
    for fp, fa in analyses.items():
        rel = _relpath(fp, repo_root)
        if not rel.startswith("foliplus/js/") or fa.is_test_file:
            continue
        code = (codes or {}).get(fp)
        if code is None:
            try:
                code = code_for_references(Path(fp).read_text(encoding="utf-8"))
            except (OSError, UnicodeDecodeError):
                continue
        for match in PRIVATE_DECL_RE.finditer(code):
            name = match.group(1)
            if len(re.findall(r"\b" + re.escape(name) + r"\b", code)) <= 1:
                line = code.count("\n", 0, match.start()) + 1
                hits.add((rel, line, name))
    return sorted(hits)


def load_baseline() -> dict:
    """Load and validate the checked-in burn-down ledger.

    Cards are integers and reasons name an action only. A malformed entry
    fails the hook rather than silently widening the exemption.
    """
    if not BASELINE_FILE.is_file():
        return {"exports": [], "private": []}
    data = json.loads(BASELINE_FILE.read_text(encoding="utf-8"))
    if len(data["exports"]) > BASELINE_MAX_EXPORTS:
        raise ValueError("baseline export entries may only shrink")
    if len(data["private"]) > BASELINE_MAX_PRIVATE:
        raise ValueError("baseline private entries may only shrink")
    banned = ("task" + "-", chr(0xA7), "stage" + "-", "phase" + "-")
    for family, key in (("exports", "symbol"), ("private", "name")):
        seen: set[tuple[str, str]] = set()
        for entry in data[family]:
            ident = (entry["path"], entry[key])
            if ident in seen:
                raise ValueError(f"duplicate baseline entry: {ident}")
            seen.add(ident)
            if not entry["path"].startswith("foliplus/js/"):
                raise ValueError(f"baseline entry outside production tree: {ident}")
            if not isinstance(entry["card"], int) or entry["card"] not in ALLOWED_CARDS:
                raise ValueError(f"baseline entry has an unknown card: {ident}")
            reason = entry["reason"]
            if not any(reason.startswith(prefix) for prefix in ACTION_PREFIXES):
                raise ValueError(f"baseline reason is not an action: {ident}")
            if any(token in reason for token in banned):
                raise ValueError(f"baseline reason contains an internal id: {ident}")
    return data


def baseline_indexes(baseline: dict) -> tuple[dict, dict]:
    """Index the ledger by stable key; line numbers drift, keys do not."""
    exports = {(entry["path"], entry["symbol"]): entry for entry in baseline["exports"]}
    private = {(entry["path"], entry["name"]): entry for entry in baseline["private"]}
    return exports, private


def partition_baselined(
    dead: list[tuple[str, int, str, str]],
    private_hits: list[tuple[str, int, str]],
    baseline: dict,
    repo_root: str,
) -> tuple[list, list, list]:
    """Split current violations into new, known and stale baseline entries."""
    exports, private = baseline_indexes(baseline)
    dead_keys = {(_relpath(fp, repo_root), sym) for fp, _, sym, _ in dead}
    private_keys = {(rel, name) for rel, _, name in private_hits}
    new_dead = [d for d in dead if (_relpath(d[0], repo_root), d[2]) not in exports]
    new_private = [h for h in private_hits if (h[0], h[2]) not in private]
    stale = [("export", k) for k in exports if k not in dead_keys]
    stale += [("private", k) for k in private if k not in private_keys]
    return new_dead, new_private, stale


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

    # Parse every .ts file: production modules feed the graph, all files feed
    # the marker contracts below.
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

    py_files = find_python_files(repo_root)
    python_refs = collect_python_references(py_files)
    try:
        public_surface = collect_public_surface(repo_root)
    except ValueError as exc:
        print(f"marker contract error: {exc}", file=sys.stderr)
        return 1

    # The graph contains production modules only. Test files and fixtures are
    # outside it; a test-only surface is not a live consumer.
    prod_files = {
        fp: fa
        for fp, fa in analyses.items()
        if _relpath(fp, repo_root).startswith("foliplus/js/")
    }
    graph = build_graph(prod_files, repo_root)
    sinks = compute_sinks(prod_files, graph, python_refs, public_surface)
    dead = find_dead_exports(prod_files, graph, sinks)
    dead.sort(key=lambda d: (d[0], d[1]))
    # One masked-code pass serves both the private check and marker contracts.
    reference_texts = {fp: code_for_references(src) for fp, src in texts.items()}
    private_hits = find_unused_private_members(prod_files, repo_root, reference_texts)

    # Temporary repos used by the unit tests have no ledger of their own; the
    # checked-in ledger applies only to the real checkout.
    if Path(repo_root) == BASELINE_ROOT:
        try:
            baseline = load_baseline()
            new_dead, new_private, stale = partition_baselined(
                dead, private_hits, baseline, repo_root
            )
        except (OSError, ValueError, KeyError, json.JSONDecodeError) as exc:
            print(f"baseline error: {exc}", file=sys.stderr)
            return 1
    else:
        new_dead, new_private, stale = dead, private_hits, []

    marker_violations = find_marker_violations(
        marked, reference_texts, public_surface, repo_root
    )

    if not new_dead and not new_private and not stale and not marker_violations:
        return 0

    for filepath, lineno, sym, _kind in new_dead:
        rel = _relpath(filepath, repo_root)
        loc = f"{rel}:{lineno}" if lineno else rel
        print(
            f"{loc}: dead export '{sym}' — "
            "no live consumer found. Remove export or the symbol."
        )

    for rel, lineno, name in new_private:
        print(
            f"{rel}:{lineno}: private '{name}' is never used in its declaring "
            "file — delete it or wire a live-root call."
        )

    for family, key in stale:
        print(
            f"stale baseline entry: {family} {key[0]} {key[1]} — "
            "the violation is gone, remove the entry."
        )

    for rel, decl, reason in marker_violations:
        print(
            f"{rel}:{decl.line}: {decl.kind} declaration '{decl.name}' — {reason}. "
            "Remove it, or mark it @public and register it in the public surface."
        )

    if new_dead:
        print(
            f"\n{len(new_dead)} dead export(s). "
            "An export is alive only if reachable from a live root: a component "
            "entry, the shared runtime entry, config-schema.ts, a Python "
            "reference or the public LayerAPI registry. Test files are not roots; "
            "this rule does not cover private dead methods, which the private "
            "member check handles.",
            file=sys.stderr,
        )
    if new_private:
        print(
            f"\n{len(new_private)} unused private member(s). "
            "A private declaration is alive only when its own file uses it.",
            file=sys.stderr,
        )
    if stale:
        print(f"\n{len(stale)} stale baseline entr(ies).", file=sys.stderr)
    if marker_violations:
        print(
            f"\n{len(marker_violations)} marker contract violation(s). "
            "An internal declaration needs a code reference outside its file "
            "(test files count); a public declaration needs a registry entry.",
            file=sys.stderr,
        )
    return 1


if __name__ == "__main__":
    sys.exit(main())
