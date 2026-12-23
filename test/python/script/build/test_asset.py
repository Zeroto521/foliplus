"""Asset-availability contract tests.

The historical failure mode: ``dist/`` is gitignored, so a release built
without the JS/CSS gate produced a wheel that installed, imported, and
rendered maps with no controls at all. Nothing raised — the missing files
just read as ``""``.

These tests pin the opposite: a missing artifact is always a loud failure,
at whichever point the pipeline first touches it, and a real distribution
really does carry the artifacts.
"""

from __future__ import annotations

import glob
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tomllib
import types
import zipfile
from importlib.resources import files
from pathlib import Path

import folium
import pytest
from conftest import read_css, render, render_control

# `foliplus/__init__.py` re-binds the package attribute `foliplus.BaseControl`
# to the *class*, so `import foliplus.BaseControl` would hand back the class
# and `dist_dir` would be invisible. `foliplus._asset` is the module that owns
# the artifact pipeline (and therefore `dist_dir`); `BaseControl` re-exports it.
AssetsModule = importlib.import_module("foliplus._asset")

from foliplus import ExportControl, SearchControl
from foliplus.BaseControl import (
    MissingAssetsError,
    _build_component_template,
    _build_shared_header,
    _load_asset,
    control_assets,
    dist_dir,
    expected_artifacts,
)

# Single source for the artifact list: `script/build/build.mjs` writes
# `dist/manifest.json` on every real build, and both this file and
# `test/js/script/build/build.test.ts` read it. A new control is therefore
# asserted in both stacks without either suite re-deriving the names.
EXPECTED = expected_artifacts()

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPT_PATH = REPO_ROOT / "script" / "check" / "smoke_wheel.py"


@pytest.fixture
def dist_copy(monkeypatch, tmp_path):
    """A throwaway copy of dist/ for the missing-asset tests.

    Those tests prove the loud-failure contract by unlink-ing a bundled
    artifact and restoring it afterwards. Against the real dist/ that window
    is visible to every other test reading dist/ concurrently under xdist —
    the flaky pair was this module's mutators racing test_build.py's readers
    with ``-n auto``. Against a private copy per test they touch nothing the
    rest of the suite can see, so the race disappears rather than moving.
    ``_build_shared_header`` / ``_build_component_template`` resolve
    ``_asset.dist_dir`` at call time and key their caches by its artifact
    stamps, so the monkeypatch redirects them along with the unlink targets
    below and no manual cache_clear() is needed.
    """
    copy = tmp_path / "dist"
    shutil.copytree(dist_dir, copy)
    monkeypatch.setattr(AssetsModule, "dist_dir", copy)
    return copy


def _smoke_module() -> types.ModuleType:
    """`script/check/smoke_wheel.py`, loaded without importing the release stack.

    This file already imports `BaseControl`, so the cross-check belongs here
    rather than in `test_smoke_wheel.py`, which deliberately avoids it to stay
    lightweight enough to run without branca, numpy or pandas.
    """
    spec = importlib.util.spec_from_file_location("smoke_wheel_assert", SCRIPT_PATH)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


# ── Missing-asset behavior ─────────────────────────────────────────


def test_load_asset_missing_js_not_empty():
    """The silent `""` return is what produced the empty-shell packages."""
    with pytest.raises(MissingAssetsError, match="NoSuch") as exc:
        _load_asset(dist_dir / "foliplus-NoSuchControl.min.js")
    assert "bundled assets missing" in str(exc.value)


def test_load_asset_missing_css():
    with pytest.raises(MissingAssetsError, match="min.css"):
        _load_asset(dist_dir / "foliplus-NoSuchControl.min.css")


def test_error_paths_are_repo_relative():
    """A traceback from an installed copy must not point at the source tree."""
    err = MissingAssetsError([dist_dir / "foliplus-common.min.js"])
    assert "foliplus/dist" in str(err).replace("\\", "/")


def test_error_is_a_runtime_error():
    assert issubclass(MissingAssetsError, RuntimeError)


def test_shared_header_carries_the_schema_fingerprint(dist_copy):
    """The page-level diagnostic is written once per header, with the real value."""
    header = _build_shared_header()
    from foliplus._config_schema import schema_fingerprint

    assert f'window.foliplus.schema_fingerprint = "{schema_fingerprint()}";' in header
    # Shared asset: the header is built once and injected once per map, so the
    # fingerprint is a property of the page, not of any one control's CONF.
    assert header.count("window.foliplus.schema_fingerprint") == 1


def test_shared_header_stamps_page_data_before_the_runtime_runs(dist_copy):
    """The runtime reads the stamp synchronously, so the stamp must come first.

    A page-level value written after the bundle IIFE is invisible to the guard:
    the runtime has already initialized by the time the stamp lands. The same
    order contract covers the locale tables, which are page data too.
    """
    header = _build_shared_header()
    runtime_init = header.index("isInitialized")
    markers = (
        "window.foliplus.localeTables =",
        "window.foliplus.componentTables =",
        "window.foliplus.schema_fingerprint =",
    )
    for marker in markers:
        assert header.index(marker) < runtime_init, (
            f"{marker!r} is injected after the runtime initialized"
        )


def test_shared_header_limits_component_tables_to_the_figure_controls(dist_copy):
    """Only the controls on the figure ship their tables; every language stays.

    componentTables is the per-component locale payload injected once per map.
    Trimming by control is the point (a one-control page must not ship the other
    seven); trimming by language is forbidden because the browser auto-detects
    the language at runtime.
    """
    from foliplus.locale import _load_component_tables

    def tables_of(header: str) -> dict:
        match = re.search(r"window\.foliplus\.componentTables = (.*?);\n", header, re.S)
        assert match is not None
        return json.loads(match.group(1))

    all_tables = _load_component_tables()
    single = tables_of(_build_shared_header(["LayerControl"]))
    assert set(single) == {"LayerControl"}
    assert set(single["LayerControl"]) == set(all_tables["LayerControl"])

    both = tables_of(_build_shared_header(["LayerControl", "ExportControl"]))
    assert set(both) == {"LayerControl", "ExportControl"}

    assert tables_of(_build_shared_header([])) == {}


def test_shared_header_locale_code_trims_and_keeps_en_fallback(dist_copy):
    """An explicit locale trims the payload; the default and cache stay intact."""

    def tables_of(header: str) -> dict:
        match = re.search(r"window\.foliplus\.componentTables = (.*?);\n", header, re.S)
        assert match is not None
        return json.loads(match.group(1))

    components = ["LayerControl", "ExportControl"]
    zh = tables_of(_build_shared_header(components, "zh"))
    assert set(zh) == set(components)
    assert all(set(langs) in ({"zh"}, {"en"}) for langs in zh.values())
    assert any("zh" in langs for langs in zh.values())
    # An illegal code falls back to en per component.
    fallback = tables_of(_build_shared_header(components, "no-such-locale"))
    assert all(set(langs) == {"en"} for langs in fallback.values())
    # The default is not trimmed, and the code is part of the cache key.
    full = tables_of(_build_shared_header(components))
    assert any("zh" in langs for langs in full.values())
    assert zh != full


def test_component_tables_for_filters_an_explicit_locale_code():
    """An explicit locale_code trims languages; the default keeps them all.

    Trimming by language is opt-in only: the browser auto-detects at runtime,
    so no caller passes a code until that contract is decided.
    """
    from foliplus._asset import _component_tables_for

    both = _component_tables_for(("LayerControl", "ExportControl"))
    assert set(both) == {"LayerControl", "ExportControl"}
    assert all(langs for langs in both.values())

    en = _component_tables_for(("LayerControl",), "en")
    assert set(en) == {"LayerControl"}
    assert set(en["LayerControl"]) == {"en"}
    assert "zh" not in json.dumps(en, ensure_ascii=False)

    # An unknown code reads as English, never as the full table.
    fallback = _component_tables_for(("LayerControl",), "no-such-locale")
    assert set(fallback["LayerControl"]) == {"en"}


def test_component_tables_for_multi_control_page_is_deterministic():
    """A multi-control page keeps every named control, in locale file order."""
    from foliplus._asset import _component_tables_for

    names = ("LayerControl", "ExportControl", "HeatmapControl")
    en = _component_tables_for(names, "en")
    assert set(en) == set(names)
    assert all(set(langs) == {"en"} for langs in en.values())
    assert list(en) == sorted(en)


def test_shared_header_names_both_files(dist_copy):
    """Both shared artifacts missing → one error naming both, not two failures."""
    js = dist_copy / "foliplus-common.min.js"
    css = dist_copy / "foliplus-common.min.css"
    t_j, t_c = js.read_text(encoding="utf-8"), css.read_text(encoding="utf-8")
    try:
        js.unlink()
        css.unlink()
        with pytest.raises(MissingAssetsError, match="make build-js") as exc:
            _build_shared_header()
    finally:
        js.write_text(t_j, encoding="utf-8")
        css.write_text(t_c, encoding="utf-8")

    message = str(exc.value)
    assert "foliplus-common.min.js" in message and "foliplus-common.min.css" in message
    assert "make dist" in message


def test_shared_header_raises_with_one_present(dist_copy):
    """A partially built dist/ is unusable — no silent half-render."""
    js = dist_copy / "foliplus-common.min.js"
    t_j = js.read_text(encoding="utf-8")
    try:
        js.unlink()
        with pytest.raises(MissingAssetsError, match="foliplus-common.min.js") as exc:
            _build_shared_header()
    finally:
        js.write_text(t_j, encoding="utf-8")

    assert "foliplus-common.min.css" not in str(exc.value), (
        "only the missing file is named"
    )


@pytest.mark.parametrize("artifact", ("min.js", "min.css"))
def test_component_render_raises(artifact: str, dist_copy):
    """A component missing either artifact fails at attach time, loudly."""
    p = dist_copy / f"foliplus-SearchControl.{artifact}"
    t = p.read_text(encoding="utf-8")
    try:
        p.unlink()
        with pytest.raises(MissingAssetsError, match="SearchControl"):
            render_control(SearchControl())
    finally:
        p.write_text(t, encoding="utf-8")


def test_shared_header_via_control(dist_copy):
    """A control on the map makes render() reach the shared header."""
    js = dist_copy / "foliplus-common.min.js"
    t_j = js.read_text(encoding="utf-8")
    try:
        js.unlink()
        with pytest.raises(MissingAssetsError, match="common.min.js"):
            render_control(ExportControl())
    finally:
        js.write_text(t_j, encoding="utf-8")


def test_full_control_pipeline_renders():
    """Nothing missing → everything still renders."""
    assert "foliplus" in render_control(ExportControl())
    assert "foliplus" in render_control(SearchControl())


def test_dist_bundle_applies_svg_compression():
    """The dist bundles carry SVGO-compressed SVG strings (polyline → path).

    The source-transform onLoad guard once appended a hardcoded ``"/"`` to a
    ``path.resolve()``-based source dir, so the prefix never matched a
    backslash path on Windows and every source transform was silently
    skipped — bundles built there shipped the raw ``<polyline>`` chevron
    instead of a ``<path>``, tripping the fold-button browser test. Pinning
    the compressed form here guards the guard on every platform.
    """
    js = (dist_dir / "foliplus-LayerControl.min.js").read_text(encoding="utf-8")
    assert "<polyline" not in js, (
        "the FOLD chevron must be SVGO-compressed to a <path> — a raw "
        "polyline means the source-transform plugin was skipped on this "
        "platform (Windows path-separator guard)"
    )


# ── Distribution packaging ──────────────────────────────────────────


def _member_names(path: str) -> list[str]:
    """Archive member paths, normalized to forward slashes."""
    if path.endswith(".whl"):
        with zipfile.ZipFile(path) as archive:
            names = archive.namelist()
    else:
        with tarfile.open(path) as archive:
            names = archive.getnames()
    return [n.replace("\\", "/") for n in names]


def _dist_artifacts(path: str) -> set[str]:
    """`foliplus/dist/` members of a distribution archive, by basename.

    Wheels store the package at the archive root; an sdist nests it under
    `<distname>/`. Only files are counted — an sdist also carries the bare
    directory entry, which would otherwise be reported as a missing artifact.
    """
    out = set()
    for name in _member_names(path):
        parts = name.split("/")
        if "dist" not in parts:
            continue
        i = parts.index("dist")
        if len(parts) < i + 2 or parts[i - 1] != "foliplus":
            continue
        out.add(parts[-1])
    return out


TEMPLATE_ASSETS = ("template/bootstrap.js", "template/component.js.j2")


def _package_files(path: str) -> set[str]:
    """Every file under the package root of a distribution archive, relative to it.

    Same archive shapes as :func:`_dist_artifacts`: a wheel keeps the package at
    the root, an sdist nests it under ``<distname>/``; directories are dropped.
    """
    out = set()
    for name in _member_names(path):
        parts = name.split("/")
        if "foliplus" not in parts:
            continue
        i = parts.index("foliplus")
        tail = parts[i + 1 :]
        if not tail or tail[-1] == "":
            continue
        out.add("/".join(tail))
    return out


@pytest.mark.parametrize("pattern", ["*.whl", "*.tar.gz"])
def test_distributions_contain_template_assets(pattern):
    """A package without its JS templates installs fine but renders nothing."""
    archives = glob.glob(str(Path.cwd() / "dist" / pattern))
    if not archives:
        pytest.skip(f"no {pattern} built - run `make build-python` first")
    for archive in archives:
        missing = sorted(set(TEMPLATE_ASSETS) - _package_files(archive))
        assert not missing, f"{archive} is missing: {missing}"


def _package_data_files() -> set[str]:
    """Expand every declared package-data glob against the source package."""
    data = tomllib.loads((Path.cwd() / "pyproject.toml").read_text(encoding="utf-8"))
    patterns = data["tool"]["setuptools"]["package-data"]["foliplus"]
    root = REPO_ROOT / "foliplus"
    out = set()
    for pattern in patterns:
        out.update(
            p.relative_to(root).as_posix() for p in root.glob(pattern) if p.is_file()
        )
    return out


@pytest.mark.parametrize("pattern", ["*.whl", "*.tar.gz"])
def test_distributions_contain_all_package_data(pattern):
    """Every file pyproject ships is a member of every built distribution."""
    archives = glob.glob(str(Path.cwd() / "dist" / pattern))
    if not archives:
        pytest.skip(f"no {pattern} built - run `make build-python` first")
    required = _package_data_files()
    assert required, "package-data expanded to nothing"
    for archive in archives:
        missing = sorted(required - _package_files(archive))
        assert not missing, f"{archive} is missing: {missing}"


def test_template_assets_are_readable_resources():
    """The templates are package resources, read through importlib.resources."""
    component = AssetsModule._template_text("component.js.j2")
    bootstrap = AssetsModule._template_text("bootstrap.js")
    assert "{{ foliplus_js | safe }}" in component
    assert "{{ foliplus_css | safe }}" in component
    assert "window.foliplus" in bootstrap
    assert files("foliplus").joinpath("template", "bootstrap.js").is_file()


def test_missing_template_asset_fails_loudly():
    """A packaging mistake must not degrade to an empty script tag."""
    with pytest.raises(FileNotFoundError):
        AssetsModule._template_text("no-such-template.js")


def test_template_slot_must_exist_exactly_once():
    """A template edit that drops a slot fails loudly instead of silently."""
    with pytest.raises(RuntimeError, match="must contain"):
        AssetsModule._fill_template("bootstrap.js", {"@@FOLIPLUS_NO_SUCH_SLOT@@": "x"})


def test_template_slot_cannot_collide_with_its_value():
    """Data that happens to contain a slot marker must not be replaced twice."""
    colliding = "x @@FOLIPLUS_LOCALE_TABLES@@ y"
    with pytest.raises(RuntimeError, match="collides"):
        AssetsModule._fill_template(
            "bootstrap.js", {"@@FOLIPLUS_LOCALE_TABLES@@": colliding}
        )


HOSTILE_BUNDLE_JS = "const t = '{{ not_a_var }}'; // {% if x %} {# note #} }} %}"
HOSTILE_BUNDLE_CSS = "body { content: '{{ css }} {% raw %} {# x #} }} %}'; }"


class _RenderThis:
    """The two render-time fields the component template reads."""

    class _Parent:
        @staticmethod
        def get_name() -> str:
            return "map_probe"

    _parent = _Parent()
    _config_block = '{"name":"Probe","nested":{"k":"v"}}'


def test_bundle_text_is_never_parsed_as_jinja(monkeypatch):
    """A `{{`/`{%` inside a bundle is opaque data, not template syntax."""
    monkeypatch.setattr(
        AssetsModule,
        "_load_asset",
        lambda artifact: (
            HOSTILE_BUNDLE_JS if str(artifact).endswith(".js") else HOSTILE_BUNDLE_CSS
        ),
    )
    template = AssetsModule._build_component_template_cached(
        "SearchControl", ("hostile", "hostile", ()), "hostile-key"
    )
    rendered_script = template.module.script(_RenderThis(), {})
    rendered_html = template.module.html(_RenderThis(), {})
    assert HOSTILE_BUNDLE_JS in rendered_script
    assert HOSTILE_BUNDLE_CSS in rendered_html


class _NoStatResource:
    """Zip-like resource: read_text only, no stat()."""

    def __init__(self, root: Path) -> None:
        self._root = root

    def joinpath(self, *parts: str) -> _NoStatResource:
        return _NoStatResource(self._root.joinpath(*parts))

    def read_text(self, encoding: str = "utf-8") -> str:
        return self._root.read_text(encoding=encoding)


def test_template_reads_follow_a_file_change(monkeypatch, tmp_path):
    """The cache key is the file signature, not just the template name."""
    template_dir = tmp_path / "template"
    template_dir.mkdir()
    template = template_dir / "bootstrap.js"
    template.write_text("one", encoding="utf-8")
    monkeypatch.setattr(AssetsModule, "files", lambda package: tmp_path)
    AssetsModule._template_text_cached.cache_clear()
    assert AssetsModule._template_text("bootstrap.js") == "one"

    template.write_text("two!", encoding="utf-8")
    stat = template.stat()
    os.utime(template, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000))
    assert AssetsModule._template_text("bootstrap.js") == "two!"


def test_template_reads_are_fresh_without_stat(monkeypatch, tmp_path):
    """A resource with no stat is read fresh instead of cached blind."""
    template_dir = tmp_path / "template"
    template_dir.mkdir()
    template = template_dir / "bootstrap.js"
    template.write_text("one", encoding="utf-8")
    monkeypatch.setattr(
        AssetsModule, "files", lambda package: _NoStatResource(tmp_path)
    )
    assert AssetsModule._template_text("bootstrap.js") == "one"
    template.write_text("two", encoding="utf-8")
    assert AssetsModule._template_text("bootstrap.js") == "two"


def test_component_cache_follows_a_template_change(monkeypatch, tmp_path):
    """The production entry must not serve a Template compiled from old text."""
    template_dir = tmp_path / "template"
    template_dir.mkdir()
    source = AssetsModule._template_text("component.js.j2")
    template = template_dir / "component.js.j2"
    template.write_text(source, encoding="utf-8")
    monkeypatch.setattr(AssetsModule, "files", lambda package: tmp_path)
    AssetsModule._template_text_cached.cache_clear()
    AssetsModule._build_component_template_cached.cache_clear()
    try:
        before = AssetsModule._build_component_template("SearchControl")
        assert "/*cache-probe*/" not in before.module.script(_RenderThis(), {})

        template.write_text(
            source.replace("})();", "/*cache-probe*/\n})();"), encoding="utf-8"
        )
        after = AssetsModule._build_component_template("SearchControl")
        assert "/*cache-probe*/" in after.module.script(_RenderThis(), {})
    finally:
        template.write_text(source, encoding="utf-8")
        AssetsModule._template_text_cached.cache_clear()
        AssetsModule._build_component_template_cached.cache_clear()
    assert template.read_text(encoding="utf-8") == source


def test_shared_header_cache_follows_a_template_change(monkeypatch, tmp_path):
    """The shared-header entry is keyed by the bootstrap template too."""
    template_dir = tmp_path / "template"
    template_dir.mkdir()
    source = AssetsModule._template_text("bootstrap.js")
    template = template_dir / "bootstrap.js"
    template.write_text(source, encoding="utf-8")
    monkeypatch.setattr(AssetsModule, "files", lambda package: tmp_path)
    AssetsModule._template_text_cached.cache_clear()
    AssetsModule._build_shared_header_cached.cache_clear()
    try:
        before = AssetsModule._build_shared_header(["SearchControl"])
        assert "// cache-probe" not in before

        template.write_text(source + "// cache-probe\n", encoding="utf-8")
        after = AssetsModule._build_shared_header(["SearchControl"])
        assert "// cache-probe" in after
    finally:
        template.write_text(source, encoding="utf-8")
        AssetsModule._template_text_cached.cache_clear()
        AssetsModule._build_shared_header_cached.cache_clear()
    assert template.read_text(encoding="utf-8") == source


def test_dist_directory_is_complete():
    """The source tree holds every artifact the build recorded emitting."""
    missing = [n for n in EXPECTED if not (dist_dir / n).is_file()]
    assert not missing, f"dist/ is incomplete: {missing}"


def test_manifest_has_both_halves():
    """Every component name yields a JS and a CSS artifact, including common."""
    assert len(EXPECTED) == 2 * len(set(n.rsplit(".min.", 1)[0] for n in EXPECTED))
    assert any(n.startswith("foliplus-common.min.") for n in EXPECTED)


def test_smoke_script_shares_the_naming_scheme():
    """The release CI verifier must name files the way `BaseControl` does.

    It re-implements the scheme, because it cannot import the package it is
    verifying. If it drifted, the gate would check filenames the render never
    opens — a manifest that passes while the bundles stay empty.
    """
    smoke = _smoke_module()
    for name in set(
        n.rsplit(".min.", 1)[0].removeprefix("foliplus-") for n in EXPECTED
    ):
        js, css = control_assets(name)
        assert js.name == smoke.artifact_name(name, "js")
        assert css.name == smoke.artifact_name(name, "css")


def test_wheel_contains_all_artifacts():
    """A wheel without the bundles installs fine but renders no controls."""
    wheels = glob.glob(str(Path.cwd() / "dist" / "*.whl"))
    if not wheels:
        pytest.skip("no wheel built — run `make build-python` first")
    have = _dist_artifacts(wheels[0])
    missing = sorted(set(EXPECTED) - have)
    assert not missing, f"{wheels[0]} is missing: {missing}"


def test_sdist_contains_all_artifacts():
    """Same contract for the sdist — installing from source must not regress."""
    sdists = glob.glob(str(Path.cwd() / "dist" / "*.tar.gz"))
    if not sdists:
        pytest.skip("no sdist built — run `make build-python` first")
    have = _dist_artifacts(sdists[0])
    missing = sorted(set(EXPECTED) - have)
    assert not missing, f"{sdists[0]} is missing: {missing}"


# ── Split stylesheet structure ──────────────────────────────────────
# LayerControl.css is split into css/LayerControl/{index,focus,rows,menu,
# attrs,controls,map-state,rename,style}.css by responsibility.
# These tests guard the split: modules exist, the entry imports them in
# order, and each module owns the rules its name claims — a token moving to
# the wrong module now fails precisely instead of silently surviving the
# merged entry. Annotation labels have no module: they are drawn on a canvas,
# not styled by CSS.

LAYER_CSS_DIR = REPO_ROOT / "foliplus" / "css" / "control" / "LayerControl"

# Module name → a token only it owns (proves both existence and ownership).
# Tokens are chosen to appear in exactly one module across the whole split.
LAYER_MODULE_TOKENS = {
    "focus.css": ".foliplus-focus-rect",
    "row.css": '&[data-foliplus-drop="source"]',
    "menu.css": ".foliplus-layer-more-menu button",
    "attr.css": ".foliplus-layer-attrs-panel",
    "control.css": 'input[type="checkbox"]',
    "map-state.css": "@keyframes foliplus-drag-pulse",
    "rename.css": ".foliplus-layer-rename-input",
    "style.css": ".foliplus-layer-style-panel",
}

# Exact import order expected in index.css — mirrors the single-file cascade
# order (a flattened rule sequence that must not be reordered).
LAYER_IMPORT_ORDER = [
    "focus.css",
    "row.css",
    "menu.css",
    "attr.css",
    "filter.css",
    "control.css",
    "map-state.css",
    "rename.css",
    "style.css",
]


class TestLayerControlCssSplit:
    """The split stylesheet: modules exist, are imported in order, and own
    their claimed rules."""

    def test_index_imports_all_modules_in_order(self):
        # Read the entry verbatim (read_css would expand the imports away).
        index = (LAYER_CSS_DIR / "index.css").read_text(encoding="utf-8")
        imports = re.findall(r'@import\s+"\./([^"]+\.css)";', index)
        assert imports == LAYER_IMPORT_ORDER

    def test_every_module_exists_and_is_nonempty(self):
        for name in LAYER_IMPORT_ORDER:
            path = LAYER_CSS_DIR / name
            assert path.is_file(), f"split module missing: {name}"
            content = path.read_text(encoding="utf-8")
            assert content.strip(), f"split module is empty: {name}"

    def test_each_module_owns_its_token(self):
        for name, token in LAYER_MODULE_TOKENS.items():
            content = read_css(str(LAYER_CSS_DIR / name))
            assert token in content, f"{name} should own {token!r}"

    def test_merged_entry_exposes_every_module_token(self):
        # Python bridge tests read the entry via read_css() and assert design
        # tokens against the *merged* stylesheet (mirroring the bundle).
        # Verify the @import expansion surfaces every module's rules.
        merged = read_css(str(LAYER_CSS_DIR / "index.css"))
        for token in LAYER_MODULE_TOKENS.values():
            assert token in merged, f"merged entry lost module token {token!r}"

    def test_merged_entry_has_no_duplicate_module_tokens(self):
        # A token must live in exactly one module: the module that owns it.
        # If it shows up elsewhere too, the rule was mis-split rather than
        # shared — a duplicate means the two modules fight over the rule.
        for owner, token in LAYER_MODULE_TOKENS.items():
            for other in LAYER_IMPORT_ORDER:
                if other == owner:
                    continue
                other_css = read_css(str(LAYER_CSS_DIR / other))
                assert token not in other_css, (
                    f"{token!r} owned by {owner} also appears in {other}"
                )

    def test_only_the_entry_imports(self):
        # Component modules are leaves: only index.css may carry @import.
        # This keeps read_css (which resolves an import chain) and the build's
        # expandEntry (which strips a module's own imports) in agreement — if a
        # module ever imports another, the two would disagree on the bundle.
        for name in LAYER_IMPORT_ORDER:
            content = (LAYER_CSS_DIR / name).read_text(encoding="utf-8")
            imports = [
                line
                for line in content.splitlines()
                if line.strip().startswith("@import")
            ]
            assert not imports, f"{name} must be a leaf, but imports: {imports}"

    def test_read_css_expands_imports_recursively(self):
        # read_css() must behave like the esbuild bundle: an import statement
        # is replaced by the imported module's content, so the merged entry
        # carries every module's rules inline, in import order.
        merged = read_css(str(LAYER_CSS_DIR / "index.css"))
        # No `@import` *statement* may survive the expansion (the entry's own
        # banner comment may still mention the word).
        import_statements = [
            line for line in merged.splitlines() if line.strip().startswith("@import")
        ]
        assert not import_statements, (
            "read_css left @import statements unexpanded: "
            + "; ".join(import_statements)
        )
        # Expectation: entry lines with imports replaced by the module lines
        # (read_css normalizes every file to its splitlines(), so the tail
        # newline of each module file is consumed too).
        entry = (LAYER_CSS_DIR / "index.css").read_text(encoding="utf-8").splitlines()
        expected_parts = []
        for line in entry:
            m = re.match(r'^\s*@import\s+"\./([^"]+\.css)";', line)
            if m:
                expected_parts += (
                    (LAYER_CSS_DIR / m.group(1))
                    .read_text(encoding="utf-8")
                    .splitlines()
                )
            else:
                expected_parts.append(line)
        assert merged == "\n".join(expected_parts), (
            "read_css expansion != entry with imports inlined in order"
        )
        # A module's own @import (common css style) is also expanded.
        common_input = str(REPO_ROOT / "foliplus" / "css" / "common" / "input.css")
        if Path(common_input).is_file():
            expanded = read_css(common_input)
            assert "@import" not in expanded


# ── Cache freshness — builders follow rebuilt artifacts ─────────────────────
class TestAssetCacheFreshness:
    """Process-wide caches are keyed by artifact/locale bytes, not names alone."""

    @staticmethod
    def _write(path: Path, text: str) -> None:
        path.write_text(text, encoding="utf-8")

    @staticmethod
    def _render_script(template) -> str:
        """Render the component IIFE macro without a folium map."""

        class Parent:
            def get_name(self) -> str:
                return "map"

        class This:
            _parent = Parent()
            _config_block = "{}"

        return template.module.script(This(), {})

    def test_shared_header_follows_rebuilt_artifact_bytes(self, dist_copy):
        js = dist_copy / "foliplus-common.min.js"
        self._write(js, "// CACHE-PROBE-V1\n")
        first = _build_shared_header()
        assert "CACHE-PROBE-V1" in first
        self._write(js, "// CACHE-PROBE-V2\n")
        second = _build_shared_header()
        assert "CACHE-PROBE-V2" in second
        assert "CACHE-PROBE-V1" not in second

    def test_component_template_follows_rebuilt_artifact_bytes(self, dist_copy):
        js, _ = control_assets("ScaleControl")
        self._write(js, "// TEMPLATE-PROBE-V1\n")
        first = self._render_script(_build_component_template("ScaleControl"))
        assert "TEMPLATE-PROBE-V1" in first
        self._write(js, "// TEMPLATE-PROBE-V2\n")
        second = self._render_script(_build_component_template("ScaleControl"))
        assert "TEMPLATE-PROBE-V2" in second
        assert "TEMPLATE-PROBE-V1" not in second

    def test_dist_paths_do_not_share_cache(self, dist_copy, tmp_path, monkeypatch):
        other = tmp_path / "other-dist"
        shutil.copytree(dist_copy, other)
        self._write(dist_copy / "foliplus-common.min.js", "// PATH-PROBE-A\n")
        self._write(other / "foliplus-common.min.js", "// PATH-PROBE-B\n")
        header_a = _build_shared_header()
        monkeypatch.setattr(AssetsModule, "dist_dir", other)
        header_b = _build_shared_header()
        assert "PATH-PROBE-A" in header_a and "PATH-PROBE-B" not in header_a
        assert "PATH-PROBE-B" in header_b and "PATH-PROBE-A" not in header_b

    def test_cache_hit_still_returns_same_objects(self, dist_copy):
        assert _build_component_template("ScaleControl") is _build_component_template(
            "ScaleControl"
        )
        assert _build_shared_header() is _build_shared_header()

    def test_locale_table_change_reaches_header(self, monkeypatch, tmp_path, dist_copy):
        locale_module = importlib.import_module("foliplus.locale")
        staged = tmp_path / "locale"
        staged.mkdir()
        for source in locale_module._LOCALE_DIR.glob("*.json"):
            shutil.copy(source, staged / source.name)
        monkeypatch.setattr(locale_module, "_LOCALE_DIR", staged)
        before = _build_shared_header()
        assert "CACHE-LOCALE-V1" not in before
        (staged / "common.en.json").write_text(
            json.dumps({"locale.code": "en", "locale.name": "CACHE-LOCALE-V1"}),
            encoding="utf-8",
        )
        after = _build_shared_header()
        assert "CACHE-LOCALE-V1" in after

    def test_missing_manifest_yields_empty_hash(self, monkeypatch, tmp_path):
        """An old dist without sourceHash still gets a stable cache key."""
        monkeypatch.setattr(AssetsModule, "dist_dir", tmp_path)
        assert AssetsModule._manifest_hash() == ""

    def test_locale_signature_skips_vanished_file(self, monkeypatch, tmp_path):
        """A file removed between glob and stat must not break the key."""
        locale_module = importlib.import_module("foliplus.locale")
        staged = tmp_path / "locale"
        staged.mkdir()
        (staged / "common.en.json").write_text("{}", encoding="utf-8")
        vanished = staged / "vanished.zh.json"
        vanished.write_text("{}", encoding="utf-8")
        real_stat = Path.stat

        def flaky_stat(path: Path):
            if path == vanished:
                raise OSError("vanished between glob and stat")
            return real_stat(path)

        monkeypatch.setattr(Path, "stat", flaky_stat)
        monkeypatch.setattr(locale_module, "_LOCALE_DIR", staged)
        signature = locale_module._locale_signature()
        names = [name for name, _, _ in signature[1]]
        assert "common.en.json" in names
        assert "vanished.zh.json" not in names

    def test_freshness_caches_are_bounded_after_many_rebuilds(
        self, monkeypatch, tmp_path
    ):
        """A long-lived process must not keep one template per rebuild."""
        locale_module = importlib.import_module("foliplus.locale")
        for index in range(12):
            dist = tmp_path / f"dist-{index}"
            dist.mkdir()
            (dist / "manifest.json").write_text(
                json.dumps({"sourceHash": f"h{index}"}), encoding="utf-8"
            )
            (dist / "foliplus-ScaleControl.min.js").write_text(
                f"// v{index}", encoding="utf-8"
            )
            (dist / "foliplus-ScaleControl.min.css").write_text("", encoding="utf-8")
            monkeypatch.setattr(AssetsModule, "dist_dir", dist)
            _build_component_template("ScaleControl")

        info = AssetsModule._build_component_template_cached.cache_info()
        assert info.maxsize == 8
        assert info.currsize <= 8
        for cached in (
            AssetsModule._build_shared_header_cached,
            locale_module._load_tables_cached,
            locale_module._load_component_tables_cached,
        ):
            assert cached.cache_info().maxsize == 8
