"""CDN dependency loader — reads cdn.json and provides per-control script lists.

This is the single source of truth for CDN dependencies.
"""

import json
from functools import lru_cache
from pathlib import Path

CDN_PATH = Path(__file__).parent / "cdn.json"

_CdnSignature = tuple[str, int, int]


def _cdn_signature() -> _CdnSignature:
    """Cheap fingerprint of the CDN source file for the process cache.

    The resolved path keeps a swapped file from reusing another file's entry;
    size and nanosecond mtime make an in-process edit visible on the next read.
    """
    stat = CDN_PATH.stat()
    return (str(CDN_PATH.resolve()), stat.st_size, stat.st_mtime_ns)


@lru_cache(maxsize=8)
def _load_all_cached(signature: _CdnSignature) -> dict[str, dict[str, str]]:
    """Parse cdn.json once per source fingerprint, bounded for long processes."""
    # cdn.json is a controlled source file, not a user-input boundary; the
    # annotation narrows json.loads's Any to the declared shape.
    source = Path(signature[0]).read_text(encoding="utf-8")
    data: dict[str, dict[str, str]] = json.loads(source)
    return data


def load_all() -> dict[str, dict[str, str]]:
    """Return a defensive copy of the parsed CDN table for the current source.

    Callers cannot mutate the cached dict, and a file change is visible without
    a manual cache clear.
    """
    cached = _load_all_cached(_cdn_signature())
    return {name: dict(entries) for name, entries in cached.items()}


def load_cdn(control_name: str) -> list[tuple[str, str]]:
    """Return the default_js list for a given control name.

    The returned list matches the format folium expects:
    ``[(name, url), ...]``.
    """
    data = load_all()
    return list(data.get(control_name, {}).items())
