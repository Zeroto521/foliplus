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

from foliplus._config_schema.export import schema_to_json

ROOT = Path(__file__).resolve().parents[2]
PUBLISHED = ROOT / "foliplus" / "config-schema.json"


def _generated() -> dict:
    return json.loads(schema_to_json())


def test_the_schema_is_tracked_and_shaped() -> None:
    assert PUBLISHED.is_file(), f"missing published schema: {PUBLISHED}"
    data = json.loads(PUBLISHED.read_text(encoding="utf-8"))
    assert data["version"] == 1
    assert data["shared"]
    assert data["controls"]


def test_the_published_copy_equals_the_generator() -> None:
    published = json.loads(PUBLISHED.read_text(encoding="utf-8"))
    assert published == _generated()


def test_a_crlf_copy_still_parses_equal() -> None:
    # Windows checkouts are CRLF; a byte comparison would be a false red.
    crlf = PUBLISHED.read_text(encoding="utf-8").replace("\n", "\r\n")
    assert "\r\n" in crlf
    assert json.loads(crlf) == _generated()


def test_the_wheel_ships_the_schema() -> None:
    # The release smoke test is the only place that inspects a real wheel, so a
    # normal PR asserts the package-data entry instead.
    project = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    data = project["tool"]["setuptools"]["package-data"]["foliplus"]
    assert "config-schema.json" in data


def test_the_parity_check_is_not_vacuous() -> None:
    generated = _generated()
    mutated = json.loads(schema_to_json())
    first = next(iter(mutated["controls"]))
    mutated["controls"][first] = {"__mutated__": True}
    assert mutated != generated
