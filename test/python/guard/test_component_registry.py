"""Component registration consistency.

A control must appear in every registration point the dual-stack build and
docs rely on. Discover the canonical set from the filesystem (Python control
modules + JS component dirs with an entry), then assert each point matches.

The last section crosses the identity tables instead: the generated roster,
each entry's owner namespace and the artifact ID/suffix stems. They describe
one component in four grammars (class name, compile-time reference, capability
authority, external id), so a guard cannot prove them equal - only that each
table still says the same component and that no table went empty or stale.

Missing one registration used to surface as an opaque unrelated failure later;
this test fails with an explicit checklist instead.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable
from pathlib import Path

import pytest
from kit.name_table import diff_name_table
from test_locale import _JS_USED_KEYS

ROOT = Path(__file__).resolve().parents[3]
PKG = ROOT / "foliplus"

#: Base class, not a public control component.
_NON_CONTROL_MODULES = frozenset({"BaseControl"})

#: JS dirs that are shared runtime, not control components (mirrors build.mjs).
_NON_COMPONENT_JS_DIRS = frozenset({"core", "common", "runtime", "type"})

#: api.rst autosummary entries that are not control components.
_NON_CONTROL_DOC_ENTRIES = frozenset({"BaseControl", "LocaleConfig", "locale"})

#: __all__ entries that are not control components.
_NON_CONTROL_INIT_EXPORTS = frozenset(
    {
        "BaseControl",
        "CustomProvider",
        "LocaleConfig",
        "ProviderEndpoint",
        "ProviderOverrides",
    }
)

#: Locale tables shared by every control, not owned by one.
_NON_LOCALE_TABLES = frozenset({"common"})

#: The one coverage-exclude glob for control entry modules.
_VITEST_INDEX_GLOBS = (
    "foliplus/js/control/*/index.ts",
    "foliplus/js/control/**/index.ts",
)

#: Every miss-points here — the scaffold is the happy path, this test is the net.
_SCAFFOLD = "Prefer: npm run new-control -- <NameControl>"


def discover_python_controls() -> set[str]:
    names: set[str] = set()
    for path in (PKG / "control").glob("*"):
        # Directory package: control/<Name>/control.py
        if path.is_dir():
            control = path / "control.py"
            stem = path.name
        # Single-file module: control/<Name>.py
        elif path.is_file() and path.suffix == ".py":
            control = path
            stem = path.stem
        else:
            continue
        if not control.is_file():
            continue
        # Package infrastructure (__init__.py) and private helper modules are
        # not control components: foliplus/control is now a regular package,
        # so the glob also yields its __init__.py.
        if stem in _NON_CONTROL_MODULES or stem.startswith("_"):
            continue
        names.add(stem)
    return names


def discover_js_components() -> set[str]:
    names: set[str] = set()
    js_root = PKG / "js" / "control"
    if not js_root.is_dir():
        return names
    for entry in js_root.iterdir():
        if not entry.is_dir():
            continue
        if (entry / "index.ts").is_file() or (entry / "index.js").is_file():
            names.add(entry.name)
    return names


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def _assert_two_way(rows: list[str], controls: set[str], *, source: str) -> None:
    """Assert one registration table matches the control set in both directions.

    An empty table or an empty control set is a vacuous pass, so both are
    rejected before the diff: a scan that matched nothing must never be green.
    """
    assert rows, f"parsed no entries from {source}"
    assert controls, "control set is empty"
    diff = diff_name_table(rows, controls)
    assert not diff.table_only and not diff.set_only, (
        f"{source} is out of sync: table-only={diff.table_only} "
        f"set-only={diff.set_only}\n{_SCAFFOLD}"
    )


def _init_import_rows(text: str) -> list[str]:
    """Control names in foliplus/__init__.py's import table.

    A control may be imported alone (``from .control.X import X``) or as part of
    a parenthesized multi-name import (``from .control.X import A, B, X``); the
    import module names the control in both forms, so long as the control is
    actually one of the imported names.
    """
    rows: list[str] = []
    lines = text.splitlines()
    for index, line in enumerate(lines):
        match = re.match(r"^from \.control\.(\w+) import\s*(.*)$", line)
        if not match:
            continue
        module = match.group(1)
        imported = match.group(2)
        # A parenthesized multi-name import wraps across lines; gather until
        # the closing paren so every imported name is visible to the check.
        while "(" in imported and ")" not in imported and index + 1 < len(lines):
            index += 1
            imported += lines[index]
        names = {
            part.strip()
            for part in imported.replace("(", " ").replace(")", " ").split(",")
        }
        if module in names:
            rows.append(module)
    return rows


def _init_all_rows(text: str) -> list[str]:
    """Control names in foliplus/__init__.py's __all__ table."""
    block = re.search(r"^__all__ = \[(.*?)^\]", text, re.M | re.S)
    assert block, "foliplus/__init__.py has no __all__ block"
    return [
        name
        for name in re.findall(r'^\s+"(\w+)",$', block.group(1), re.M)
        if name not in _NON_CONTROL_INIT_EXPORTS
    ]


def _locale_table_rows(stems: Iterable[str]) -> list[str]:
    """Control names owning at least one locale table (common excluded)."""
    return sorted({stem.split(".")[0] for stem in stems} - _NON_LOCALE_TABLES)


def _glob_matches(path: str, pattern: str) -> bool:
    """Match a repo path against a glob where a single star stays in one segment.

    fnmatch lets a single star cross a slash, so control/*/index.ts also
    matches a nested control/a/b/index.ts. A segment-aware translation keeps
    a single star to one path segment and lets only a double star cross
    separators.
    """
    parts = pattern.split("/")
    segments: list[str] = []
    for index, part in enumerate(parts):
        last = index == len(parts) - 1
        if part == "**":
            # A double star matches zero or more whole segments: a/**/b must
            # also match a/b, so the separator is part of the optional group.
            segments.append(".*" if last else "(?:[^/]+/)*")
        elif part == "*":
            segments.append("[^/]*")
        else:
            segments.append(re.escape(part))
        if not last and part != "**":
            segments.append("/")
    return re.fullmatch("".join(segments), path) is not None


def _vitest_index_problems(text: str, controls: set[str]) -> list[str]:
    """Problems with the coverage-exclude entry for control index modules.

    The exclude block is located inside the coverage object (a decoy exclude
    earlier in the file must not be read), the glob string is pinned (a loose
    early return let it drift), it must cover every control with a
    segment-aware match, and a per-control listing is diffed both ways. An
    empty exclude block is reported, not treated as covered.
    """
    problems: list[str] = []
    assert controls, "control set is empty"
    coverage = text.find("coverage:")
    scope = text[coverage:] if coverage != -1 else text
    block = re.search(r"exclude:\s*\[(.*?)\]", scope, re.S)
    if not block:
        return ["vitest.config.mjs has no coverage exclude block"]
    exclude = block.group(1)
    globs = [glob for glob in _VITEST_INDEX_GLOBS if glob in exclude]
    listing = re.findall(r"foliplus/js/control/(\w+)/index\.ts", exclude)
    if globs:
        if len(globs) > 1:
            problems.append(f"more than one index glob: {globs}")
        glob = globs[0]
        uncovered = [
            name
            for name in sorted(controls)
            if not _glob_matches(f"foliplus/js/control/{name}/index.ts", glob)
        ]
        problems.extend(f"glob {glob} does not cover {name}" for name in uncovered)
    elif listing:
        diff = diff_name_table(listing, controls)
        problems.extend(f"table-only: {name}" for name in diff.table_only)
        problems.extend(f"set-only: {name}" for name in diff.set_only)
    elif "index.ts" in exclude:
        problems.append(
            "index.ts exclude is neither the pinned glob nor a per-control listing"
        )
    else:
        problems.append("no control index.ts entry is excluded")
    return problems


@pytest.fixture(scope="module")
def controls() -> set[str]:
    py = discover_python_controls()
    js = discover_js_components()
    # A complete control exists on both sides; report each half separately
    # when they diverge.
    return py | js


class TestDiscovery:
    def test_python_and_js_sets_match(self):
        py = discover_python_controls()
        js = discover_js_components()
        assert py == js, (
            f"Python-only: {sorted(py - js)}; JS-only: {sorted(js - py)}\n"
            "Every *Control.py needs foliplus/js/<Name>/index.ts and vice versa."
        )

    def test_at_least_one_control(self):
        assert discover_python_controls(), "no controls discovered"


class TestPythonPackage:
    def test_exported_from_init(self, controls: set[str]):
        text = _read(PKG / "__init__.py")
        _assert_two_way(
            _init_import_rows(text), controls, source="foliplus/__init__.py imports"
        )
        _assert_two_way(
            _init_all_rows(text), controls, source="foliplus/__init__.py __all__"
        )

    def test_locale_tables_exist(self, controls: set[str]):
        rows = _locale_table_rows(p.stem for p in (PKG / "locale").glob("*.json"))
        _assert_two_way(rows, controls, source="foliplus/locale/*.json")

    def test_locale_tables_exist_for_both_languages(self, controls: set[str]):
        """Every control ships an en and a zh table so resolve_locale can pick one.

        A table's language is its filename and no table declares a language
        header; test/python/guard/test_locale.py owns that rule. This test only
        keeps the per-control registration complete.
        """
        missing = [
            str((PKG / "locale" / f"{name}.{code}.json").relative_to(ROOT))
            for name in sorted(controls)
            for code in ("en", "zh")
            if not (PKG / "locale" / f"{name}.{code}.json").is_file()
        ]
        assert not missing, f"locale tables missing: {missing}"


class TestJsRegistries:
    def test_listed_in_components_constant(self, controls: set[str]):
        text = _read(PKG / "js" / "core" / "lifecycle" / "componentRegistry.ts")
        rows = [key for key, _ in _COMPONENTS_ENTRY.findall(text)]
        assert rows, "parsed no COMPONENTS entries from componentRegistry.ts"
        assert controls, "control set is empty"
        diff = diff_name_table(rows, controls)
        assert not diff.table_only and not diff.set_only, (
            f"core/lifecycle/componentRegistry.ts COMPONENTS is out of sync: "
            f"table-only={diff.table_only} set-only={diff.set_only}\n"
            f"Regenerate from the Python schema dump. {_SCAFFOLD}"
        )


def _autosummary_entries(text: str) -> list[str]:
    """Names in api.rst's autosummary block, ignoring other directives."""
    block = re.search(r"^\.\. autosummary::\n(?:.*\n)*?(?=^\.\. |\Z)", text, re.M)
    assert block, "api.rst has no autosummary directive"
    return re.findall(r"^\s+([A-Za-z]\w*)\s*$", block.group(0), re.M)


class TestDocs:
    def test_api_rst_lists_controls(self, controls: set[str]):
        text = _read(ROOT / "doc" / "source" / "api.rst")
        rows = [
            n for n in _autosummary_entries(text) if n not in _NON_CONTROL_DOC_ENTRIES
        ]
        assert rows, "parsed no autosummary entries from api.rst"
        assert controls, "control set is empty"
        diff = diff_name_table(rows, controls)
        assert not diff.table_only and not diff.set_only, (
            f"doc/source/api.rst is out of sync: table-only={diff.table_only} "
            f"set-only={diff.set_only}\n{_SCAFFOLD}"
        )

    def test_readme_table_lists_controls(self, controls: set[str]):
        text = _read(ROOT / "README.md")
        rows = re.findall(r"\*\*([A-Za-z]\w*Control)\*\*", text)
        assert rows, "parsed no **XControl** entries from README.md"
        assert controls, "control set is empty"
        diff = diff_name_table(rows, controls)
        assert not diff.table_only and not diff.set_only, (
            f"README.md features table is out of sync: table-only="
            f"{diff.table_only} set-only={diff.set_only}\n{_SCAFFOLD}"
        )


class TestPythonTests:
    def test_build_components_derived_from_package(self):
        """test_build.py must derive COMPONENTS from the package (not a hand list)."""
        text = _read(ROOT / "test" / "python" / "script" / "build" / "test_build.py")
        assert "glob" in text and "control/*" in text, (
            "test_build.py should discover COMPONENTS via "
            'Path(foliplus.__file__).parent.glob("control/*")'
        )

    def test_locale_used_keys_cover_control_prefixes(self, controls: set[str]):
        """Every control with locale tables must contribute at least one key
        to _JS_USED_KEYS, otherwise the unused-key test will fire oddly and
        new controls look registered while their strings are dead."""
        missing = [
            n
            for n in sorted(controls)
            if not any(k.startswith(f"{n}.") for k in _JS_USED_KEYS)
        ]
        assert not missing, (
            f"no <Name>.* keys in _JS_USED_KEYS for: {missing}\n"
            f'Add the keys the JS actually uses (T("...") under CONST.name). {_SCAFFOLD}'
        )


class TestVitestCoverageExcludes:
    def test_index_entries_excluded(self, controls: set[str]):
        text = _read(ROOT / "vitest.config.mjs")
        problems = _vitest_index_problems(text, controls)
        assert not problems, f"vitest coverage exclude is not complete: {problems}"


_CONTROL_PROBE = frozenset({"LayerControl", "SearchControl"})


class TestRedTeeth:
    """Each registration guard must go RED on a ghost, a reverse miss and an
    empty source: a guard that only ever passes is not proven."""

    @staticmethod
    def _message(rows: list[str], controls: set[str]) -> str:
        with pytest.raises(AssertionError) as caught:
            _assert_two_way(rows, controls, source="probe")
        return str(caught.value)

    def test_init_import_table_reports_all_three_failures(self):
        assert "table-only=['GhostControl']" in self._message(
            ["GhostControl", "LayerControl", "SearchControl"], _CONTROL_PROBE
        )
        assert "set-only=['SearchControl']" in self._message(
            ["LayerControl"], _CONTROL_PROBE
        )
        assert "parsed no entries from probe" in self._message([], _CONTROL_PROBE)

    def test_init_all_table_reports_all_three_failures(self):
        text = '__all__ = [\n    "BaseControl",\n    "GhostControl",\n]\n'
        rows = _init_all_rows(text)
        assert rows == ["GhostControl"]  # BaseControl is non-control plumbing
        assert "table-only=['GhostControl']" in self._message(rows, _CONTROL_PROBE)
        assert "set-only=['SearchControl']" in self._message(
            _init_all_rows('__all__ = [\n    "LayerControl",\n]\n'), _CONTROL_PROBE
        )
        assert "parsed no entries from probe" in self._message(
            _init_all_rows("__all__ = [\n]\n"), _CONTROL_PROBE
        )

    def test_locale_table_reports_all_three_failures(self):
        rows = _locale_table_rows(["LayerControl.en", "GhostControl.en", "common.en"])
        assert rows == ["GhostControl", "LayerControl"]
        assert "table-only=['GhostControl']" in self._message(rows, _CONTROL_PROBE)
        assert "set-only=['SearchControl']" in self._message(
            _locale_table_rows(["LayerControl.en"]), _CONTROL_PROBE
        )
        assert "parsed no entries from probe" in self._message(
            _locale_table_rows(["common.en"]), _CONTROL_PROBE
        )

    def test_vitest_glob_is_pinned_and_covers_every_control(self):
        text = 'coverage: { exclude: ["foliplus/js/control/*/index.ts"] }'
        assert _vitest_index_problems(text, _CONTROL_PROBE) == []
        unpinned = 'coverage: { exclude: ["foliplus/js/control/**/*/index.ts"] }'
        assert _vitest_index_problems(unpinned, _CONTROL_PROBE) == [
            "index.ts exclude is neither the pinned glob nor a per-control listing"
        ]

    def test_vitest_listing_reports_all_three_failures(self):
        ghost = (
            'exclude: ["foliplus/js/control/GhostControl/index.ts", '
            '"foliplus/js/control/LayerControl/index.ts"]'
        )
        assert "table-only: GhostControl" in _vitest_index_problems(
            ghost, _CONTROL_PROBE
        )
        missing = 'exclude: ["foliplus/js/control/LayerControl/index.ts"]'
        assert "set-only: SearchControl" in _vitest_index_problems(
            missing, _CONTROL_PROBE
        )
        assert _vitest_index_problems("coverage: { exclude: [] }", _CONTROL_PROBE) == [
            "no control index.ts entry is excluded"
        ]

    def test_vitest_exclude_block_is_located_inside_coverage(self):
        decoy = (
            'const other = { exclude: ["decoy"] };\n'
            'coverage: { exclude: ["foliplus/js/control/*/index.ts"] }'
        )
        assert _vitest_index_problems(decoy, _CONTROL_PROBE) == []

    def test_index_glob_star_stays_in_one_path_segment(self):
        one = "foliplus/js/control/*/index.ts"
        deep = "foliplus/js/control/**/index.ts"
        assert _glob_matches("foliplus/js/control/LayerControl/index.ts", one)
        assert not _glob_matches(
            "foliplus/js/control/LayerControl/nested/index.ts", one
        )
        assert _glob_matches("foliplus/js/control/LayerControl/nested/index.ts", deep)
        assert _glob_matches("a/x/b", "a/**/b")
        assert _glob_matches("a/b", "a/**/b")


class TestScaffoldWiring:
    def test_npm_script_registered(self):
        text = _read(ROOT / "package.json")
        assert '"new-control"' in text and "script/tool/new-control.mjs" in text

    def test_scaffold_uses_core_control_env(self):
        """After the clustering createControlEnv is reached through the lifecycle barrel."""
        text = _read(ROOT / "script" / "tool" / "new-control.mjs")
        assert "#core/lifecycle/index.js" in text
        assert "#core/guard.js" not in text

    def test_scaffold_script_exists(self):
        assert (ROOT / "script" / "tool" / "new-control.mjs").is_file()


# ── component identity: roster, owner namespace, artifact stems ───────────
#
# One component is named in four places, each with its own grammar and
# authority:
#
#   CONFIG.name      Python class name            runtime + build key
#   COMPONENTS       generated roster             compile-time reference
#   ownerNamespace   capability authority         lower-case dotted
#   ID / suffix      external artifact name       snake case
#
# The roster is the projection of CONFIG.name; the namespace is an independent
# authority claim (it is not derivable: a provider may own several classes and
# a third-party namespace carries its package identity); the artifact stem is
# owned by whoever owns the artifact. This guard holds the three tables to the
# roster. It is deliberately rule + explicit exception: a future component
# that wants a different namespace must say so in the override table with a
# reason, and a stale override fails.

_REGISTRY_TS = PKG / "js" / "core" / "lifecycle" / "componentRegistry.ts"
_CONTROL_JS_DIR = PKG / "js" / "control"
_JS_ROOT = PKG / "js"
_COMPONENTS_ENTRY = re.compile(r'^\s{2}(\w+): "(\w+)",', re.M)
# The entry either spells the namespace literally or reads the IDENTITY token
# from its const module: both are one declaration, so both forms parse.
_NAMESPACE_CALL = re.compile(
    r'^\s*(?:\.\.\.)?coreOwnerNamespace\((?:"([^"]+)"|([\w.]+))\),?\s*$', re.M
)
_IDENTITY_FIELD = re.compile(
    r'(?:^|[{,]\s*)(namespace|idPrefix|storageSuffix): "([^"]+)"', re.M
)
#: A control's identity is one stem; the namespace/idPrefix/storageSuffix derive.
_IDENTITY_STEM = re.compile(r'identityOf\("([^"]+)"\)', re.M)
_ID_CONST = re.compile(r'^\s*const ID = "([^"]+)"', re.M)
_SUFFIX_CONST = re.compile(r'^\s*const STORAGE_SUFFIX = "([^"]+)"', re.M)
_FOLIPLUS_ID_PREFIX = "foliplus_"

#: Control -> namespace stem when it deliberately differs from the class name
#: (``<Name>Control`` minus the suffix, lower-cased). Empty today; every entry
#: must carry a reason and is asserted to still be needed.
_NAMESPACE_STEM_OVERRIDES: dict[str, str] = {}

#: Repo-relative file -> reason its ``ID``/``STORAGE_SUFFIX`` is not tied to a
#: component stem. Empty today; stale entries fail like the namespace table.
_ARTIFACT_STEM_OVERRIDES: dict[str, str] = {}


def _rel(path: Path) -> str:
    return path.relative_to(ROOT).as_posix()


def _source(path: Path, sources: dict[str, str] | None) -> str:
    """File text, or the injected text for a source-scan RED."""
    rel = _rel(path)
    if sources is not None and rel in sources:
        return sources[rel]
    return path.read_text(encoding="utf-8")


def _stem_of(control: str) -> str:
    return control.removesuffix("Control").lower()


def _production_ts_files() -> list[Path]:
    return sorted(_JS_ROOT.rglob("*.ts"))


def _namespace_of(
    entry: Path, sources: dict[str, str] | None
) -> tuple[str | None, str | None]:
    """``(namespace, problem)`` for one control entry.

    A literal argument is the value; a token argument resolves to the one
    ``namespace`` field of the entry's const module, so the declaration can
    move next to the artifact tokens without the guard losing it. The const
    module is the one location a control's identity tokens live; a control
    without one reports the missing file rather than passing silently.
    """
    calls = _NAMESPACE_CALL.findall(_source(entry, sources))
    if len(calls) != 1:
        return None, (
            f"{_rel(entry)}: expected exactly one coreOwnerNamespace(...), "
            f"found {len(calls)}"
        )
    literal, _token = calls[0]
    if literal:
        return literal, None
    const = entry.parent / "const.ts"
    const_text = _source(const, sources)
    stems = _IDENTITY_STEM.findall(const_text)
    if stems:
        if len(stems) != 1:
            return None, (
                f"{_rel(const)}: expected exactly one identityOf(...), "
                f"found {len(stems)}"
            )
        return f"foliplus.{stems[0]}", None
    values = [
        value
        for label, value in _IDENTITY_FIELD.findall(const_text)
        if label == "namespace"
    ]
    if len(values) != 1:
        return None, (
            f"{_rel(const)}: expected exactly one namespace identity field, "
            f"found {len(values)}"
        )
    return values[0], None


def _namespace_findings(
    sources: dict[str, str] | None,
) -> tuple[list[str], set[str]]:
    findings: list[str] = []
    seen: dict[str, str] = {}
    used_overrides: set[str] = set()
    for entry in sorted(_CONTROL_JS_DIR.glob("*/index.ts")):
        control = entry.parent.name
        namespace, problem = _namespace_of(entry, sources)
        if problem is not None:
            findings.append(problem)
            continue
        assert namespace is not None  # problem is None -> a value
        if namespace in seen:
            findings.append(
                f"namespace {namespace!r} is declared by both "
                f"{seen[namespace]} and {control}"
            )
        seen[namespace] = control
        default_stem = _stem_of(control)
        override = _NAMESPACE_STEM_OVERRIDES.get(control)
        if override is not None and namespace == f"foliplus.{override}":
            used_overrides.add(control)
        stem = override if override is not None else default_stem
        expected = f"foliplus.{stem}"
        if namespace != expected:
            findings.append(f"{control}: owner namespace {namespace!r} != {expected!r}")
    return findings, used_overrides


def _artifact_findings(
    known_stems: set[str], sources: dict[str, str] | None
) -> tuple[list[str], set[str]]:
    findings: list[str] = []
    used_overrides: set[str] = set()
    for path in _production_ts_files():
        rel = _rel(path)
        text = _source(path, sources)
        fields = _IDENTITY_FIELD.findall(text)
        stems = _IDENTITY_STEM.findall(text)
        ids = [v for label, v in fields if label == "idPrefix"] + _ID_CONST.findall(
            text
        )
        suffixes = [
            v for label, v in fields if label == "storageSuffix"
        ] + _SUFFIX_CONST.findall(text)
        namespaces = [v for label, v in fields if label == "namespace"]
        # One stem is the declaration: its three fields derive in the TS helper.
        for stem in stems:
            ids.append(f"{_FOLIPLUS_ID_PREFIX}{stem}")
            suffixes.append(stem)
            namespaces.append(f"foliplus.{stem}")

        # ID and idPrefix (or suffix and storageSuffix) in one file are two
        # spellings of one artifact identity: they must agree, or the alias
        # silently points at a different name than the identity token.
        if len(set(ids)) > 1:
            findings.append(f"{rel}: ID and idPrefix disagree: {sorted(set(ids))}")
        if len(set(suffixes)) > 1:
            findings.append(
                f"{rel}: STORAGE_SUFFIX and storageSuffix disagree: "
                f"{sorted(set(suffixes))}"
            )
        stems: set[str] = set()
        for label, values in (
            ("ID/idPrefix", ids),
            ("STORAGE_SUFFIX/storageSuffix", suffixes),
        ):
            for value in values:
                stripped = value.removeprefix(_FOLIPLUS_ID_PREFIX)
                stem = stripped.split("_")[0]
                stems.add(stem)
                if stem in known_stems:
                    continue
                if rel in _ARTIFACT_STEM_OVERRIDES:
                    used_overrides.add(rel)
                    continue
                findings.append(
                    f"{rel}: {label} {value!r} has unknown component stem "
                    f"{stem!r} (known: {sorted(known_stems)})"
                )
        # The authority namespace and the artifact stem in one file name the
        # same component; a rename on one side only must be red.
        for namespace in namespaces:
            if not namespace.startswith("foliplus."):
                findings.append(
                    f"{rel}: namespace {namespace!r} is not under the reserved "
                    "foliplus root"
                )
                continue
            tail = namespace.rsplit(".", 1)[-1]
            mismatched = sorted(stem for stem in stems if stem != tail)
            if mismatched:
                findings.append(
                    f"{rel}: namespace {namespace!r} does not match artifact "
                    f"stem(s) {mismatched}"
                )
    return findings, used_overrides


def _stale_override_findings(overrides: dict[str, str], used: set[str]) -> list[str]:
    """Overrides must still be needed: an entry whose case no longer occurs is
    an allowlist that now hides a future rename."""
    return [
        f"{key}: stale override ({reason}) - the case no longer occurs"
        for key, reason in overrides.items()
        if key not in used
    ]


def component_identity_findings(
    sources: dict[str, str] | None = None,
) -> list[str]:
    """Every cross-table identity problem, or [] when the tables agree.

    ``sources`` maps repo-relative paths to replacement text, so a test can
    inject one mutation and prove this scan reports it.
    """
    registry_text = _source(_REGISTRY_TS, sources)
    entries = _COMPONENTS_ENTRY.findall(registry_text)
    if not entries:
        return ["parsed no COMPONENTS entries from componentRegistry.ts"]

    findings: list[str] = []
    names = [key for key, _ in entries]
    if len(set(names)) != len(names):
        findings.append(f"duplicate COMPONENTS entries: {names}")
    for key, value in entries:
        if key != value:
            findings.append(f"{key}: COMPONENTS value {value!r} differs from its key")

    namespace_findings, used_namespaces = _namespace_findings(sources)
    findings.extend(namespace_findings)
    stems = {_stem_of(name) for name in names}
    artifact_findings, used_artifacts = _artifact_findings(stems, sources)
    findings.extend(artifact_findings)

    findings.extend(
        _stale_override_findings(_NAMESPACE_STEM_OVERRIDES, used_namespaces)
    )
    findings.extend(_stale_override_findings(_ARTIFACT_STEM_OVERRIDES, used_artifacts))
    return findings


class TestComponentIdentityTables:
    """The roster, owner namespace and artifact stems describe one set."""

    def test_tables_agree(self):
        assert component_identity_findings() == []

    def test_scan_is_non_vacuous(self):
        # An empty scan must never read as a clean table.
        entries = _COMPONENTS_ENTRY.findall(_read(_REGISTRY_TS))
        namespaces = [
            _namespace_of(entry, None)[0]
            for entry in sorted(_CONTROL_JS_DIR.glob("*/index.ts"))
        ]
        assert len(entries) == 8, entries
        assert len(namespaces) == 8, namespaces
        assert all(namespace is not None for namespace in namespaces), namespaces
        production = "\n".join(_read(path) for path in _production_ts_files())
        stems = _IDENTITY_STEM.findall(production)
        assert len(stems) == 8, stems
        # One stem derives every identity field: no control-specific storage
        # exception and no override table may come back.
        assert "IDENTITY_OVERRIDES" not in production
        assert "export_rect" not in production

    def test_red_value_drift(self):
        registry = _read(_REGISTRY_TS).replace(
            'MeasureControl: "MeasureControl"',
            'MeasureControl: "ExportControl"',
        )
        findings = component_identity_findings({_rel(_REGISTRY_TS): registry})
        assert any("differs from its key" in finding for finding in findings), findings

    def test_red_missing_and_duplicate_namespace(self):
        search = _CONTROL_JS_DIR / "SearchControl" / "const.ts"
        heatmap = _CONTROL_JS_DIR / "HeatmapControl" / "const.ts"
        missing = _read(search).replace('identityOf("search")', "")
        duplicate = _read(heatmap).replace(
            'identityOf("heatmap")',
            'identityOf("measure")',
        )
        findings = component_identity_findings(
            {_rel(search): missing, _rel(heatmap): duplicate}
        )
        assert any("exactly one namespace identity field" in f for f in findings), (
            findings
        )
        assert any("declared by both" in f for f in findings), findings

    def test_red_commented_out_namespace_is_not_a_declaration(self):
        entry = _CONTROL_JS_DIR / "SearchControl" / "index.ts"
        text = _read(entry).replace(
            "coreOwnerNamespace(IDENTITY.namespace)",
            "// coreOwnerNamespace(IDENTITY.namespace)",
        )
        findings = component_identity_findings({_rel(entry): text})
        assert any("exactly one coreOwnerNamespace" in f for f in findings), findings

    def test_red_unknown_artifact_stem(self):
        const = _CONTROL_JS_DIR / "MeasureControl" / "const.ts"
        text = _read(const).replace('identityOf("measure")', 'identityOf("ghost")')
        findings = component_identity_findings({_rel(const): text})
        assert any("unknown component stem" in f for f in findings), findings

    def test_red_namespace_and_artifact_stem_disagree(self):
        const = _CONTROL_JS_DIR / "MeasureControl" / "const.ts"
        text = _read(const).replace(
            'const IDENTITY = identityOf("measure");',
            'const IDENTITY = identityOf("measure");\n'
            'const LEGACY = { namespace: "foliplus.heatmap" } as const;',
        )
        findings = component_identity_findings({_rel(const): text})
        assert any("does not match artifact stem" in f for f in findings), findings

    def test_red_empty_scan(self):
        findings = component_identity_findings({_rel(_REGISTRY_TS): ""})
        assert findings == ["parsed no COMPONENTS entries from componentRegistry.ts"]

    def test_red_stale_override(self):
        findings = _stale_override_findings({"GhostControl": "reason"}, set())
        assert findings == [
            "GhostControl: stale override (reason) - the case no longer occurs"
        ]

    def test_artifact_override_is_honored_only_while_needed(self, monkeypatch):
        const = _CONTROL_JS_DIR / "MeasureControl" / "const.ts"
        monkeypatch.setitem(_ARTIFACT_STEM_OVERRIDES, _rel(const), "test reason")
        # No violating value -> the override is stale.
        assert any("stale override" in f for f in component_identity_findings())
        # A violating value -> the override is used and suppresses the finding.
        changed = _read(const).replace(
            'const IDENTITY = identityOf("measure");',
            'const IDENTITY = identityOf("measure");\n'
            'const STORAGE_SUFFIX = "ghost" as const;',
        )
        findings = component_identity_findings({_rel(const): changed})
        assert not any("unknown component stem" in f for f in findings), findings
        assert not any("stale override" in f for f in findings), findings

    def test_every_override_carries_a_reason(self):
        for key, reason in {
            **_NAMESPACE_STEM_OVERRIDES,
            **_ARTIFACT_STEM_OVERRIDES,
        }.items():
            assert reason.strip(), f"{key}: override reason must not be empty"

    def test_namespace_override_is_honored_only_while_needed(self, monkeypatch):
        measure = _CONTROL_JS_DIR / "MeasureControl" / "const.ts"
        monkeypatch.setitem(_NAMESPACE_STEM_OVERRIDES, "MeasureControl", "meas")
        # The entry still declares the default stem, so the override is unused
        # (and therefore reported stale by the caller).
        _, used = _namespace_findings(None)
        assert "MeasureControl" not in used
        # Once the entry really uses the override stem it is honored.
        changed = _read(measure).replace(
            'identityOf("measure")',
            'identityOf("meas")',
        )
        findings, used = _namespace_findings({_rel(measure): changed})
        assert "MeasureControl" in used
        assert not any("MeasureControl" in f for f in findings), findings
