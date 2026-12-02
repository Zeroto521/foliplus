"""Tests for foliplus._cdn_loader — process cache follows source freshness."""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

import foliplus._cdn_loader as cdn_loader


def _payload(marker: str) -> dict[str, dict[str, str]]:
    """Same-size payloads: only the mtime signature can distinguish them."""
    return {"HeatmapControl": {"leaflet": marker}}


def _rewrite(path: Path, payload: dict[str, dict[str, str]]) -> None:
    """Rewrite without changing size; bump mtime so the fingerprint changes."""
    before = path.stat()
    path.write_text(json.dumps(payload), encoding="utf-8")
    os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns + 1_000_000))


@pytest.fixture
def cdn_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    path = tmp_path / "cdn.json"
    path.write_text(json.dumps(_payload("V1")), encoding="utf-8")
    monkeypatch.setattr(cdn_loader, "CDN_PATH", path)
    return path


class TestCdnCacheFreshness:
    """The loader follows bytes and path, not just the first read."""

    def test_same_size_rewrite_is_visible_in_one_process(self, cdn_path: Path):
        first = cdn_loader.load_all()
        assert first["HeatmapControl"]["leaflet"] == "V1"
        before = cdn_loader._load_all_cached.cache_info()
        _rewrite(cdn_path, _payload("V2"))
        second = cdn_loader.load_all()
        assert second["HeatmapControl"]["leaflet"] == "V2"
        assert first["HeatmapControl"]["leaflet"] == "V1"
        cached = cdn_loader._load_all_cached.cache_info()
        assert cached.misses == before.misses + 1, "the signature must be a cache key"

    def test_path_switch_uses_new_source(
        self, tmp_path: Path, cdn_path: Path, monkeypatch: pytest.MonkeyPatch
    ):
        other = tmp_path / "other.json"
        other.write_text(json.dumps(_payload("ALT")), encoding="utf-8")
        # Identical size AND mtime: only the resolved path can break the tie.
        original = cdn_path.stat()
        os.utime(other, ns=(original.st_atime_ns, original.st_mtime_ns))
        monkeypatch.setattr(cdn_loader, "CDN_PATH", other)
        assert cdn_loader.load_all()["HeatmapControl"]["leaflet"] == "ALT"

    def test_returned_tables_are_defensive_copies(self, cdn_path: Path):
        first = cdn_loader.load_all()
        first["HeatmapControl"]["leaflet"] = "MUTATED"
        assert cdn_loader.load_all()["HeatmapControl"]["leaflet"] == "V1"
        entries = cdn_loader.load_cdn("HeatmapControl")
        assert entries == [("leaflet", "V1")]

    def test_cache_is_bounded(self):
        info = cdn_loader._load_all_cached.cache_info()
        assert info.maxsize == 8
