"""The config schema is generated at build time and shipped with the package."""

from __future__ import annotations

import json
import subprocess
import tomllib
from pathlib import Path

from foliplus._config_schema import schema_to_json

ROOT = Path(__file__).resolve().parents[2]


def test_the_wheel_ships_the_generated_schema() -> None:
    project = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    data = project["tool"]["setuptools"]["package-data"]["foliplus"]
    assert "config-schema.json" in data


def test_the_sdist_includes_the_generated_schema() -> None:
    manifest = (ROOT / "MANIFEST.in").read_text(encoding="utf-8")
    assert "include config-schema.json" in manifest


def test_the_repository_tracks_no_schema_copy() -> None:
    tracked = subprocess.run(
        ["git", "ls-files", "foliplus/config-schema.json"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    assert tracked == ""


def test_the_generated_schema_parses() -> None:
    data = json.loads(schema_to_json())
    assert data["version"]
    assert "common" in data
    assert "controls" in data
