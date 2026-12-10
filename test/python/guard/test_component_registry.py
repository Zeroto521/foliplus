"""Component registration consistency.

A control must appear in every registration point the dual-stack build and
docs rely on. Discover the canonical set from the filesystem (Python control
modules + JS component dirs with an entry), then assert each point matches.

Missing one registration used to surface as an opaque unrelated failure later;
this test fails with an explicit checklist instead.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable
from pathlib import Path

import pytest
from shared.name_table import diff_name_table

ROOT = Path(__file__).resolve().parents[3]
PKG = ROOT / "foliplus"

#: Base class, not a public control component.
_NON_CONTROL_MODULES = frozenset({"BaseControl"})

#: JS dirs that are shared runtime, not control components (mirrors build.mjs).
_NON_COMPONENT_JS_DIRS = frozenset({"core", "common", "runtime", "type"})

#: COMPONENTS entries that are controller plumbing, not control components.
_NON_CONTROL_COMPONENTS = frozenset({"LayerController"})

#: api.rst autosummary entries that are not control components.
_NON_CONTROL_DOC_ENTRIES = frozenset({"BaseControl", "LocaleConfig", "locale"})

#: __all__ entries that are not control components.
_NON_CONTROL_INIT_EXPORTS = frozenset({"BaseControl", "LocaleConfig"})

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
    assert not diff.tableOnly and not diff.setOnly, (
        f"{source} is out of sync: table-only={diff.tableOnly} "
        f"set-only={diff.setOnly}\n{_SCAFFOLD}"
    )


def _init_import_rows(text: str) -> list[str]:
    """Control names in foliplus/__init__.py's import table."""
    return re.findall(r"^from \.control\.(\w+) import \1$", text, re.M)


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
        problems.extend(f"table-only: {name}" for name in diff.tableOnly)
        problems.extend(f"set-only: {name}" for name in diff.setOnly)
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

    def test_locale_tables_have_code_and_name(self, controls: set[str]):
        """Each table must declare its language so resolve_locale can pick it up."""
        bad = []
        for name in sorted(controls):
            for code in ("en", "zh"):
                path = PKG / "locale" / f"{name}.{code}.json"
                table = json.loads(path.read_text(encoding="utf-8"))
                if table.get("locale.code") != code or not table.get("locale.name"):
                    bad.append(str(path.relative_to(ROOT)))
        assert not bad, f"locale tables missing locale.code/locale.name: {bad}"


class TestJsRegistries:
    def test_listed_in_components_constant(self, controls: set[str]):
        text = _read(PKG / "js" / "core" / "lifecycle" / "component.ts")
        rows = [
            n
            for n in re.findall(r'^\s+(\w+): "\w+",', text, re.M)
            if n not in _NON_CONTROL_COMPONENTS
        ]
        assert rows, "parsed no COMPONENTS entries from component.ts"
        assert controls, "control set is empty"
        diff = diff_name_table(rows, controls)
        assert not diff.tableOnly and not diff.setOnly, (
            f"core/lifecycle/component.ts COMPONENTS is out of sync: "
            f"table-only={diff.tableOnly} set-only={diff.setOnly}\n"
            f'Add `{{Name}}: "{{Name}}",` or remove the stale entry. {_SCAFFOLD}'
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
        assert not diff.tableOnly and not diff.setOnly, (
            f"doc/source/api.rst is out of sync: table-only={diff.tableOnly} "
            f"set-only={diff.setOnly}\n{_SCAFFOLD}"
        )

    def test_readme_table_lists_controls(self, controls: set[str]):
        text = _read(ROOT / "README.md")
        rows = re.findall(r"\*\*([A-Za-z]\w*Control)\*\*", text)
        assert rows, "parsed no **XControl** entries from README.md"
        assert controls, "control set is empty"
        diff = diff_name_table(rows, controls)
        assert not diff.tableOnly and not diff.setOnly, (
            f"README.md features table is out of sync: table-only="
            f"{diff.tableOnly} set-only={diff.setOnly}\n{_SCAFFOLD}"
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
        from test_locale import _JS_USED_KEYS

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
