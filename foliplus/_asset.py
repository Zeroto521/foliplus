"""The dist/ artifact pipeline every control renders through.

Owns the one place that maps a component name to its bundled artifacts: the
manifest the JS build writes, the shared `<style>`/`<script>` header injected
once per map, and the cached Jinja template per component. Split out of
`BaseControl.py` so the base class stays a class (the render contract) while the
build-artifact knowledge lives next to it as `_asset`.
"""

from __future__ import annotations

import json
from collections.abc import Iterable
from functools import lru_cache
from importlib.resources import files
from pathlib import Path

from jinja2 import Environment, Template
from jinja2.utils import htmlsafe_json_dumps

from ._config_schema import schema_fingerprint
from .locale import _load_component_tables, _load_tables, _locale_signature

src_dir = Path(__file__).parent
dist_dir = src_dir / "dist"

# `script/build/build.mjs` writes this on every real build, listing what actually
# landed in `dist/`. Both test suites read it instead of re-deriving the
# artifact names from prose, so a new component can't be forgotten on one
# side and pass on the other.
MANIFEST = dist_dir / "manifest.json"

# JS line terminators. Legal JSON, but emitted literally they would end the
# containing ``<script>`` statement early — folium's ``|tojson`` drops them,
# so this pass matches what folium already guarantees for the same payload.
_LINE_TERMINATORS = {chr(0x2028): "\\u2028", chr(0x2029): "\\u2029"}


def _safe_json(value: object) -> str:
    """Serialize ``value`` for injection into a classic ``<script>`` tag.

    Wraps Jinja's :func:`htmlsafe_json_dumps` — the same routine behind
    folium's own ``|tojson`` filter — so a ``<``, ``>``, ``&``, or ``'`` in a
    model-supplied string can never close the script tag.

    Adds one thing folium does not: U+2028/U+2029 are emitted as ``\\u2028``
    escapes instead of literal characters.

    ``ensure_ascii=False`` is deliberate — layer names are usually CJK, and
    ``\\uXXXX`` escapes would roughly double the size of the shared locale
    tables injected once per map.
    """
    text = str(htmlsafe_json_dumps(value, ensure_ascii=False))
    for raw, escape in _LINE_TERMINATORS.items():
        text = text.replace(raw, escape)
    return text


_TEMPLATE_DIR = "template"

# The JS code shape lives in packaged template assets, not in Python string
# literals: JS is edited as JS, and the inline-JS guard has nothing to scan here.
# Python owns the data (JSON, already escaped by `_safe_json`) and the slot
# substitution; the templates own the skeleton.
_LOCALE_TABLES_SLOT = "@@FOLIPLUS_LOCALE_TABLES@@"
_COMPONENT_TABLES_SLOT = "@@FOLIPLUS_COMPONENT_TABLES@@"
_SCHEMA_SLOT = "@@FOLIPLUS_SCHEMA_FINGERPRINT@@"


# The component template reads the bundles as Jinja variables, so bundle text
# is a render-time value and never part of the source Jinja parses: a `{{` or
# `{%` inside a minified bundle stays opaque data.
_TEMPLATE_ENV = Environment()
_CSS_VAR = "foliplus_css"
_JS_VAR = "foliplus_js"


def _template_signature(name: str) -> tuple[int, int] | None:
    """Size + mtime of one template asset, or None when the resource has no stat.

    A zip-backed resource exposes no stat; the caller then reads fresh instead
    of caching blind.
    """
    resource = files("foliplus").joinpath(_TEMPLATE_DIR, name)
    stat = getattr(resource, "stat", None)
    if stat is None:
        return None
    try:
        info = stat()
    except OSError:
        return None
    return (info.st_size, info.st_mtime_ns)


def _read_template(name: str) -> str:
    """Read one packaged template asset, normalized to LF."""
    text = files("foliplus").joinpath(_TEMPLATE_DIR, name).read_text(encoding="utf-8")
    # Templates are authored with LF: a CRLF checkout must not change the
    # rendered bytes the marker/order pins compare.
    return text.replace("\r\n", "\n")


@lru_cache(maxsize=8)
def _template_text_cached(name: str, signature: tuple[int, int]) -> str:
    """Read one template asset for a file signature (cache implementation)."""
    return _read_template(name)


def _template_text(name: str) -> str:
    """Read one packaged template asset, cached by name *and* file signature.

    The signature is part of the key, so editing a template file in a long-lived
    process is visible on the next call instead of serving stale text; a
    resource without stat never caches.

    A missing asset is a broken installation (``package-data`` did not ship
    it), so the read fails loudly at the first render instead of emitting an
    empty ``<script>`` tag that dies with no clue in the browser console.
    """
    signature = _template_signature(name)
    if signature is None:
        return _read_template(name)
    return _template_text_cached(name, signature)


def _normalize_bundle(text: str) -> str:
    """Drop whitespace-only lines, matching the old post-injection ``dedent``.

    ``textwrap.dedent`` normalizes lines made only of spaces/tabs even when it
    strips no margin. Bundles now enter at render time, after the template is
    compiled, so that normalization is applied to the value explicitly - the
    rendered bytes must stay identical.
    """
    return "\n".join(line if line.strip(" \t") else "" for line in text.split("\n"))


def _fill_template(name: str, slots: dict[str, str]) -> str:
    """Substitute every slot exactly once.

    The assertions keep a marker from silently replacing content it happens to
    appear in (a bundle or a locale string containing the marker text), and keep
    a template edit from dropping a slot unnoticed.
    """
    text = _template_text(name)
    for slot, value in slots.items():
        if text.count(slot) != 1:
            raise RuntimeError(f"template {name} must contain {slot} exactly once")
        if slot in value:
            raise RuntimeError(f"template slot {slot} collides with its value")
        text = text.replace(slot, value)
    return text


# Stable child name used to deduplicate the shared asset bundle in a figure's
# header, so runtime.js / the merged shared stylesheet / locale tables are
# emitted only once per map.
_SHARED_ASSETS_NAME = "foliplus_shared"


_FileStamp = tuple[int, int] | None
_DistSignature = tuple[str, str, tuple[tuple[str, _FileStamp], ...]]


def _file_stamp(path: Path) -> _FileStamp:
    """Size + mtime of one artifact, or None when it does not exist."""
    try:
        stat = path.stat()
    except OSError:
        return None
    return (stat.st_size, stat.st_mtime_ns)


def _manifest_hash() -> str:
    """The sourceHash written by the JS build, or "" for an old/absent manifest."""
    try:
        return str(
            json.loads((dist_dir / "manifest.json").read_text(encoding="utf-8")).get(
                "sourceHash", ""
            )
        )
    except (OSError, ValueError, TypeError):
        return ""


def _dist_signature(name: str | None = None) -> _DistSignature:
    """Cheap freshness key for the dist files a cached builder embeds.

    The path keeps two staged/ installed copies from sharing a cache entry;
    sourceHash detects a normal rebuild, and the file stamps also catch an
    in-place artifact rewrite that did not refresh the manifest.
    """
    files = [
        dist_dir / "manifest.json",
        dist_dir / "foliplus-common.min.css",
        dist_dir / "foliplus-common.min.js",
    ]
    if name is not None:
        files.extend(control_assets(name))
    return (
        str(dist_dir.resolve()),
        _manifest_hash(),
        tuple((str(path), _file_stamp(path)) for path in files),
    )


# Keyed by (dist signature, locale signature, component set). maxsize=8 bounds
# the retained bundles: more than 8 distinct control sets in one process can
# evict an entry and rebuild it, which costs time only - the key is complete,
# so a rebuilt entry is never stale. The component set stays in the key so a
# one-control page and a full page never share locale tables.
# maxsize=8 is a memory bound, not a correctness bound: an evicted entry is
# rebuilt from the same signature. The shared header has one entry per
# dist/locale signature, so a normal page fits; raise it only with a measured
# miss rate.
@lru_cache(maxsize=8)
def _build_shared_header_cached(
    dist_signature: _DistSignature,
    locale_signature: object,
    components: tuple[str, ...] | None,
    locale_code: str | None,
) -> str:
    """Build the shared asset bundle (cache implementation).

    Contains the merged shared stylesheet (all of css/common/), runtime.js
    (with runtime/*.js bundled in), the common locale tables (shared by
    all components), and the per-component locale tables for the controls
    actually present on the figure (the components tuple; None keeps every
    component for direct callers). Every language of an included component is
    kept: the browser auto-detects the language at runtime, so the control
    set is the only part that may be trimmed. The caller passes the current
    dist/locale fingerprints and the component set as cache keys, so a rebuild
    or a page with a different control set is visible without clearing the
    cache by hand.
    """
    missing = [
        a
        for a in (
            dist_dir / "foliplus-common.min.css",
            dist_dir / "foliplus-common.min.js",
        )
        if not a.is_file()
    ]
    if missing:
        raise MissingAssetsError(missing)
    css = (dist_dir / "foliplus-common.min.css").read_text(encoding="utf-8")
    js = (dist_dir / "foliplus-common.min.js").read_text(encoding="utf-8")

    # Page data must be in place BEFORE the bundle IIFE runs: the shared
    # runtime reads window.foliplus.schema_fingerprint synchronously during
    # initialization, so a stamp written after {js} is invisible to the guard.
    # Keep both tables in the same pre-bundle script — they are page data too,
    # and a future consumer must not have to guess which stamps come first.
    # test/python/script/build/test_asset.py pins this order for every marker.
    bootstrap = _fill_template(
        "bootstrap.js",
        {
            _LOCALE_TABLES_SLOT: _safe_json(_load_tables("common.*.json")),
            _COMPONENT_TABLES_SLOT: _safe_json(
                _component_tables_for(components, locale_code)
            ),
            _SCHEMA_SLOT: _safe_json(schema_fingerprint()),
        },
    )
    return (
        "<style>\n"
        f"{css}\n"
        "</style>\n"
        "<script>\n"
        f"{bootstrap}"
        "</script>\n"
        "<script>\n"
        f"{js}\n"
        "</script>"
    )


def _component_tables_for(
    components: tuple[str, ...] | None,
    locale_code: str | None = None,
) -> dict[str, dict[str, dict[str, str]]]:
    """Per-component locale tables for the controls on the figure.

    None keeps every component (direct callers); a tuple keeps exactly the
    named ones. ``locale_code`` is an explicit opt-in language filter passed
    through to the locale loader: None keeps every language so runtime
    auto-detection still works. A page with one control must not ship the
    other seven.
    """
    wanted = None if components is None else set(components)
    return {
        name: langs
        for name, langs in _load_component_tables(locale_code).items()
        if wanted is None or name in wanted
    }


def _build_shared_header(
    components: Iterable[str] | None = None,
    locale_code: str | None = None,
) -> str:
    """Build the shared header, cached by dist freshness, locale bytes, the
    figure's control set and the explicit locale code (so a one-control page,
    a full page and an explicit-language page differ).
    """
    key = None if components is None else tuple(sorted(set(components)))
    return _build_shared_header_cached(
        _dist_signature(), _locale_signature(), key, locale_code
    )


def _load_asset(artifact: Path) -> str:
    """Read one component artifact from ``dist/``.

    Raises :class:`MissingAssetsError` when the artifact is absent, so a package
    built without the JS build fails loudly instead of rendering an empty
    component.
    """

    if not artifact.is_file():
        raise MissingAssetsError([artifact])
    return artifact.read_text(encoding="utf-8")


def control_assets(name: str) -> tuple[Path, Path]:
    """Return the ``dist/`` pair for one control: ``(js, css)``.

    The single place that knows how a control name maps to artifacts, so a
    control cannot ship one half without the other.
    """

    return (
        dist_dir / f"foliplus-{name}.min.js",
        dist_dir / f"foliplus-{name}.min.css",
    )


def expected_artifacts() -> list[str]:
    """Every ``dist/`` filename a complete build emits, as bare names.

    Read from the manifest the build writes, not re-derived:
    ``test/python/script/build/test_asset.py`` asserts wheel membership against
    this list and ``build.test.ts`` asserts artifact presence, so a component
    added on one side fails both stacks.

    Filenames come through :func:`control_assets`, the one place that knows how
    a component name maps to artifacts — re-deriving them here would let a
    rename land on one side and miss the other.
    """

    names = json.loads(MANIFEST.read_text(encoding="utf-8"))["artifacts"]
    return [p.name for name in names for p in control_assets(name)]


# Same bounded memo as the shared header: eviction only recompiles the
# template, never changes its output.
@lru_cache(maxsize=8)
def _build_component_template_cached(
    name: str, dist_signature: _DistSignature
) -> Template:
    """Compile a component template (cache implementation).

    The template is identical for every instance of a component; the caller
    supplies the current dist fingerprint, so a rebuilt artifact invalidates
    the entry without any manual cache_clear().
    """
    js_artifact, css_artifact = control_assets(name)
    js = _load_asset(js_artifact)
    css = _load_asset(css_artifact)

    # Compile the static template first; the bundles enter at render time as
    # Jinja variables, so no bundle byte is ever parsed as template syntax.
    template: Template = _TEMPLATE_ENV.from_string(
        _template_text("component.js.j2"),
        globals={
            _CSS_VAR: _normalize_bundle(css),
            _JS_VAR: _normalize_bundle(js),
        },
    )
    return template


def _build_component_template(name: str) -> Template:
    """Return this component's template, cached by name and dist freshness."""
    return _build_component_template_cached(name, _dist_signature(name))


class MissingAssetsError(RuntimeError):
    """Raised when a bundled asset is absent from ``dist/``.

    A control's JS/CSS and the shared runtime bundle ship as compiled artifacts
    in ``foliplus/dist/`` (see :data:`dist_dir`), which is not under version
    control. A package without them is unusable, so rendering fails fast with
    the build step named instead of emitting an empty ``<script>`` tag that dies
    with no clue in the browser console.
    """

    def __init__(self, missing: list[Path]) -> None:
        # A missing path outside the source tree (a test pointing `dist_dir`
        # at a throwaway copy) cannot be made repo-relative; the message must
        # not itself raise, so fall back to the absolute path.
        names = ", ".join(
            str(p.relative_to(src_dir.parent))
            if p.is_relative_to(src_dir.parent)
            else str(p)
            for p in missing
        )
        super().__init__(
            f"foliplus bundled assets missing: {names}. "
            "Run `make build-js` in the source checkout, then rebuild the "
            "package with `uv build` (`make dist` does both)."
        )
