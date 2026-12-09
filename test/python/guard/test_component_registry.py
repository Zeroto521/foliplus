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
        missing = [
            n
            for n in sorted(controls)
            if f"from .control.{n} import {n}" not in text or f'"{n}"' not in text
        ]
        assert not missing, (
            f"missing from foliplus/__init__.py: {missing}\n"
            f"Add `from .control.{{Name}} import {{Name}}` and __all__. {_SCAFFOLD}"
        )

    def test_locale_tables_exist(self, controls: set[str]):
        missing = []
        for name in sorted(controls):
            for code in ("en", "zh"):
                path = PKG / "locale" / f"{name}.{code}.json"
                if not path.is_file():
                    missing.append(str(path.relative_to(ROOT)))
        assert not missing, f"missing locale tables: {missing}\n{_SCAFFOLD}"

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
        # Prefer a glob; fall back to per-control listing.
        if (
            "foliplus/js/control/*/index.ts" in text
            or "foliplus/js/control/**/index.ts" in text
        ):
            return
        missing = [
            n
            for n in sorted(controls)
            if f"foliplus/js/control/{n}/index.ts" not in text
        ]
        assert not missing, (
            f"vitest coverage exclude missing index.ts for: {missing}\n"
            "Add them or switch the exclude to the glob foliplus/js/control/*/index.ts."
        )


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
