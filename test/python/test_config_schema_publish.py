"""The config schema is generated at build time, verified, and never shipped."""

from __future__ import annotations

import json
import subprocess
import sys
import tomllib
from pathlib import Path

from foliplus._config_schema import serialize_schema_json

ROOT = Path(__file__).resolve().parents[2]


def test_the_generated_schema_parses() -> None:
    data = json.loads(serialize_schema_json())
    assert data["version"]
    assert "common" in data
    assert "controls" in data


def test_the_repository_tracks_no_schema_copy() -> None:
    tracked = subprocess.run(
        ["git", "ls-files", "foliplus/config-schema.json"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    assert tracked == ""


def test_the_build_command_writes_the_schema(tmp_path: Path) -> None:
    out = tmp_path / "config-schema.json"
    subprocess.run(
        [sys.executable, "-m", "foliplus._config_schema", "--out", str(out)],
        cwd=ROOT,
        check=True,
    )
    assert json.loads(out.read_text(encoding="utf-8"))["version"]


def test_the_wheel_does_not_ship_the_schema() -> None:
    project = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    data = project["tool"]["setuptools"]["package-data"]["foliplus"]
    assert "config-schema.json" not in data
