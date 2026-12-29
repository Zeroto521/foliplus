"""Shared fixtures and utilities for foliplus tests.

Guidelines
----------
* PY tests verify the **Python ↔ JS bridge** only: config serialization, locale
  injection, CDN dependencies, shared-resource deduplication, CSS class/token presence,
  and Python-side class behavior.

* Do **not** assert JS function/variable names or internal logic — those belong in
  ``test/js/`` (vitest) or ``test/python/*Browser`` (playwright).
"""

from __future__ import annotations

import copy
import json
import os
import re
import shutil
import tempfile
import time
import urllib.request
import warnings
from collections.abc import Generator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, TextIO
from urllib.parse import urlsplit

import folium
import pytest

if TYPE_CHECKING:
    from playwright.sync_api import Browser

# Optional dependencies: psutil powers the per-worker resource probe and
# Playwright is only needed by the browser matrix. Both are imported at
# module level (so no import is nested inside a function) but guarded so a
# Playwright-less / psutil-less environment still collects the full suite.
try:  # pragma: no cover - exercised only when psutil is missing
    import psutil
except ImportError:  # pragma: no cover - optional resource probe
    psutil = None  # type: ignore[assignment]

try:  # pragma: no cover - exercised only when Playwright is missing
    from playwright.sync_api import sync_playwright
except ImportError:  # pragma: no cover - Playwright-less fast matrix
    sync_playwright = None  # type: ignore[assignment]

# GeoJSON fixtures live under test/data/<scope>/geojson/<name>.geojson
# (shared ones under test/data/common/geojson/).
_GEOJSON_DATA_DIR = Path(__file__).resolve().parent.parent / "data"

# ── CDN cache (browser tests) ──
#
# Browser tests load folium's base page which references CDN scripts
# (leaflet/jquery/bootstrap/awesome-markers).  In slow or flaky networks
# these can exceed Playwright's navigation timeout and produce spurious
# `Page.goto` timeouts.  We intercept those requests and serve them from a
# local cache (downloaded once to /tmp) so tests are network-independent.
# FOLIPLUS_CDN_CACHE_DIR lets a sandboxed local run point the cache at a
# writable directory (CI keeps the /tmp default).
_CDN_CACHE_DIR = Path(
    os.environ.get("FOLIPLUS_CDN_CACHE_DIR", "/tmp/foliplus-cdn-cache")
)
# Fast single-attempt prefetch during session setup — the per-request
# handler below retains the full retry budget for flaky CI networks.
_CDN_PREFETCH_TIMEOUT = 10  # seconds
_CDN_DOWNLOAD_TIMEOUT = 30  # seconds
_CDN_DOWNLOAD_RETRIES = 3  # retry attempts
# Minimum free space on the cache volume before we let a download attempt start.
# A full disk would stall retries inside a page.route handler, which surfaces
# as a spurious `Page.goto: Timeout` in whichever browser is waiting on it.
_CDN_MIN_FREE_BYTES = 32 * 1024 * 1024  # 32 MiB

# CDN URL fragment -> (cache filename, mime type), loaded from cdn.json so
# adding a new pinned dependency is a JSON edit rather than a Python edit.
# JSON object keys preserve order, so the dict inherits the file's ordering.
_CDN_CACHE_PATH = Path(__file__).resolve().parent / "cdn.json"
_CDN_CACHE: dict[str, tuple[str, str]] = {
    url: (entry[0], entry[1])
    for url, entry in json.loads(_CDN_CACHE_PATH.read_text(encoding="utf-8")).items()
}

# Prefetch lock: one worker warms the cache, the others wait for it.
_CDN_PREFETCH_LOCK = _CDN_CACHE_DIR / ".prefetch.lock"
_CDN_PREFETCH_LOCK_WAIT_S = 120
_CDN_PREFETCH_LOCK_STALE_S = 300
_css_cache: dict[str, str] = {}


# ── Offline network policy (browser tests) ──
#
# Browser test pages are file:// documents, so their origin is "null". Every
# request that escapes to the runner's network yields a runner-state outcome
# instead of product behaviour: online, a cross-origin fetch whose response
# lacks Access-Control-Allow-Origin logs "blocked by CORS policy" as a console
# error; offline, the same fetch fails differently. Both variants have already
# reddened a browser round that looked like a product regression (the
# geocode-flake round: 17 CORS failures, one cause).
#
# So no http(s) request may leave the page. Every one is answered here,
# deterministically:
#
#   1. non-http(s) schemes (data:/file:/blob:/about:) are left alone - the
#      handler does not own them;
#   2. a known CDN asset (cdn.json) is served from the local cache;
#   3. a tile endpoint/URL is answered 404 - Leaflet tolerates a failed tile,
#      and "Failed to load resource" never enters the console-error list
#      collected by make_browser_page;
#   4. a geocode provider host is answered with a small provider-shaped
#      fixture plus Access-Control-Allow-Origin: *, because the page fetch is
#      cross-origin from a null origin. Tests that assert a concrete address
#      intercept the provider themselves (their later page.route wins:
#      Playwright matches routes in reverse registration order), so the
#      fixture only has to be stable, not realistic;
#   5. everything else is answered by resource type: images/fonts/media 404,
#      script/stylesheet 200 with an empty body (an empty body cannot fail to
#      load), fetch/xhr empty JSON 200, documents empty HTML 200, websockets
#      aborted (a websocket cannot be fulfilled).
#
# route.continue_() for an http(s) URL is exactly the bug this policy
# replaces; the guard in test/python/guard/test_offline_route.py fails if it
# comes back.
_ACAO = {"Access-Control-Allow-Origin": "*"}

#: Tile endpoints used by the bundled controls and their tests. A z/x/y path
#: also classifies as a tile, so a new tile server cannot silently fall into
#: the generic branch.
_TILE_HOSTS = (
    "tile.openstreetmap.org",
    "tiles.foliplus.test",
    "server.arcgisonline.com",
    "basemaps.cartocdn.com",
    "t0.tianditu.com",
    "webrd01.autonavi.com",
    "wprd01.amap.com",
    "p2.map.gtimg.com",
    "online1.bdimg.com",
)
_TILE_HOST_SUBSTRINGS = ("stamen-tiles-",)
_TILE_PATH_RE = re.compile(r"/\d+/\d+/\d+(?:\.[A-Za-z0-9]+)?$")

#: Stable reverse-geocode answer. It is what a test sees when it did not
#: intercept the provider itself; it must never depend on network state.
_FIXTURE_ADDRESS = "Foliplus Test Address, Test City, Test Country"


# Playwright's default navigation timeout is 30 000 ms. Under CI contention
# the browser can sit on its main thread waiting for first paint, which
# makes ``page.goto`` trip the default. 45 s is a buffer, not a mask — it
# stops legitimate slow startup from being misread as a flake. Deliberately
# set on navigation only; per-action timeouts (click / wait_for_*) stay at
# Playwright defaults so real slowness in assertions still surfaces.
_BROWSER_DEFAULT_NAV_TIMEOUT_MS = 45_000


# ── Health probe (flaky-95 investigation) ──
#
# Inert observer for browser tests under `-n 24` xdist load. Samples worker
# process + Chromium resource usage to a per-worker JSONL log in the gitignored
# scratch directory so a future 95-anomaly-round can be attributed
# (context accumulation? worker resource exhaustion? Chromium spawn burst?)
# rather than filed as an unsolved flake.
#
# Sampling cadence is deliberately low (every Nth ``new_page()``) so the
# probe itself does not distort the very behavior it is measuring.
# Threshold warnings fire once per metric per worker session — enough to
# leave a marker in the run log, quiet enough to not spam healthy rounds.
#
# Env overrides (all opt-out / opt-in; nothing in main defaults changes):
#   FOLIPLUS_HEALTH_PROBE=0       disable entirely (default on)
#   FOLIPLUS_HEALTH_SAMPLE_N=N    sample every Nth ``new_page()`` (default 8)
#   FOLIPLUS_BROWSER_MODE=shared  single session-scoped BrowserContext instead
#                                 of the baseline per-page context. Diagnostic
#                                 only — see the storage-isolation
#                                 caveat under ``file://`` origins.
#
# The log directory is gitignored; the probe leaves no tracked artifacts.
#
# Findings (2026-09-25):
#   Windows local (15 baseline rounds of -n 24):
#   - 95-class anomaly reproduced (Round 14: 116 failures / 409 s; Round 12:
#     99 failures / 321 s) with per-page context baseline.
#   - Round 14 workers at page 8 show ``contexts`` = 1-5 (vs 1-2 in clean
#     rounds) and ``chromium_procs`` = 19-31 (vs 19-29 in clean rounds).
#   - Correlation: chromium process count tracks per-worker context count
#     one-to-one — each open context is a Chromium renderer/helper.
#   - 5 rounds of -n 12 (halved workers): 0 failures, ctxMax=1 throughout.
#   - Root cause (Windows only): process pressure at -n 24 causes intermittent
#     per-worker context accumulation, which cascades into the 95-anomaly
#     (workers stuck on page.goto timeouts, unable to progress past po=8).
#
#   Linux CI (GitHub Actions, 51 failed test runs sampled):
#   - No 95-class anomaly visible. Observed failures are 2-20 test flakes
#     (normal level) or non-test failures (format / lint / esbuild).
#   - Do NOT interpret the Windows root cause as universal. A global
#     JOBS 24 → 12 change would mis-cap healthy Linux CI runners.
#
#   Disposition (per review):
#   - Keep probes + tightened thresholds (contexts>3, chromium_procs>28).
#   - Windows local workaround: run ``make test-browser JOBS=12`` on Windows
#     machines when 24-worker flake rate spikes. Do not change the Makefile
#     default (JOBS=auto) — Linux CI has not reproduced the symptom.
#   - A future platform-conditional JOBS in Makefile is only justified once
#     the same 95-anomaly class is observed on Linux CI.
#
_HEALTH_PROBE_ENABLED = os.environ.get("FOLIPLUS_HEALTH_PROBE", "1") != "0"
_HEALTH_SAMPLE_N = int(os.environ.get("FOLIPLUS_HEALTH_SAMPLE_N", "8"))
_BROWSER_MODE = os.environ.get("FOLIPLUS_BROWSER_MODE", "per_page")
_HEALTH_DIR = Path(".foliplus") / "flaky95"
# Permissive thresholds — outliers only, not normal variance. Adjust after
# collecting a baseline distribution from the first round of clean runs.
_HEALTH_THRESHOLDS = {
    "rss_mb": 512,
    "contexts": 3,
    "chromium_procs": 28,
    "handles": 2000,
}


# Chromium reports as different binary names per platform and Playwright
# build: ``chrome.exe`` on Windows, ``chrome`` on older Linux headless,
# ``headless_shell`` on newer ones. Exact matching would read a constant
# zero on Linux, so the family is matched by prefix.
_CHROMIUM_NAME_PREFIXES = ("chrome", "headless_shell", "chromium")


# ── JS snippet reader (browser tests) ──
# Reads test/js/browser/<Component>/<name>.js for page.evaluate().
def _js(path: str) -> str:
    """Read a browser-test JS snippet, e.g. ``_js("LayerControl/read_layer_items")``."""
    return (Path(__file__).resolve().parent.parent / f"js/browser/{path}.js").read_text(
        encoding="utf-8"
    )


# Browser storage seeds must write the current layer_doc record shape
# (`{version: 2, order?, intent?, ui?}`): the reader gates on the record version
# and drops any other shape whole, with no migration or dual read.
LAYER_DOC_RECORD_VERSION = 2


def seed_layer_doc(seed: dict, map_var: str) -> str:
    """Build the init script that seeds the current layer_doc record.

    `map_var` is the rendered map variable (the storage key suffix); `seed` is
    the record payload (its domain slots), stamped with the record version here.
    """
    record = {"version": LAYER_DOC_RECORD_VERSION, **seed}
    return (
        _js("LayerControl/seed_layer_doc")
        .replace("__KEY__", map_var)
        .replace("__SEED__", json.dumps(json.dumps(record)))
    )


def snippet(path: str) -> str:
    """Read an extracted JS snippet, e.g. ``snippet("HeatmapControl/dropdown_open")``.

    An extracted snippet lives in ``test/js/snippet/<Component>/<name>.js``
    (shared helpers under ``common/``) and is read by the Python side so inline
    JS strings in browser tests are not duplicated across files. The snippet is
    returned verbatim (its own line endings).
    """
    return (Path(__file__).resolve().parent.parent / f"js/snippet/{path}.js").read_text(
        encoding="utf-8"
    )


def inject_fullscreen_stub(html: str) -> str:
    """Insert the fullscreen-API stub right after the real ``<body>`` open tag.

    The body tag is anchored to the document structure, not to the first
    ``<body`` literal anywhere in the HTML: a component bundle can be inlined
    in ``<head>`` with a ``<body>`` literal inside a JS comment or string
    (both earlier and later than the real tag), so "find the first ``<body``"
    can hit the comment and inject a nested ``<script>`` into the bundle.
    The stub goes after the first ``<body>`` that follows the last ``</head>``
    — the real document body. Raises when either anchor is missing.
    """
    head_close = html.rfind("</head>")
    if head_close < 0:
        raise ValueError("no </head> tag found to anchor the fullscreen stub")
    match = re.search(r"<body\b[^>]*>", html[head_close:])
    if match is None:
        raise ValueError("no <body> tag found to inject the fullscreen stub")
    stub = snippet("common/fullscreen_stub").strip()
    insert_at = head_close + match.end()
    return (
        html[:insert_at]
        + f"\n        <script>\n          {stub}\n        </script>"
        + html[insert_at:]
    )


# ── GeoJSON fixture reader (test/data) ──


def geojson_path(scope: str, name: str) -> Path:
    """Path to a GeoJSON fixture, e.g. ``geojson_path("common", "point_1193_2608")``."""
    return _GEOJSON_DATA_DIR / scope / "geojson" / f"{name}.geojson"


def load_geojson(scope: str, name: str) -> Any:
    """Load a GeoJSON fixture as a Python object."""
    return json.loads(geojson_path(scope, name).read_text(encoding="utf-8"))


def geojson_text(scope: str, name: str) -> str:
    """Read a GeoJSON fixture as raw text."""
    return geojson_path(scope, name).read_text(encoding="utf-8")


def leaflet_points(scope: str, name: str) -> list[list[float]]:
    """Every Point feature's ``[lat, lng]`` for Leaflet layer constructors."""
    return [
        [feat["geometry"]["coordinates"][1], feat["geometry"]["coordinates"][0]]
        for feat in load_geojson(scope, name)["features"]
    ]


def leaflet_path(scope: str, name: str, feature: int = 0) -> list[list[float]]:
    """First ring/line's ``[lat, lng]`` pairs for a Leaflet path constructor."""
    geom = load_geojson(scope, name)["features"][feature]["geometry"]
    coords = geom["coordinates"]
    if geom["type"] == "MultiPolygon":
        ring = coords[0][0]
    elif geom["type"] == "Polygon":
        ring = coords[0]
    else:
        ring = coords
    return [[lat, lng] for lng, lat in ring]


def feature_collection(*features: Any) -> dict[str, Any]:
    """Wrap features in a FeatureCollection."""
    return {"type": "FeatureCollection", "features": list(features)}


def point_feature(
    lng: float, lat: float, properties: dict[str, Any] | None = None
) -> dict[str, Any]:
    """Build a Point Feature from the common template."""
    feat = copy.deepcopy(load_geojson("common", "point_feature"))
    feat["properties"] = properties or {}
    feat["geometry"]["coordinates"] = [lng, lat]
    return feat


def _has_disk_space(path: Path, min_bytes: int) -> bool:
    """True if the filesystem holding *path* has at least *min_bytes* free.

    A full disk blocks ``urlopen`` retries inside the offline route handler and
    surfaces as a ``Page.goto: Timeout`` in whatever browser is waiting on
    that route.  Failing closed to 404 keeps tests offline-immune in that
    case; better than timing out.
    """
    try:
        usage = shutil.disk_usage(str(path))
    except OSError:
        # Unknown (e.g. network filesystem quirk) — don't block on this.
        return True
    return usage.free >= min_bytes


def _cdn_cached(
    url: str, retries: int | None = None, timeout: float | None = None
) -> tuple[bytes | None, str | None]:
    """Return (bytes, mime) served from a local cache for a CDN url.

    Downloads once into ``_CDN_CACHE_DIR`` on first use, with a bounded
    timeout, retry attempts for flaky CI networks, and atomic write.
    ``retries``/``timeout`` override the defaults (used by prefetch for a
    single fast attempt).  Returns ``(None, None)`` for URLs outside the
    cache map so the request can be forwarded to the network as-is.
    """
    for fragment, (fname, mime) in _CDN_CACHE.items():
        if fragment not in url:
            continue

        _CDN_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        cache_path = _CDN_CACHE_DIR / fname
        if cache_path.exists():
            try:
                return cache_path.read_bytes(), mime
            except OSError:
                return None, None

        # Refuse to attempt the download if the cache volume is nearly full:
        # a retry loop would stall the whole page.route handler, which shows
        # up as a spurious ``Page.goto: Timeout`` in whichever browser is
        # waiting on that request.
        if not _has_disk_space(_CDN_CACHE_DIR, _CDN_MIN_FREE_BYTES):
            return None, None

        # Atomic download with retries for flaky CI networks.
        # Write to a temp file, fsync, then rename. Guards against concurrent
        # xdist workers reading a half-written file, and against a crash
        # between rename and disk commit leaving an empty "cache" file.
        attempt_count = retries if retries is not None else _CDN_DOWNLOAD_RETRIES
        per_attempt_timeout = timeout if timeout is not None else _CDN_DOWNLOAD_TIMEOUT
        for attempt in range(1, attempt_count + 1):
            fd, tmp_path = tempfile.mkstemp(dir=_CDN_CACHE_DIR, suffix=".part")
            try:
                with (
                    urllib.request.urlopen(url, timeout=per_attempt_timeout) as resp,
                    os.fdopen(fd, "wb") as out,
                ):
                    out.write(resp.read())
                    out.flush()
                    os.fsync(out.fileno())
                os.replace(tmp_path, cache_path)
                break
            except Exception:
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass
                if attempt == attempt_count:
                    return None, None
        try:
            return cache_path.read_bytes(), mime
        except OSError:
            return None, None
    return None, None


def _is_cdn_url(url: str) -> bool:
    """True if *url* matches a known CDN asset (fragment substring match)."""
    return any(fragment in url for fragment in _CDN_CACHE)


def _acquire_prefetch_lock() -> int | None:
    """Serialize the cache warm-up across xdist workers.

    Every worker calls :func:`_prefetch_cdn_cache` at session start; without
    a lock they race the same downloads, and a page request can 404 while
    another worker is still writing the file. Returns an open fd, or None
    when another worker holds the lock past the wait budget (the per-request
    handler still downloads on demand, so setup must not stall).
    """
    deadline = time.monotonic() + _CDN_PREFETCH_LOCK_WAIT_S
    while True:
        try:
            return os.open(_CDN_PREFETCH_LOCK, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            try:
                age = time.time() - _CDN_PREFETCH_LOCK.stat().st_mtime
            except OSError:
                age = 0.0
            if age > _CDN_PREFETCH_LOCK_STALE_S:
                try:
                    _CDN_PREFETCH_LOCK.unlink()
                except OSError:
                    pass
                continue
            if time.monotonic() >= deadline:
                return None
            time.sleep(0.2)
        except OSError:
            # Cache dir not writable (e.g. a sandboxed local run): skip the
            # warm-up; the per-request handler still answers from cache or 404.
            return None


def _prefetch_cdn_cache() -> None:
    """Pre-download every CDN asset into the local cache.

    Called once at browser-session setup so that the first test does not
    pay the download cost inside a ``page.goto``.  Uses a single fast
    attempt (``_CDN_PREFETCH_TIMEOUT``); failures are ignored — the
    per-request handler retries with the full retry budget, so this only
    warms the cache for healthy networks instead of stalling setup.

    The warm-up is serialized across xdist workers by a lock file: the
    first worker downloads, the rest wait and then find the cache warm.
    """
    try:
        _CDN_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    except OSError:
        return
    lock_fd = _acquire_prefetch_lock()
    if lock_fd is None:
        return
    try:
        for fragment, (fname, _mime) in _CDN_CACHE.items():
            cache_path = _CDN_CACHE_DIR / fname
            if cache_path.exists():
                continue
            try:
                # Single fast attempt; the per-request handler retries if needed.
                _cdn_cached(
                    "https://" + fragment, retries=1, timeout=_CDN_PREFETCH_TIMEOUT
                )
            except Exception:
                continue
    finally:
        os.close(lock_fd)
        try:
            _CDN_PREFETCH_LOCK.unlink()
        except OSError:
            pass


def read_css(path: str) -> str:
    """Read a CSS file, caching the result in memory.

    Tests read component stylesheets and the shared css/common/ modules
    for design-token assertions.  The cache avoids repeated disk I/O.

    A component entry may be an ``index.css`` that @imports its split
    modules; those statements are expanded inline the same way esbuild
    does at bundle time, so token assertions see the merged stylesheet.
    Relative imports (bare name or ``./`` prefix) resolve against the
    importing file's directory.
    """
    if path not in _css_cache:
        text = Path(path).read_text(encoding="utf-8")
        parts = []
        for line in text.splitlines():
            m = re.match(r'^\s*@import\s+["\']([^"\']+)["\']\s*;', line)
            if m:
                parts.append(read_css(str(Path(path).parent / m.group(1))))
            else:
                parts.append(line)
        _css_cache[path] = "\n".join(parts)
    return _css_cache[path]


def read_css_dir(path: str, name: str) -> str:
    """Read one module of a shared stylesheet folder, with caching.

    ``path`` is the folder (``foliplus/css/common``) and ``name`` the
    module inside it (``token.css``).  Assertions name the module that
    owns the rule they check, so a token moving between modules shows up
    as a precise test failure instead of a vague whole-file miss.

    Unlike :func:`read_css`, this deliberately reads the module file
    verbatim: a component entry's ``@import`` chain is expanded (matching
    the bundle), but a shared module's own ``@import`` dependencies are
    NOT pulled in — the caller asserts on the module that owns the rule.
    """
    key = f"{path}/{name}"
    if key not in _css_cache:
        _css_cache[key] = Path(key).read_text(encoding="utf-8")
    return _css_cache[key]


@dataclass(frozen=True)
class _OfflineReply:
    """Deterministic response for one intercepted browser request.

    ``kind`` is a diagnostics tag (cdn / tile / geocode / asset / abort) used
    by the guard test and the optional FOLIPLUS_ROUTE_LOG trace; it never
    reaches the browser.
    """

    status: int
    body: bytes
    content_type: str
    kind: str


def _host_of(url: str) -> str:
    """Lower-case hostname of *url* (empty string when absent)."""
    return (urlsplit(url).hostname or "").lower()


def _is_tile_url(url: str) -> bool:
    """True for a tile-server URL (known host, known family, or z/x/y path)."""
    host = _host_of(url)
    if any(host == suffix or host.endswith("." + suffix) for suffix in _TILE_HOSTS):
        return True
    if any(marker in host for marker in _TILE_HOST_SUBSTRINGS):
        return True
    return bool(_TILE_PATH_RE.search(urlsplit(url).path))


def _json_reply(payload: Any, kind: str) -> _OfflineReply:
    """JSON reply body for *payload*."""
    body = json.dumps(payload).encode("utf-8")
    return _OfflineReply(200, body, "application/json", kind)


def _nominatim_reply(path: str) -> _OfflineReply:
    """Provider-shaped Nominatim answer: object for reverse, list for search."""
    if path.rstrip("/").endswith("/reverse"):
        return _json_reply(
            {
                "place_id": 1,
                "lat": "26.08",
                "lon": "119.30",
                "display_name": _FIXTURE_ADDRESS,
                "address": {
                    "road": "Test Road",
                    "city": "Test City",
                    "country": "Test Country",
                },
            },
            "geocode",
        )
    return _json_reply(
        [
            {
                "place_id": 1,
                "lat": "26.08",
                "lon": "119.30",
                "name": "Foliplus Test Place",
                "display_name": "Foliplus Test Place, Test City, Test Country",
            }
        ],
        "geocode",
    )


def _feature_collection_reply(properties: dict[str, Any]) -> _OfflineReply:
    """GeoJSON FeatureCollection answer, the shape Photon/Pelias normalize."""
    # Reuse the fixture builders above: inline GeoJSON type literals are
    # banned by test/python/guard/test_embedded_payload.py.
    feature = point_feature(119.30, 26.08, properties)
    return _json_reply(feature_collection(feature), "geocode")


def _geocode_reply(url: str) -> _OfflineReply | None:
    """Fixed provider JSON for a known geocode host; None for other hosts."""
    host = _host_of(url)
    if host == "nominatim.openstreetmap.org":
        return _nominatim_reply(urlsplit(url).path)
    if host == "photon.komoot.io":
        return _feature_collection_reply(
            {
                "name": "Foliplus Test Place",
                "street": "Test Road",
                "city": "Test City",
                "country": "Test Country",
            }
        )
    if host == "api.demo.pelias.io":
        return _feature_collection_reply(
            {"label": "Foliplus Test Place, Test City", "name": "Foliplus Test Place"}
        )
    return None


def _external_reply(url: str, resource_type: str) -> _OfflineReply | None:
    """Deterministic answer for one non-CDN request; None means "not ours".

    Returning None is reserved for non-http(s) URLs: an http(s) request that
    came back None would be forwarded to the runner's network, which is the
    runner-dependence this policy removes.
    """
    if urlsplit(url).scheme not in ("http", "https"):
        return None
    if _is_tile_url(url):
        return _OfflineReply(404, b"", "text/plain", "tile")
    geocode = _geocode_reply(url)
    if geocode is not None:
        return geocode
    if resource_type == "script":
        return _OfflineReply(200, b"", "application/javascript", "asset")
    if resource_type == "stylesheet":
        return _OfflineReply(200, b"", "text/css", "asset")
    if resource_type in ("fetch", "xhr"):
        return _OfflineReply(200, b"{}", "application/json", "asset")
    if resource_type == "document":
        return _OfflineReply(200, b"", "text/html", "asset")
    if resource_type in ("websocket", "eventsource"):
        return _OfflineReply(0, b"", "text/plain", "abort")
    # image / media / font / manifest / texttrack / other
    return _OfflineReply(404, b"", "text/plain", "asset")


def _route_reply(route: Any) -> _OfflineReply | None:
    """Resolve one Playwright route to its deterministic answer."""
    url = route.request.url
    if _is_cdn_url(url):
        data, mime = _cdn_cached(url)
        if data is None:
            # Known CDN asset whose download failed: answer 404 instead of
            # hitting the network. Keeps browser tests offline and immune to
            # slow/flaky CDN downloads mid-run.
            return _OfflineReply(404, b"", "text/plain", "cdn-missing")
        return _OfflineReply(200, data, mime or "application/octet-stream", "cdn")
    return _external_reply(url, route.request.resource_type)


def _make_route_handler() -> Any:
    """Build the Playwright route handler (factored out so it is unit-testable).

    The returned handler must never call ``route.continue_()`` for an http(s)
    URL; see the offline-policy block above. FOLIPLUS_ROUTE_LOG=<path> appends
    one ``kind<TAB>resource_type<TAB>url`` line per answered request, which is
    how the external-host inventory of a full browser run is confirmed.
    """
    log_path = os.environ.get("FOLIPLUS_ROUTE_LOG")

    def handler(route: Any) -> None:
        reply = _route_reply(route)
        if log_path:
            kind = "pass" if reply is None else reply.kind
            try:
                with open(log_path, "a", encoding="utf-8") as log_fh:
                    log_fh.write(
                        f"{kind}\t{route.request.resource_type}\t{route.request.url}\n"
                    )
            except OSError:
                pass
        if reply is None:
            route.continue_()
            return
        if reply.kind == "abort":
            route.abort()
            return
        # CORS: page fetches come from a file:// (null) origin, so a
        # cross-origin fetch without Access-Control-Allow-Origin logs a console
        # error. The export renderer also re-reads marker icon pixels with
        # loadImage(src, "anonymous") (ExportControl/renderer/marker.ts), so the
        # header is required for the cached CDN icon too; it is harmless on the
        # other replies (script/CSS requests do not go through CORS).
        route.fulfill(
            status=reply.status,
            body=reply.body,
            content_type=reply.content_type,
            headers=_ACAO,
        )

    return handler


def _install_offline_route(target: Any) -> None:
    """Install the offline network policy on a BrowserContext or Page.

    Pages are file:// documents, so every request is answered deterministically
    (CDN cache, tile 404, geocode fixture, generic asset) instead of reaching
    the runner's network - browser results no longer depend on connectivity.
    See the offline-policy block above for the ordering and rationale.

    ``target`` may be either a ``BrowserContext`` (shared route: one handler
    covers every page in that context) or a ``Page`` (per-page fallback).
    """
    target.route("**/*", _make_route_handler())


def _is_chromium_process(name: str | None) -> bool:
    """Whether a process name belongs to the Chromium family."""
    return bool(name) and name.lower().startswith(_CHROMIUM_NAME_PREFIXES)


class _Flaky95Probe:
    """Per-worker sampler for browser-test resource health.

    Observes only: never raises, never mutates a test's browser, never
    fails a test from a probe exception. The proxy calls
    :meth:`maybe_sample` on each ``new_page()``; the fixture calls
    :meth:`close` at session end.
    """

    def __init__(self, worker_id: str, sample_n: int) -> None:
        self._worker_id = worker_id
        self._sample_n = max(1, sample_n)
        self._pages_opened = 0
        self._warned: set[str] = set()
        self._log_fh: TextIO | None = None
        if _HEALTH_PROBE_ENABLED:
            try:
                # mkdir and open can both fail (a stray file at the log
                # path, a read-only checkout, a locked file). Both degrade
                # to observing-without-logging on the same path — raising
                # would abort the session fixture that built the probe.
                _HEALTH_DIR.mkdir(parents=True, exist_ok=True)
                ts = time.strftime("%Y%m%d-%H%M%S")
                # pid disambiguates two rounds that happen to start within
                # the same second (fast CI retries, automated loops) —
                # without it both probes append to the same file and their
                # samples interleave.
                path = _HEALTH_DIR / f"health-{ts}-{worker_id}-{os.getpid()}.jsonl"
                # Line-buffered so each sample is durable even under a
                # hard worker kill — that's the anomaly mode we want to
                # recover from, so losing samples to a buffer flush on
                # clean exit would defeat the purpose.
                self._log_fh = path.open("a", encoding="utf-8", buffering=1)
            except OSError:
                self._log_fh = None

    def maybe_sample(self, browser: Any) -> None:
        """Increment the page counter; sample if we're on a multiple of N."""
        self._pages_opened += 1
        if self._log_fh is None or self._pages_opened % self._sample_n:
            return
        snap = self._snapshot(browser)
        if snap is None:
            return
        self._warn_if_over(snap)
        try:
            self._log_fh.write(json.dumps(snap) + "\n")
        except Exception:
            # Never break a test from a probe failure.
            pass

    def _snapshot(self, browser: Any) -> dict[str, Any] | None:
        try:
            proc = psutil.Process(os.getpid())
            rss_mb = proc.memory_info().rss / 1024**2
            handles = getattr(proc, "num_handles", lambda: None)()
            threads = proc.num_threads()
        except Exception:
            rss_mb = handles = threads = None

        try:
            chromium_procs = sum(
                1
                for p in psutil.process_iter(["name"])
                if _is_chromium_process((p.info or {}).get("name"))
            )
        except Exception:
            chromium_procs = None

        contexts = pages_open = None
        try:
            contexts = len(browser.contexts)
            pages_open = sum(len(ctx.pages) for ctx in browser.contexts)
        except Exception:
            pass

        return {
            "ts": round(time.time(), 2),
            "worker": self._worker_id,
            "pid": os.getpid(),
            "mode": _BROWSER_MODE,
            "rss_mb": round(rss_mb, 1) if rss_mb else None,
            "handles": handles,
            "threads": threads,
            "chromium_procs": chromium_procs,
            "contexts": contexts,
            "pages_open": pages_open,
            "pages_opened_total": self._pages_opened,
        }

    def _warn_if_over(self, snap: dict[str, Any]) -> None:
        for metric, threshold in _HEALTH_THRESHOLDS.items():
            value = snap.get(metric)
            if value is None or value <= threshold or metric in self._warned:
                continue
            self._warned.add(metric)
            try:
                warnings.warn(
                    f"[flaky-95] {metric}={value} exceeds threshold "
                    f"{threshold} (worker={snap['worker']}, pid={snap['pid']}, "
                    f"pages_opened_total={snap['pages_opened_total']})",
                    UserWarning,
                    stacklevel=2,
                )
            except Exception:
                pass

    def close(self) -> None:
        if self._log_fh is not None:
            try:
                self._log_fh.close()
            except Exception:
                pass
            self._log_fh = None


class _CdnBrowserProxy:
    """Wrap a Playwright Browser so every ``new_page()`` gets the offline route.

    ``browser.new_page()`` internally creates a fresh ``BrowserContext``,
    which isolates ``localStorage`` / cookies / caches natively — one
    test never sees another's storage. ``page.reload()`` inside a single
    test preserves what it wrote (persistence tests rely on this).

    Routing is installed per page because the underlying context is not
    exposed; this is the baseline behavior. The proxy also raises the
    navigation timeout from Playwright's 30 s default to 45 s so a
    legitimate slow first-paint doesn't trip as a flake on loaded CI.
    """

    def __init__(self, browser: Browser, probe: _Flaky95Probe | None = None) -> None:
        self._browser = browser
        self._probe = probe

    def __getattr__(self, name: str):
        return getattr(self._browser, name)

    def new_page(self, *args, **kwargs):
        page = self._browser.new_page(*args, **kwargs)
        _install_offline_route(page)
        page.set_default_navigation_timeout(_BROWSER_DEFAULT_NAV_TIMEOUT_MS)
        if self._probe is not None:
            self._probe.maybe_sample(self._browser)
        return page


class _SharedContextBrowserProxy:
    """Variant of :class:`_CdnBrowserProxy` that shares one BrowserContext.

    Diagnostic only (comparison experiment): exercises the shared-context
    path #448 originally attempted, so the 95-anomaly hypothesis "context
    accumulation inside one context" can be tested against the reverted
    per-page baseline. This variant breaks
    ``test_saved_bounds_restore`` under ``file://`` origins (sessionStorage
    marker fires an unwanted ``localStorage.clear`` on reload) — that failure
    is expected evidence, not a regression.
    """

    def __init__(self, browser: Browser, probe: _Flaky95Probe | None = None) -> None:
        self._browser = browser
        self._probe = probe
        self._context = browser.new_context()
        # Route installed on the context covers every page in it — one
        # handler, not one per page.
        _install_offline_route(self._context)

    def __getattr__(self, name: str):
        return getattr(self._browser, name)

    def new_page(self, *args, **kwargs):
        page = self._context.new_page(*args, **kwargs)
        page.set_default_navigation_timeout(_BROWSER_DEFAULT_NAV_TIMEOUT_MS)
        if self._probe is not None:
            self._probe.maybe_sample(self._browser)
        return page


# ── Helpers ──


def resolve_js_unicode(text: str) -> str:
    """Decode ``\\uXXXX`` escape sequences in JS output to actual characters."""

    def _repl(m: re.Match) -> str:
        try:
            return chr(int(m.group(1), 16))
        except ValueError:
            return m.group(0)

    return re.sub(r"\\u([0-9a-fA-F]{4})", _repl, text)


def render(m: folium.Map) -> str:
    """Render the map to HTML and decode JS Unicode escapes."""
    return resolve_js_unicode(m.get_root().render())


def render_control(ctrl, *, map: folium.Map | None = None) -> str:
    """Create a map, add a control, render, and return decoded HTML.

    Parameters
    ----------
    ctrl
        A foliplus control instance.
    map
        Optional pre-existing map. If ``None``, a fresh ``folium.Map`` is created.

    Returns
    -------
    str
        Decoded HTML string.
    """
    if map is None:
        map = folium.Map(location=[26.08, 119.30], zoom_start=12)
    ctrl.add_to(map)
    return render(map)


def assert_config_value(html: str, key: str, value: object) -> None:
    """Assert that ``key: value`` appears in the CONFIG JSON within *html*.

    Handles both ``"key": value`` and ``"key": "value"`` patterns.
    """
    if isinstance(value, str):
        assert f'"{key}": "{value}"' in html, (
            f'Expected CONFIG["{key}"] = "{value}" not found'
        )
    elif value is True:
        assert f'"{key}": true' in html, f'Expected CONFIG["{key}"] = true not found'
    elif value is False:
        assert f'"{key}": false' in html, f'Expected CONFIG["{key}"] = false not found'
    elif value is None:
        assert f'"{key}": null' in html, f'Expected CONFIG["{key}"] = null not found'
    else:
        assert f'"{key}": {value}' in html, (
            f'Expected CONFIG["{key}"] = {value} not found'
        )


def assert_locale(html: str, zh_text: str, en_key: str | None = None) -> None:
    """Assert that *zh_text* appears in a zh-rendered map.

    Parameters
    ----------
    html
        Rendered HTML string.
    zh_text
        Chinese translation text that should appear.
    en_key
        Optional English locale key that should also be present (e.g.
        ``"FullscreenControl.enter"``).
    """
    assert zh_text in html, f"Expected Chinese text {zh_text!r} not found"

    if en_key:
        assert en_key in html, f"Expected locale key {en_key!r} not found"


def assert_config_block(ctrl, expected: dict[str, Any]) -> None:
    """Assert that ``ctrl._build_config()`` contains the expected values.

    Only checks keys present in *expected*; extra keys are ignored.
    """
    config = ctrl._build_config()
    for key, value in expected.items():
        assert config.get(key) == value, (
            f"Expected config[{key!r}] = {value!r}, got {config.get(key)!r}"
        )


_LEAFLET_CORE_SCRIPT = re.compile(
    r'<script src="[^"]*/leaflet(?:@[^"]*)?/dist/leaflet\.js"></script>'
)


def _capture_controls(html: str) -> str:
    """Install the control-capture prelude right after Leaflet loads.

    The JS lives in ``test/js/browser/_probe/_capture_controls.js``; Python only
    places the script tag. Capturing at ``L.Control.addTo`` gives probes the
    live control objects without splicing assignments into the bundles.
    Idempotent through the tag marker.
    """
    if "data-foliplus-control-capture" in html:
        return html
    match = _LEAFLET_CORE_SCRIPT.search(html)
    if match is None:
        raise ValueError("no core Leaflet <script> tag found for control capture")
    tag = (
        "<script data-foliplus-control-capture>"
        f"{_js('_probe/_capture_controls')}</script>"
    )
    return html[: match.end()] + tag + html[match.end() :]


def _inject_window_map(html: str) -> str:
    """Expose the Leaflet map instance as ``window.map`` for browser snippets.

    Folium names the map variable ``map_<name>`` and renders its scripts after
    ``</body>`` but before ``</html>``; snippets run in ``page.evaluate`` and
    need a stable global to reach per-map APIs (e.g. ``map.foliplus.layerApi``).
    The name travels as a data attribute; the JS is
    ``test/js/browser/_probe/_expose_window_map.js``.
    """
    match = re.search(r"var (map_[0-9a-f]+) = L\.map", html)
    if match:
        return html.replace(
            "</html>",
            f'<div hidden data-foliplus-map-var="{match.group(1)}"></div>'
            f"<script>{_js('_probe/_expose_window_map')}</script></html>",
        )
    return html


def _inject_layer_ctrl(html: str) -> str:
    """Expose the LayerControl instance as window.__layerCtrl for probes.

    Browser probes that need controller-internal test support read it here;
    the public map.foliplus.layerApi is a narrow contract facade and must not
    grow members just for tests. The instance is resolved from the captured
    controls by ``CONFIG.name`` (``expose_layer_ctrl.js``), never by editing
    the bundle source. Idempotent: a page that already injects it keeps
    exactly one.
    """
    if "window.__layerCtrl" in html:
        return html
    if "new LayerControl(" not in html:
        return html
    html = _capture_controls(html)
    return html.replace(
        "</html>", f"<script>{_js('_probe/_expose_layer_ctrl')}</script></html>"
    )


def make_browser_page(
    browser,
    tmp_path,
    html: str,
    name: str = "page",
    prelude: str | None = None,
    page_options: dict[str, Any] | None = None,
    serve_over_http: bool = False,
    csp: str | None = None,
    page_errors: bool = False,
):
    """Write *html* to a temp file and return a Playwright page with console
    error collection.

    Parameters
    ----------
    prelude
        Optional JS source run *before* the page's own scripts (via
        ``page.add_init_script``). A listener-counting probe needs this to see
        the whole page lifetime rather than only what happens after it
        installs, so its counts are absolute instead of relative to itself.
    page_options
        Optional Playwright context options for this page's fresh context
        (e.g. ``device_scale_factor`` for a HiDPI run). Omitted keeps
        Playwright's defaults.
    serve_over_http
        Serve the document from ``http://foliplus.test`` (intercepted by a
        page route) instead of ``file://``. Needed for a real
        Content-Security-Policy: a ``file://`` document has an opaque origin,
        so scheme sources and ``<meta>`` policies do not behave like a served
        page. The page's local ``file://`` assets are rewritten to the same
        origin and fulfilled from disk; CDN URLs keep going through the
        offline route.
    csp
        Optional Content-Security-Policy sent as a real response header (only
        meaningful with *serve_over_http*). Omit ``'unsafe-eval'`` to prove the
        bundle needs no dynamic code.
    page_errors
        Also collect uncaught page errors (``pageerror``), prefixed
        ``pageerror:``, into the returned list. Default False keeps the
        existing callers unchanged. A test that asserts a second control is
        refused *without throwing* needs this: an exception in a later IIFE
        otherwise leaves a half-mount behind while the console list stays
        empty.

    Returns
    -------
    tuple[Page, list[str]]
        ``(page, errors)`` where *errors* is a list of ``console.error`` messages
        (excluding resource-load failures).
    """
    html_path = tmp_path / f"{name}.html"
    origin = "http://foliplus.test"
    assets: dict[str, str] = {}
    http_document: str | None = None
    if serve_over_http:

        def rewrite(match: re.Match[str]) -> str:
            url = match.group(0)
            key = f"/fs{len(assets)}"
            assets[key] = url[len("file:///") :]
            return origin + key

        html = re.sub(r"file:///[^\"')]+", rewrite, html)
        http_document = _inject_layer_ctrl(_inject_window_map(html))
    html_path.write_text(_inject_layer_ctrl(_inject_window_map(html)), encoding="utf-8")
    page = browser.new_page(**(page_options or {}))
    if prelude is not None:
        page.add_init_script(prelude)
    if http_document is not None:
        headers = {"Content-Type": "text/html; charset=utf-8"}
        if csp is not None:
            headers["Content-Security-Policy"] = csp

        def serve(route) -> None:
            url = route.request.url
            if url == f"{origin}/{name}.html":
                route.fulfill(status=200, headers=headers, body=http_document)
                return
            for key, path in assets.items():
                if url.endswith(key):
                    route.fulfill(status=200, path=path)
                    return
            route.fallback()

        page.route(f"{origin}/**", serve)
    errors: list[str] = []
    page.on(
        "console",
        lambda msg: (
            errors.append(msg.text)
            if msg.type == "error"
            and not msg.text.startswith("Failed to load resource")
            else None
        ),
    )
    if page_errors:
        page.on("pageerror", lambda error: errors.append(f"pageerror: {error}"))
    if http_document is not None:
        page.goto(f"{origin}/{name}.html", wait_until="domcontentloaded")
    else:
        page.goto(f"file://{html_path}", wait_until="domcontentloaded")
    return page, errors


@contextmanager
def use_page(make_fn: Callable[..., tuple], *args: Any, **kwargs: Any):
    """Build a Playwright page via *make_fn*, yield ``(page, errors)``, close on exit.

    Replaces the ubiquitous boilerplate::

        page, errors = self._make_page(browser, tmp_path)
        try:
            # ... assertions ...
        finally:
            page.close()

    with::

        with use_page(self._make_page, browser, tmp_path) as (page, errors):
            # ... assertions ...

    *make_fn* must return a ``(page, errors)`` tuple (see :func:`make_browser_page`).
    """
    page, errors = make_fn(*args, **kwargs)
    try:
        yield page, errors
    finally:
        page.close()


def panel_ready(page: Page, timeout: float = 5000) -> None:
    """Wait until the layer panel finished its init pass.

    LayerControl marks ``.foliplus-panel-content`` with ``data-ready`` when
    ``initTypesAndVisibility`` completes (checkbox titles / ``.foliplus-active`` /
    counts are final for the current layer set). Replaces the hand-written
    ``wait_for_function(title non-empty)`` boilerplate — the ready criterion
    lives in one place.
    """
    page.wait_for_selector(
        ".foliplus-panel-content[data-ready]", state="attached", timeout=timeout
    )


def heatmap_ready(page: Page, timeout: float = 5000) -> None:
    """Wait until the heatmap finished its initial point-layer scan.

    HeatmapControl marks its root with ``data-ready`` when the scan settles
    (dropdown rebuilt with layers, or the no-layer hint shown). Replaces the
    ``wait_for_timeout`` boilerplate after panel expand / reload.
    """
    page.wait_for_selector(
        ".foliplus-heatmap-ctrl[data-ready]", state="attached", timeout=timeout
    )


@contextmanager
def use_raw_page(new_page_fn: Callable[[], Any], *args: Any, **kwargs: Any):
    """Create a raw Playwright page via *new_page_fn*, yield it, close on exit.

    For tests that need only a page (no error collection)::

        with use_raw_page(browser.new_page) as page:
            page.goto(...)
            # ... assertions ...
    """
    page = new_page_fn(*args, **kwargs)
    try:
        yield page
    finally:
        page.close()


def snippet_fn(path: str) -> str:
    """Read a snippet that is a *function expression*, ready to be called.

    Snippets are formatted by prettier as expression statements, so a
    callable snippet ends with ``);`` or ``};``. Wrapping that in parentheses
    for a call (``({source})(arg)``) is a syntax error, so drop the trailing
    semicolon here:  ``page.evaluate(f"({snippet_fn('common/element_rect')})(sel)")``.
    """
    return snippet(path).strip().rstrip(";").rstrip()


# ── Touch-surface helpers (browser tests) ──
# A floating surface (panel body, dropdown list) that scrolls must keep its
# touch drags away from Leaflet's map handlers, which would otherwise pan or
# zoom the map. These helpers drive a real CDP touch drag and read the map back.


def touch_drag(page: Page, x: float, y0: float, y1: float, steps: int = 10) -> None:
    """Drag one finger from (x, y0) to (x, y1) over *page*."""
    cdp = page.context.new_cdp_session(page)
    cdp.send(
        "Input.dispatchTouchEvent",
        {"type": "touchStart", "touchPoints": [{"x": x, "y": y0}]},
    )
    for i in range(1, steps + 1):
        yy = y0 + (y1 - y0) * i / steps
        cdp.send(
            "Input.dispatchTouchEvent",
            {"type": "touchMove", "touchPoints": [{"x": x, "y": yy}]},
        )
        time.sleep(0.02)
    cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})


def map_center_zoom(page: Page) -> list[float]:
    """Read [lat, lng, zoom] from the live Leaflet map."""
    return page.evaluate(snippet("common/read_map_center_zoom"))


def assert_map_unchanged(before: list[float], after: list[float]) -> None:
    """A touch drag over a floating surface must not pan or zoom the map."""
    assert abs(after[0] - before[0]) < 1e-5, (before, after)
    assert abs(after[1] - before[1]) < 1e-5, (before, after)
    assert after[2] == before[2], (before, after)


# ── Fixtures ──


def pytest_collection_modifyitems(config, items):
    """Auto-mark tests that need a browser as pytest.mark.browser.

    A test needs a browser when it lives in a class whose name ends with
    ``Browser`` (e.g. ``TestXxxBrowser``) or when it requests the ``browser``
    fixture directly. The fixture check keeps a module-level browser test from
    running in the fast, Playwright-less matrix by accident. This lets
    ``-m "not browser"`` exclude every playwright test from that run.
    """
    for item in items:
        cls = item.getparent(pytest.Class)
        class_browser = cls is not None and cls.name.endswith("Browser")
        if class_browser or "browser" in item.fixturenames:
            item.add_marker(pytest.mark.browser)


@pytest.fixture
def base_map() -> folium.Map:
    """Provide a fresh map for each test."""
    return folium.Map(location=[26.08, 119.30], zoom_start=12)


@pytest.fixture
def rendered(base_map: folium.Map) -> str:
    """Render a map (after adding controls) to HTML."""
    return render(base_map)


@pytest.fixture(scope="session", autouse=True)
def _writable_tempdir(tmp_path_factory: pytest.TempPathFactory):
    """Point the browser/driver temp dirs at a writable path before Playwright.

    Chromium's driver creates temp directories while launching; on this host the
    default temp dir is not writable from the sandbox, so mkdtemp raises EPERM.
    The browser fixture is session-scoped, so this fixture must also be
    session-scoped and autouse to be set up first (pytest sets up autouse
    fixtures before the fixtures a test requests in the same scope).
    """
    root = tmp_path_factory.mktemp("playwright-tmp")
    saved = {name: os.environ.get(name) for name in ("TMPDIR", "TEMP", "TMP")}
    for name in saved:
        os.environ[name] = str(root)
    tempfile.tempdir = None  # drop tempfile's cached gettempdir()
    yield
    for name, value in saved.items():
        if value is None:
            os.environ.pop(name, None)
        else:
            os.environ[name] = value
    tempfile.tempdir = None


@pytest.fixture(scope="session")
def browser() -> Generator[_CdnBrowserProxy, None, None]:
    """Launch a headless Chromium once per session.

    Every ``new_page()`` returns a page on a fresh ``BrowserContext`` (see
    ``_CdnBrowserProxy``), so tests don't share ``localStorage`` / cookies.
    The offline route is installed on each context so browser tests run offline.

    Skipped if Playwright is not installed::

        pip install playwright
        playwright install chromium
    """
    pytest.importorskip("playwright")

    # Warm the CDN cache before any page loads so slow downloads can't stall
    # navigation during the run (main source of flaky browser tests on CI).
    _prefetch_cdn_cache()

    # Per-worker health probe (see the module-level health-probe block).
    # Worker id comes from xdist's env; falls back to "master" for serial runs
    # so the log filename is always meaningful.
    worker_id = os.environ.get("PYTEST_XDIST_WORKER", "master")
    probe = _Flaky95Probe(worker_id, _HEALTH_SAMPLE_N)

    with sync_playwright() as pw:
        # Honor a locally-installed browser executable (e.g.
        # FOLIPLUS_BROWSER_EXECUTABLE=<path to chrome.exe>) so a local e2e run
        # can use an already-present chromium build instead of the
        # playwright-version-pinned one. CI leaves it unset -> default.
        _exe = os.environ.get("FOLIPLUS_BROWSER_EXECUTABLE") or None
        _launch_kwargs = {"headless": True}
        if _exe:
            _launch_kwargs["executable_path"] = _exe
        with pw.chromium.launch(**_launch_kwargs) as browser:
            if _BROWSER_MODE == "shared":
                proxy = _SharedContextBrowserProxy(browser, probe)
            else:
                proxy = _CdnBrowserProxy(browser, probe)
            try:
                yield proxy
            finally:
                probe.close()


@pytest.fixture
def touch_browser(browser) -> Generator[Any, None, None]:
    """A touch-enabled BrowserContext on the session browser.

    The default ``browser`` fixture hands out contexts without touch support,
    so Leaflet's touch handlers never fire and a touch-scroll test would pass
    vacuously. This context reports ``has_touch`` so the CDP touch events reach
    the control; it shares the session browser and the offline route.
    """
    # BrowserContext is a context manager: leaving the block closes it.
    with browser._browser.new_context(has_touch=True) as context:
        _install_offline_route(context)
        yield context
