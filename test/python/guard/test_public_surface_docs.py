"""Guard: every public identifier the docs name still exists.

A symbol can be retired or renamed while the Unreleased CHANGELOG and the guide
prose still advertise it - `core.layer.readLayerPaint` did. The existing guards
cover the guide's member table against the interface, but nothing reads the
prose or the CHANGELOG. This guard reuses DEB's one LayerApi member extraction
(:func:`collect_public_surface`) and scans only:

* the CHANGELOG **Unreleased** section - released notes are history and must
  never be rewritten; and
* ``doc/source/guide/*.md``.

Every ``LayerApi.<name>`` must be a member of the interface and every
``core.layer.<name>`` must be an export of ``core/layer``. A token-level
allowlist keys an exact ``(path, token)`` with a reason and asserts the token
still exists, so an allowance cannot outlive what it excused.

The same scan owns the public entry points:

* ``map.foliplus.<name>`` must be a ``MapFoliplus`` member, and every mount in
  ``MAP_API_MOUNTS`` must be documented;
* ``window.foliplus.<name>`` must be a ``Foliplus`` member;
* ``window.foliplus.platform.<module>[.<export>]`` must name a module in
  ``PUBLIC_RUNTIME_EXPORTS`` (and an export in that module's ``public`` list);
  a guide page that names a module must name every ``public`` export and no
  ``internal`` one, and every manifest module must be documented somewhere;
* the ``guide/index.md`` toctree must equal the ``guide/*.md`` page set.

The parsers read the real TypeScript/JavaScript sources through textual
structure (comment stripping, balanced blocks, top-level member names); the
teeth tests drive them with mutated source text (not mutated parsed sets), so a
parser that silently stops matching is caught instead of trusted.
"""

from __future__ import annotations

import re
import runpy
from collections.abc import Iterable, Mapping, Sequence
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
CHANGELOG = "CHANGELOG.md"
GUIDE_DIR = "doc/source/guide"
GUIDE_INDEX = "doc/source/guide/index.md"
CORE_LAYER = "foliplus/js/core/layer"
GLOBAL_TYPES = "foliplus/js/type/global.d.ts"
MAP_API = "foliplus/js/core/mapApi.ts"
GLOBAL_SURFACE = "script/build/global-surface.mjs"

# The check script is not an installed package (no __init__.py chain), so load
# it by path like test/python/script/check/test_dead_barrel_export.py does.
_DEAD_BARREL = runpy.run_path(str(ROOT / "script" / "check" / "dead_barrel_export.py"))
collect_public_surface = _DEAD_BARREL["collect_public_surface"]
parse_file = _DEAD_BARREL["parse_file"]

TOKEN_RE = re.compile(r"\b(LayerApi|core\.layer)\.([A-Za-z_$][\w$]*)")
MAP_TOKEN_RE = re.compile(r"\bmap\.foliplus\.([A-Za-z_$][\w$]*)")
WINDOW_TOKEN_RE = re.compile(r"\bwindow\.foliplus\.([A-Za-z_$][\w$]*)")
PLATFORM_TOKEN_RE = re.compile(
    r"\bwindow\.foliplus\.platform\.([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*))?"
)
UNRELEASED_RE = re.compile(r"^## \[Unreleased\]")
RELEASE_HEADING_RE = re.compile(r"^## \[")
Line = tuple[int, str]
Allowance = dict[tuple[str, str], str]

# Reviewed allowances: (relative path, exact matched token) -> why.
# A key that no longer matches a token in that path is a failure, never a
# silent no-op.
ALLOWED: Allowance = {
    # Unreleased notes describe names this release removed or renamed, so they
    # must keep the old spelling until the section becomes a released one
    # (released notes are never scanned).
    ("CHANGELOG.md", "map.foliplus.showHint"): (
        "Breaking note: showHint was replaced by hint.set"
    ),
    ("CHANGELOG.md", "map.foliplus.filterStore"): (
        "Breaking note: the filter store was retired"
    ),
    ("CHANGELOG.md", "window.foliplus.common"): (
        "Breaking note: the common tier was renamed to platform"
    ),
    ("CHANGELOG.md", "map.foliplus.LayerAPI"): (
        "Breaking note: the per-map handle is renamed to layerApi"
    ),
    ("CHANGELOG.md", "window.foliplus.schema"): (
        "Breaking note: schema is renamed to runtimeFingerprint"
    ),
    ("CHANGELOG.md", "window.foliplus.schema_fingerprint"): (
        "Breaking note: schema_fingerprint is renamed to contractFingerprint"
    ),
    # The guide explains what was retired; the sentence must stay truthful.
    ("doc/source/guide/layer-api.md", "map.foliplus.filterStore"): (
        "explains the retired filter store"
    ),
    ("doc/source/guide/layer-api.md", "map.foliplus.LayerAPI"): (
        "explains the renamed per-map handle"
    ),
}


# --- CHANGELOG --------------------------------------------------------------


def unreleased_lines(text: str) -> list[Line]:
    """The CHANGELOG Unreleased body as (1-based line number, line).

    Empty means the section is absent or empty; the caller fails closed.
    """
    lines = text.splitlines()
    start = next((i for i, line in enumerate(lines) if UNRELEASED_RE.match(line)), None)
    if start is None:
        return []
    end = next(
        (j for j in range(start + 1, len(lines)) if RELEASE_HEADING_RE.match(lines[j])),
        len(lines),
    )
    return list(enumerate(lines[start + 1 : end], start + 2))


# --- TypeScript / JavaScript source readers ----------------------------------


def strip_js_comments(text: str) -> str:
    """Remove ``//`` and ``/* */`` comments, leaving string literals intact."""
    out: list[str] = []
    quote: str | None = None
    i = 0
    while i < len(text):
        ch = text[i]
        nxt = text[i + 1] if i + 1 < len(text) else ""
        if quote is not None:
            out.append(ch)
            if ch == "\\" and nxt:
                out.append(nxt)
                i += 2
                continue
            if ch == quote:
                quote = None
            i += 1
            continue
        if ch in "\"'`":
            quote = ch
        elif ch == "/" and nxt == "/":
            end = text.find("\n", i)
            i = len(text) if end == -1 else end
            continue
        elif ch == "/" and nxt == "*":
            end = text.find("*/", i + 2)
            i = len(text) if end == -1 else end + 2
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def balanced_body(text: str, start: int, opener: str, closer: str) -> str:
    """The body between a balanced ``opener``/``closer`` pair at ``start``.

    String literals are skipped, so a brace inside a string is not counted.
    """
    if text[start] != opener:
        raise ValueError(f"expected {opener!r} at {start}, got {text[start]!r}")
    depth = 0
    quote: str | None = None
    i = start
    while i < len(text):
        ch = text[i]
        if quote is not None:
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                quote = None
            i += 1
            continue
        if ch in "\"'`":
            quote = ch
        elif ch == opener:
            depth += 1
        elif ch == closer:
            depth -= 1
            if depth == 0:
                return text[start + 1 : i]
        i += 1
    raise ValueError(f"unbalanced {opener}{closer}")


def member_names(body: str) -> set[str]:
    """Member names declared at the top level of an interface body.

    Tracks bracket depth, so a parameter of a function-typed member
    (``reverseGeocode: (map: L.Map) => ...``) is not mistaken for a member.
    """
    names: set[str] = set()
    depth = 0
    at_member_start = True
    i = 0
    while i < len(body):
        ch = body[i]
        if ch in "([{":
            depth += 1
            at_member_start = False
        elif ch in ")]}":
            depth -= 1
        elif depth == 0 and at_member_start and (ch.isalpha() or ch in "_$"):
            match = re.match(r"[A-Za-z_$][\w$]*", body[i:])
            assert match is not None
            names.add(match.group(0))
            i += len(match.group(0))
            at_member_start = False
            continue
        elif depth == 0 and ch == ";":
            at_member_start = True
        i += 1
    return names


def interface_members(text: str, name: str) -> set[str]:
    """Member names of ``interface <name>`` in a TypeScript source."""
    source = strip_js_comments(text)
    match = re.search(rf"\binterface\s+{re.escape(name)}\b[^{{]*\{{", source)
    if match is None:
        return set()
    return member_names(balanced_body(source, match.end() - 1, "{", "}"))


def map_api_mount_fields(text: str) -> set[str]:
    """Every ``field`` of ``MAP_API_MOUNTS`` in ``core/mapApi.ts``."""
    source = strip_js_comments(text)
    match = re.search(r"\bMAP_API_MOUNTS\s*=\s*\[", source)
    if match is None:
        return set()
    body = balanced_body(source, match.end() - 1, "[", "]")
    return set(re.findall(r'\bfield:\s*"([^"]+)"', body))


def _string_list(surface: str, key: str) -> list[str] | None:
    """The quoted names of ``key: [...]`` inside one manifest entry (the value
    may be wrapped in ``Object.freeze([...])``)."""
    match = re.search(rf"\b{key}\s*:\s*(?:Object\.freeze\(\s*)?\[([^\]]*)\]", surface)
    if match is None:
        return None
    return re.findall(r'"([^"]*)"', match.group(1))


def public_runtime_exports(text: str) -> dict[str, dict[str, list[str]]]:
    """``PUBLIC_RUNTIME_MODULES`` as ``spec -> {public: [...], internal: [...]}``.

    Read from the single-source manifest in ``global-surface.mjs`` (the same
    table scan-registry.mjs derives its ``PUBLIC_RUNTIME_EXPORTS`` from) so this
    guard never keeps a copy of the list; a malformed literal raises instead of
    returning a smaller manifest.
    """
    source = strip_js_comments(text)
    match = re.search(
        r"\bPUBLIC_RUNTIME_(?:MODULES|EXPORTS)\s*=\s*(?:Object\.freeze\(\s*)?\{",
        source,
    )
    if match is None:
        return {}
    body = balanced_body(source, match.end() - 1, "{", "}")
    manifest: dict[str, dict[str, list[str]]] = {}
    entries = list(re.finditer(r'"([^"]+)"\s*:\s*(?:Object\.freeze\(\s*)?\{', body))
    for entry in entries:
        spec = entry.group(1)
        if spec in manifest:
            raise ValueError(f"PUBLIC_RUNTIME_EXPORTS: duplicate entry {spec}")
        surface = balanced_body(body, entry.end() - 1, "{", "}")
        public = _string_list(surface, "public")
        internal = _string_list(surface, "internal")
        if public is None or internal is None:
            raise ValueError(f"PUBLIC_RUNTIME_EXPORTS: {spec} lacks public/internal")
        overlap = set(public) & set(internal)
        if overlap:
            raise ValueError(
                f"PUBLIC_RUNTIME_EXPORTS: {spec} classifies {sorted(overlap)} twice"
            )
        manifest[spec] = {"public": public, "internal": internal}
    return manifest


def toctree_entries(text: str) -> list[str]:
    """Every entry of every ``:::{toctree}`` block, in document order.

    Options (``:maxdepth:``) and blank lines are skipped; ``Title <target>``
    keeps the target. An unclosed block raises instead of silently truncating.
    """
    entries: list[str] = []
    depth = 0
    for line in text.splitlines():
        stripped = line.strip()
        if stripped == ":::{toctree}":
            depth += 1
            continue
        if depth and stripped == ":::":
            depth -= 1
            continue
        if not depth or not stripped or stripped.startswith(":"):
            continue
        match = re.search(r"<([^<>]+)>\s*$", stripped)
        entries.append(match.group(1).strip() if match else stripped)
    if depth:
        raise ValueError("unclosed toctree block")
    return entries


# --- core/layer exports -----------------------------------------------------


def core_layer_exports(root: Path) -> set[str]:
    """Every name the ``core/layer`` barrel namespace can expose."""
    names: set[str] = set()
    pending = sorted((root / CORE_LAYER).rglob("*.ts"))
    seen: set[Path] = set()
    while pending:
        path = pending.pop()
        if path in seen:
            continue
        seen.add(path)
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        analysis = parse_file(str(path), text, str(root))
        names |= set(analysis.exports)
        names |= set(analysis.named_re_exports)
        # A star re-export outside the directory would otherwise lose names;
        # relative targets are already covered by the union over every file.
        for source in analysis.star_re_exports:
            if not source.startswith("."):
                continue
            target = (path.parent / source).resolve()
            if target.suffix == ".js":
                target = target.with_suffix(".ts")
            if target.is_file():
                pending.append(target)
    return names


# --- token checks -----------------------------------------------------------


def _allowed(
    path: str,
    token: str,
    seen: set[tuple[str, str]],
    allowed: Allowance,
) -> bool:
    """Whether ``(path, token)`` is allowlisted; records that it matched."""
    key = (path, token)
    if key not in allowed:
        return False
    seen.add(key)
    return True


def token_problems(
    lines: Iterable[Line],
    path: str,
    members: set[str],
    core_exports: set[str],
    allowed: Allowance | None = None,
    seen: set[tuple[str, str]] | None = None,
) -> list[str]:
    """Stale LayerApi/core.layer identifiers, one problem per token."""
    allowed = ALLOWED if allowed is None else allowed
    seen = set() if seen is None else seen
    problems: list[str] = []
    for lineno, line in lines:
        for match in TOKEN_RE.finditer(line):
            namespace, name = match.groups()
            if _allowed(path, match.group(0), seen, allowed):
                continue
            known = members if namespace == "LayerApi" else core_exports
            if name not in known:
                problems.append(
                    f"{path}:{lineno}: {namespace}.{name} is not a known symbol"
                )
    return problems


def map_token_problems(
    lines: Iterable[Line],
    path: str,
    members: set[str],
    allowed: Allowance | None = None,
    seen: set[tuple[str, str]] | None = None,
) -> list[str]:
    """``map.foliplus.<name>`` must be a ``MapFoliplus`` member."""
    allowed = ALLOWED if allowed is None else allowed
    seen = set() if seen is None else seen
    problems: list[str] = []
    for lineno, line in lines:
        for match in MAP_TOKEN_RE.finditer(line):
            if _allowed(path, match.group(0), seen, allowed):
                continue
            if match.group(1) not in members:
                problems.append(
                    f"{path}:{lineno}: map.foliplus.{match.group(1)} "
                    "is not a MapFoliplus member"
                )
    return problems


def window_token_problems(
    lines: Iterable[Line],
    path: str,
    members: set[str],
    manifest: Mapping[str, Mapping[str, Sequence[str]]],
    allowed: Allowance | None = None,
    seen: set[tuple[str, str]] | None = None,
) -> list[str]:
    """``window.foliplus.<name>`` must be a ``Foliplus`` member.

    Also checks the platform module path: the module must be in the manifest
    and, when an export is named, it must be one of its ``public`` names.
    """
    allowed = ALLOWED if allowed is None else allowed
    seen = set() if seen is None else seen
    problems: list[str] = []
    for lineno, line in lines:
        for match in PLATFORM_TOKEN_RE.finditer(line):
            module, export = match.groups()
            spec = f"platform/{module}"
            surface = manifest.get(spec)
            if surface is None:
                problems.append(
                    f"{path}:{lineno}: window.foliplus.platform.{module} "
                    "is not in PUBLIC_RUNTIME_EXPORTS"
                )
            elif export is not None and export not in surface["public"]:
                problems.append(
                    f"{path}:{lineno}: window.foliplus.platform.{module}.{export}"
                    " is not a public runtime export"
                )
        for match in WINDOW_TOKEN_RE.finditer(line):
            if _allowed(path, match.group(0), seen, allowed):
                continue
            if match.group(1) not in members:
                problems.append(
                    f"{path}:{lineno}: window.foliplus.{match.group(1)} "
                    "is not a Foliplus member"
                )
    return problems


def platform_page_problems(
    lines: Iterable[Line],
    path: str,
    manifest: Mapping[str, Mapping[str, Sequence[str]]],
) -> list[str]:
    """Every public name of a module this page names is on the page; no
    internal name is."""
    materialised = list(lines)
    text = "\n".join(line for _, line in materialised)
    problems: list[str] = []
    modules: dict[str, int] = {}
    for lineno, line in materialised:
        for match in PLATFORM_TOKEN_RE.finditer(line):
            modules.setdefault(match.group(1), lineno)
    for module, lineno in modules.items():
        surface = manifest.get(f"platform/{module}")
        if surface is None:
            continue  # already reported by window_token_problems
        for name in surface["public"]:
            if not re.search(rf"\b{re.escape(name)}\b", text):
                problems.append(
                    f"{path}:{lineno}: platform/{module} public name "
                    f"{name} is not documented on the page"
                )
        for name in surface["internal"]:
            if re.search(rf"\b{re.escape(name)}\b", text):
                problems.append(
                    f"{path}:{lineno}: platform/{module} internal name "
                    f"{name} is documented as public"
                )
    return problems


def documented_module_problems(
    guide_texts: Mapping[str, str],
    manifest: Mapping[str, Mapping[str, Sequence[str]]],
) -> list[str]:
    """Every manifest module is named by at least one guide page.

    Only the ``platform`` tier is checked: it is the tier with a documented
    entry-point shape (``window.foliplus.platform.<module>``).
    """
    problems: list[str] = []
    combined = "\n".join(guide_texts.values())
    for spec in manifest:
        tier, _, module = spec.partition("/")
        if tier != "platform":
            continue
        if f"window.foliplus.platform.{module}" not in combined:
            problems.append(
                f"{GUIDE_DIR}: {spec} is public but no guide page documents "
                f"window.foliplus.platform.{module}"
            )
    return problems


def mount_doc_problems(
    mounts: Iterable[str], guide_map_tokens: Iterable[str]
) -> list[str]:
    """Every ``MAP_API_MOUNTS`` field is named in the guide."""
    documented = set(guide_map_tokens)
    return [
        f"{GUIDE_DIR}: MAP_API_MOUNTS field map.foliplus.{field} is not documented"
        for field in sorted(set(mounts) - documented)
    ]


def toctree_problems(index_text: str, pages: Iterable[str]) -> list[str]:
    """The guide toctree and the guide page set are equal, without repeats."""
    entries = toctree_entries(index_text)
    page_set = set(pages)
    problems: list[str] = []
    if not entries:
        problems.append(f"{GUIDE_INDEX}: no toctree entries")
    if not page_set:
        problems.append(f"{GUIDE_DIR}: no guide pages")
    for entry in sorted({entry for entry in entries if entries.count(entry) > 1}):
        problems.append(f"{GUIDE_INDEX}: duplicate toctree entry: {entry}")
    for entry in sorted(set(entries) - page_set):
        problems.append(f"{GUIDE_INDEX}: toctree entry has no page: {entry}")
    for page in sorted(page_set - set(entries)):
        problems.append(f"{GUIDE_DIR}/{page}.md: page is not in the toctree")
    if "public-api" not in entries:
        problems.append(f"{GUIDE_INDEX}: public-api is not registered")
    return problems


# --- whole guard ------------------------------------------------------------


def stale_allowlist(
    seen: set[tuple[str, str]],
    allowed: Allowance | None = None,
) -> list[str]:
    """Allowlist keys that no longer match a scanned token."""
    allowed = ALLOWED if allowed is None else allowed
    return [
        f"{path}: stale allowlist entry: {token} ({reason})"
        for (path, token), reason in allowed.items()
        if (path, token) not in seen
    ]


def precondition_problems(
    members: set[str],
    core_exports: set[str],
    unreleased: Sequence[Line],
    guide_count: int,
) -> list[str]:
    """Anti-vacuous gates: a moved interface or an empty scan must fail loudly."""
    problems: list[str] = []
    if not members:
        problems.append(f"{CORE_LAYER}: no LayerApi members found")
    if not core_exports:
        problems.append(f"{CORE_LAYER}: no exports found")
    if not unreleased:
        problems.append(f"{CHANGELOG}: no Unreleased section")
    if guide_count == 0:
        problems.append(f"{GUIDE_DIR}: no guide pages found")
    return problems


def surface_precondition_problems(
    map_members: set[str],
    window_members: set[str],
    mounts: set[str],
    manifest: Mapping[str, object],
) -> list[str]:
    """Anti-vacuous gates for the entry-point sources."""
    problems: list[str] = []
    if not map_members:
        problems.append(f"{GLOBAL_TYPES}: no MapFoliplus members found")
    if not window_members:
        problems.append(f"{GLOBAL_TYPES}: no Foliplus members found")
    if not mounts:
        problems.append(f"{MAP_API}: no MAP_API_MOUNTS fields found")
    if not manifest:
        problems.append(f"{GLOBAL_SURFACE}: no PUBLIC_RUNTIME_MODULES entries found")
    return problems


def scan_problems(root: Path = ROOT) -> list[str]:
    """The full guard over a checkout."""
    members = collect_public_surface(str(root))
    core_exports = core_layer_exports(root)
    global_types = (root / GLOBAL_TYPES).read_text(encoding="utf-8")
    map_members = interface_members(global_types, "MapFoliplus")
    window_members = interface_members(global_types, "Foliplus")
    mounts = map_api_mount_fields((root / MAP_API).read_text(encoding="utf-8"))
    manifest = public_runtime_exports(
        (root / GLOBAL_SURFACE).read_text(encoding="utf-8")
    )

    changelog = (root / CHANGELOG).read_text(encoding="utf-8")
    unreleased = unreleased_lines(changelog)
    scanned: dict[str, list[Line]] = {CHANGELOG: unreleased}
    for page in sorted((root / GUIDE_DIR).glob("*.md")):
        rel = f"{GUIDE_DIR}/{page.name}"
        scanned[rel] = list(enumerate(page.read_text(encoding="utf-8").splitlines(), 1))

    problems = precondition_problems(
        members, core_exports, unreleased, len(scanned) - 1
    )
    problems.extend(
        surface_precondition_problems(map_members, window_members, mounts, manifest)
    )

    seen: set[tuple[str, str]] = set()
    for path, lines in scanned.items():
        problems.extend(token_problems(lines, path, members, core_exports, seen=seen))
        problems.extend(map_token_problems(lines, path, map_members, seen=seen))
        problems.extend(
            window_token_problems(lines, path, window_members, manifest, seen=seen)
        )
        if path != CHANGELOG:
            problems.extend(platform_page_problems(lines, path, manifest))

    guide_texts = {
        path: "\n".join(line for _, line in lines)
        for path, lines in scanned.items()
        if path != CHANGELOG
    }
    guide_map_tokens = {
        match.group(1)
        for text in guide_texts.values()
        for match in MAP_TOKEN_RE.finditer(text)
    }
    problems.extend(mount_doc_problems(mounts, guide_map_tokens))
    problems.extend(documented_module_problems(guide_texts, manifest))

    index_text = (root / GUIDE_INDEX).read_text(encoding="utf-8")
    page_stems = {
        page.stem for page in (root / GUIDE_DIR).glob("*.md") if page.name != "index.md"
    }
    problems.extend(toctree_problems(index_text, page_stems))
    problems.extend(stale_allowlist(seen))
    return problems


# --- tests -----------------------------------------------------------------


def test_flags_an_unknown_layerapi_member() -> None:
    problems = token_problems(
        [(1, "`LayerApi.ghost(id)`")], "x.md", {"getStyle"}, {"read"}
    )
    assert problems == ["x.md:1: LayerApi.ghost is not a known symbol"]


def test_flags_an_unknown_core_layer_export() -> None:
    problems = token_problems(
        [(1, "`core.layer.ghost`")], "x.md", {"getStyle"}, {"read"}
    )
    assert problems == ["x.md:1: core.layer.ghost is not a known symbol"]


def test_released_section_is_not_scanned() -> None:
    text = "## [Unreleased]\n- fine\n## [0.4.0]\n- `LayerApi.setVisible` was removed\n"
    assert [line for _, line in unreleased_lines(text)] == ["- fine"]


def test_nested_capability_access_checks_the_first_segment_only() -> None:
    lines = [(1, "`LayerApi.capabilities.events`")]
    assert token_problems(lines, "x.md", {"capabilities"}, set()) == []


def test_a_module_path_is_not_a_token() -> None:
    assert (
        token_problems([(1, "see core/layer/registry.ts")], "x.md", set(), set()) == []
    )


def test_allowlist_matches_an_exact_token() -> None:
    allowed = {("x.md", "LayerApi.ghost"): "released note"}
    seen: set[tuple[str, str]] = set()
    lines = [(1, "`LayerApi.ghost` is historical")]
    assert token_problems(lines, "x.md", set(), set(), allowed, seen) == []
    assert seen == {("x.md", "LayerApi.ghost")}


def test_allowlist_that_no_longer_matches_is_stale() -> None:
    allowed = {("x.md", "LayerApi.ghost"): "released note"}
    assert stale_allowlist(set(), allowed) == [
        "x.md: stale allowlist entry: LayerApi.ghost (released note)"
    ]


def test_missing_unreleased_section_is_a_problem() -> None:
    assert unreleased_lines("## [0.4.0]\n- old") == []
    assert precondition_problems({"getStyle"}, {"read"}, [], 1) == [
        "CHANGELOG.md: no Unreleased section"
    ]


def test_empty_member_set_is_rejected() -> None:
    problems = precondition_problems(set(), set(), [(2, "- x")], 0)
    assert "foliplus/js/core/layer: no LayerApi members found" in problems
    assert "foliplus/js/core/layer: no exports found" in problems
    assert "doc/source/guide: no guide pages found" in problems


def test_interface_parser_reads_top_level_members_only() -> None:
    source = """
    interface Demo {
      /** a comment naming ghost: string */
      first: string;
      second?: (
        map: L.Map,
        option: { nested: number },
      ) => void;
      third: Record<string, { deep: boolean }>;
      // fourth: never;
    }
    """
    assert interface_members(source, "Demo") == {"first", "second", "third"}


def test_interface_parser_returns_empty_for_a_missing_interface() -> None:
    assert interface_members("interface Other { x: string; }", "Demo") == set()


def test_mount_parser_reads_every_field() -> None:
    source = """
    const MAP_API_MOUNTS = [
      { field: "one", face: "CONTRACT", reason: "field: \\"fake\\"" },
      // { field: "commented", face: "DATA" },
      { field: "two", face: "DATA" },
    ] as const;
    """
    assert map_api_mount_fields(source) == {"one", "two"}


def test_manifest_parser_reads_public_and_internal() -> None:
    source = """
    const PUBLIC_RUNTIME_EXPORTS = {
      "platform/demo": {
        public: ["a", "b"],
        internal: ["c"],
      },
    };
    """
    assert public_runtime_exports(source) == {
        "platform/demo": {"public": ["a", "b"], "internal": ["c"]}
    }


def test_manifest_parser_rejects_a_duplicate_entry() -> None:
    source = """
    const PUBLIC_RUNTIME_EXPORTS = {
      "platform/demo": { public: ["a"], internal: [] },
      "platform/demo": { public: ["b"], internal: [] },
    };
    """
    try:
        public_runtime_exports(source)
    except ValueError as error:
        assert "duplicate" in str(error)
    else:  # pragma: no cover - the duplicate must be rejected
        raise AssertionError("a duplicate manifest entry was accepted")


def test_manifest_parser_rejects_an_unclassified_name() -> None:
    source = """
    const PUBLIC_RUNTIME_EXPORTS = {
      "platform/demo": { public: ["a"], internal: ["a"] },
    };
    """
    try:
        public_runtime_exports(source)
    except ValueError as error:
        assert "twice" in str(error)
    else:  # pragma: no cover - the overlap must be rejected
        raise AssertionError("an overlapping manifest entry was accepted")


def test_map_token_must_be_a_member() -> None:
    problems = map_token_problems([(1, "`map.foliplus.ghost`")], "x.md", {"LayerApi"})
    assert problems == ["x.md:1: map.foliplus.ghost is not a MapFoliplus member"]


def test_window_token_must_be_a_member() -> None:
    manifest = {"platform/storage": {"public": ["loadRecord"], "internal": []}}
    problems = window_token_problems(
        [(1, "`window.foliplus.ghost`")], "x.md", {"core"}, manifest
    )
    assert problems == ["x.md:1: window.foliplus.ghost is not a Foliplus member"]


def test_platform_module_must_be_in_the_manifest() -> None:
    problems = window_token_problems(
        [(1, "`window.foliplus.platform.ghost`")], "x.md", {"platform"}, {}
    )
    assert problems == [
        "x.md:1: window.foliplus.platform.ghost is not in PUBLIC_RUNTIME_EXPORTS"
    ]


def test_platform_export_must_be_public() -> None:
    manifest = {"platform/demo": {"public": ["shown"], "internal": ["hidden"]}}
    problems = window_token_problems(
        [(1, "`window.foliplus.platform.demo.hidden`")],
        "x.md",
        {"platform"},
        manifest,
    )
    assert problems == [
        "x.md:1: window.foliplus.platform.demo.hidden is not a public runtime export"
    ]


def test_platform_page_must_name_every_public_export() -> None:
    manifest = {"platform/demo": {"public": ["shown", "missing"], "internal": []}}
    problems = platform_page_problems(
        [(1, "`window.foliplus.platform.demo` then `shown`")], "x.md", manifest
    )
    assert problems == [
        "x.md:1: platform/demo public name missing is not documented on the page"
    ]


def test_platform_page_must_not_name_an_internal_export() -> None:
    manifest = {"platform/demo": {"public": [], "internal": ["hidden"]}}
    problems = platform_page_problems(
        [(1, "`window.foliplus.platform.demo` and `hidden`")], "x.md", manifest
    )
    assert problems == [
        "x.md:1: platform/demo internal name hidden is documented as public"
    ]


def test_every_manifest_module_is_documented() -> None:
    manifest = {
        "platform/demo": {"public": ["a"], "internal": []},
        "platform/other": {"public": ["b"], "internal": []},
    }
    problems = documented_module_problems(
        {"x.md": "see window.foliplus.platform.demo"}, manifest
    )
    assert problems == [
        "doc/source/guide: platform/other is public but no guide page documents "
        "window.foliplus.platform.other"
    ]


def test_every_mount_is_documented() -> None:
    assert mount_doc_problems({"events", "hint"}, {"hint"}) == [
        "doc/source/guide: MAP_API_MOUNTS field map.foliplus.events is not documented"
    ]


def test_toctree_must_match_the_page_set() -> None:
    index = """
    :::{toctree}
    :maxdepth: 1

    public-api
    layer-api
    duplicate
    duplicate
    ghost
    :::
    """
    problems = toctree_problems(index, {"public-api", "layer-api", "unregistered"})
    assert "doc/source/guide/index.md: duplicate toctree entry: duplicate" in problems
    assert "doc/source/guide/index.md: toctree entry has no page: ghost" in problems
    assert "doc/source/guide/unregistered.md: page is not in the toctree" in problems


def test_toctree_without_public_api_is_a_problem() -> None:
    assert "doc/source/guide/index.md: public-api is not registered" in (
        toctree_problems(":::{toctree}\nlayer-api\n:::", {"layer-api"})
    )


def test_toctree_options_and_blank_lines_are_skipped() -> None:
    index = ":::{toctree}\n:maxdepth: 1\n\nlayer-api\n:::\n"
    assert toctree_entries(index) == ["layer-api"]


def test_toctree_rejects_an_unclosed_block() -> None:
    try:
        toctree_entries(":::{toctree}\nlayer-api\n")
    except ValueError as error:
        assert "unclosed" in str(error)
    else:  # pragma: no cover - an unclosed block must be rejected
        raise AssertionError("an unclosed toctree was accepted")


def test_toctree_title_keeps_the_target() -> None:
    assert toctree_entries(":::{toctree}\nAPI <public-api>\n:::") == ["public-api"]


def test_balanced_body_rejects_an_unbalanced_block() -> None:
    try:
        balanced_body("{ a: 1", 0, "{", "}")
    except ValueError as error:
        assert "unbalanced" in str(error)
    else:  # pragma: no cover - an unbalanced block must be rejected
        raise AssertionError("an unbalanced block was accepted")


def test_manifest_parser_returns_empty_without_the_literal() -> None:
    assert public_runtime_exports("const OTHER = {};") == {}


def test_surface_preconditions_reject_empty_sources() -> None:
    problems = surface_precondition_problems(set(), set(), set(), {})
    assert problems == [
        "foliplus/js/type/global.d.ts: no MapFoliplus members found",
        "foliplus/js/type/global.d.ts: no Foliplus members found",
        "foliplus/js/core/mapApi.ts: no MAP_API_MOUNTS fields found",
        "script/build/global-surface.mjs: no PUBLIC_RUNTIME_MODULES entries found",
    ]


def test_real_tree_is_clean() -> None:
    # End to end: the checked-out tree names only symbols that exist.
    assert scan_problems() == []
