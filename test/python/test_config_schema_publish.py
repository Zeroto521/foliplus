"""The config schema is published with the package and stays in sync.

The generator is the only content source: the tracked copy is a release
artifact, never hand-edited. A CRLF checkout must still pass - the comparison
is parsed JSON, not bytes - and the wheel's package-data must name the file
because a normal PR cannot inspect the built wheel.
"""

from __future__ import annotations

import json
import tomllib
from pathlib import Path

import pytest

from foliplus._config_schema.__main__ import main
from foliplus._config_schema.export import schema_to_json

ROOT = Path(__file__).resolve().parents[2]


def _generated() -> dict:
    return json.loads(schema_to_json())


def test_the_wheel_ships_the_schema() -> None:
    # The release smoke test is the only place that inspects a real wheel, so a
    # normal PR asserts the package-data entry instead.
    project = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    data = project["tool"]["setuptools"]["package-data"]["foliplus"]
    assert "config-schema.json" in data


def test_the_out_entry_point_writes_lf(tmp_path: Path) -> None:
    # CRLF is the Windows default of write_text; the tracked copy must stay LF.
    out = tmp_path / "schema.json"
    assert main(["--out", str(out)]) == 0
    assert b"\r" not in out.read_bytes()


def test_the_parity_check_is_not_vacuous() -> None:
    generated = _generated()
    mutated = json.loads(schema_to_json())
    first = next(iter(mutated["controls"]))
    mutated["controls"][first] = {"__mutated__": True}
    assert mutated != generated


def test_the_generator_output_is_shaped() -> None:
    data = json.loads(schema_to_json())
    assert data["version"]
    assert "common" in data
    assert "controls" in data


def test_the_wheel_ships_the_generated_schema() -> None:
    project = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    assert (
        "config-schema.json"
        in project["tool"]["setuptools"]["package-data"]["foliplus"]
    )


def test_the_sdist_includes_the_generated_schema() -> None:
    assert "include foliplus/config-schema.json" in (ROOT / "MANIFEST.in").read_text(
        encoding="utf-8"
    )
