"""Deterministic case generator for the shared normalizer parity fixture.

The checked-in JSON is the cross-stack contract: the Python validator records
each verdict (plus the error text), and the TS validator must agree. A fixed
seed keeps it reproducible; regenerate with

    PYTHONPATH=. uv run python test/python/_config_schema/normalizer_cases_gen.py --write

The drift test in ``test_normalizer.py`` re-runs the generator and compares it
with the checked-in file, so a semantic change on either side of the fixture
cannot silently rot it.

The cross-version guarantee is "the same checked-in file for every supported
Python", not "``random.Random`` is a cross-version API": only ``random()`` is
guaranteed stable, while ``choice``/``sample``/``randint`` are not. The drift
test is therefore the detector -- a Python upgrade that changes them fails
loudly, and the fixture is regenerated and re-run on both stacks. Seed and
generator version are recorded in the file so that regeneration is reviewable.
"""

from __future__ import annotations

import json
import random
import sys
from pathlib import Path
from typing import Any

from foliplus._config_schema.normalizer import (
    MAX_DEPTH,
    MAX_PATH_LENGTH,
    validate_normalizer,
)

SEED = 20261219
GENERATOR_VERSION = 1
COUNT = 120
FIXTURE = (
    Path(__file__).resolve().parents[3]
    / "test"
    / "data"
    / "core"
    / "geocode"
    / "normalizer_generated_cases.json"
)
SLOTS = ("suggest", "search", "reverse")
OPERATORS = (
    "$array",
    "$coalesce",
    "$concat",
    "$default",
    "$first",
    "$get",
    "$index",
    "$last",
    "$map",
    "$object",
    "$op",
    "$toNumber",
    "$toString",
)
LITERALS: tuple[Any, ...] = (0, 1, -1, 3.5, True, False, None, "", "x")


def _verdict(spec: Any) -> str | None:
    """The error text the Python validator gives this spec, or None."""
    try:
        validate_normalizer(spec)
    except ValueError as exc:
        return str(exc)
    return None


def _wrap(expr: Any, depth: int) -> Any:
    for _ in range(depth):
        expr = {"$first": expr}
    return expr


def _boundary_specs() -> list[Any]:
    """The hand-picked boundary shapes, then the random fill."""
    # Past the depth cap, but only a little: a MAX_NODES-deep literal is
    # quadratic in the indented JSON and the cap is what matters here.
    deep = _wrap(1, MAX_DEPTH + 8)
    path_at = "$." + "a" * (MAX_PATH_LENGTH - 2)
    path_over = "$." + "a" * (MAX_PATH_LENGTH - 1)
    return [
        {},
        {"suggest": 1},
        {"suggest": _wrap({"$get": "$.a"}, MAX_DEPTH)},
        {"suggest": _wrap({"$get": "$.a"}, MAX_DEPTH + 1)},
        {"suggest": deep},
        {"suggest": {"$get": path_at}},
        {"suggest": {"$get": path_over}},
        {"suggest": {"$get": "$x"}},
        {"suggest": {"$get": "$."}},
        {"suggest": {"$get": "$.a..b"}},
        {"suggest": {"$get": "$.a["}},
        {"suggest": {"$get": "$.a[-1]"}},
        {"suggest": {"$get": "$.a[x]"}},
        {"suggest": {"$object": {"__proto__": {"$get": "$.a"}}}},
        {"suggest": {"$object": {"constructor": 1}}},
        {"suggest": {"$object": {"prototype": {"$array": []}}}},
        {"suggest": {"$bogus": 1}},
        {"bogus": 1},
        {"suggest": []},
        {"suggest": "x => x"},
        {"suggest": {"$index": 0}},
        {"suggest": {"$last": {"get": "$.a"}}},
        {"suggest": {"$map": {"$get": "$.list"}, "item": {"$get": "$.item"}}},
        {"suggest": {"$concat": ["a", {"$get": "$.b"}]}},
        {"suggest": {"$coalesce": [None, {"$get": "$.b"}]}},
        {"suggest": {"$default": [{"$get": "$.b"}, 1]}},
        {"suggest": {"$toNumber": {"$get": "$.b"}}},
        {"suggest": {"$toString": {"$get": "$.b"}}},
        {"suggest": {"$op": {"name": "eq", "args": [1, 2]}}},
        {"suggest": {"$object": {"toString": {"$get": "$.a"}}}},
    ]


def _random_expr(rng: random.Random, depth: int) -> Any:
    if depth <= 0 or rng.random() < 0.35:
        return rng.choice(LITERALS)
    op = rng.choice(OPERATORS)
    if op == "$get":
        key = rng.choice(("a", "b", "list", "toString", "__proto__", "constructor"))
        return {"$get": rng.choice(("$.", "$.")) + key}
    if op in ("$array", "$concat", "$coalesce"):
        return {op: [_random_expr(rng, depth - 1) for _ in range(rng.randint(0, 3))]}
    if op == "$object":
        keys = rng.sample(
            ("a", "b", "toString", "hasOwnProperty", "valueOf", "__proto__"),
            rng.randint(1, 3),
        )
        return {"$object": {k: _random_expr(rng, depth - 1) for k in keys}}
    if op in ("$first", "$last", "$default"):
        return {op: [_random_expr(rng, depth - 1), _random_expr(rng, depth - 1)]}
    if op in ("$toNumber", "$toString"):
        return {op: _random_expr(rng, depth - 1)}
    return {op: _random_expr(rng, depth - 1)}


def generate() -> dict[str, Any]:
    """The fixture content: every case's verdict comes from this validator."""
    rng = random.Random(SEED)
    specs: list[Any] = list(_boundary_specs())
    while len(specs) < COUNT:
        slot = rng.choice(SLOTS)
        specs.append({slot: _random_expr(rng, rng.randint(0, 6))})
    valid: list[dict[str, Any]] = []
    invalid: list[dict[str, Any]] = []
    for index, spec in enumerate(specs):
        name = f"generated-{GENERATOR_VERSION}-{index:03d}"
        error = _verdict(spec)
        if error is None:
            valid.append({"name": name, "spec": spec})
        else:
            invalid.append({"name": name, "spec": spec, "error": error})
    return {
        "seed": SEED,
        "generator_version": GENERATOR_VERSION,
        "valid": valid,
        "invalid": invalid,
    }


def main(argv: list[str]) -> int:
    if "--write" not in argv:
        print("usage: normalizer_cases_gen.py --write", file=sys.stderr)
        return 2
    FIXTURE.write_text(
        json.dumps(generate(), indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    print(f"wrote {FIXTURE}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
