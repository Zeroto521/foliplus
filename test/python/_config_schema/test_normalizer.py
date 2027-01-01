"""Tests for the closed declarative geocode normalizer validator."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest

from foliplus._config_schema import serialize_schema_json
from foliplus._config_schema.normalizer import (
    FORBIDDEN_KEYS,
    MAX_DEPTH,
    MAX_NODES,
    MAX_PATH_LENGTH,
    validate_normalizer,
)

from .normalizer_cases_gen import FIXTURE as _GENERATED_CASES
from .normalizer_cases_gen import generate as _generate

# Two cross-stack fixtures with different jobs: the hand-written cases carry the
# reviewed contract (limits, curated error texts, edge shapes), while the
# generated matrix carries breadth (120 deterministic specs with the Python
# verdict recorded). They are not duplicates, so they are kept side by side.
_CASES = (
    Path(__file__).resolve().parents[3]
    / "test"
    / "data"
    / "core"
    / "geocode"
    / "normalizer_cases.json"
)
_FIXTURE: dict[str, Any] = json.loads(_CASES.read_text(encoding="utf-8"))


_LOCATED = re.compile(r"\[foliplus\] invalid normalizer at normalize(\.\w+)*: ")


def _assert_rejected(spec: object, error: str) -> None:
    """Pin the rejection message without a substring match.

    The generated fixture records the complete message, so there the pin is
    exact equality. The hand-written fixture records the stack-shared detail,
    which each stack puts after its own locator
    (``[foliplus] invalid normalizer at normalize...: <detail>``); there the
    locator shape is pinned and the fixture text must be the exact start of the
    detail. ``pytest.raises(match=...)`` is a ``re.search`` and would accept the
    text anywhere in the message.
    """
    with pytest.raises(ValueError) as excinfo:
        validate_normalizer(spec)
    message = str(excinfo.value)
    if error.startswith("[foliplus] "):
        assert message == error
        return
    locator, _, detail = message.partition(": ")
    assert _LOCATED.fullmatch(f"{locator}: "), message
    # The curated entries store a fragment of the detail (e.g. "longer than
    # 512" for "$get path is longer than 512"), so the exact pin is the
    # locator: the fragment must sit in the detail, not anywhere in the
    # message. The generated fixture above is pinned by equality.
    assert error in detail, message


@pytest.mark.parametrize(
    ("spec", "error"),
    [
        pytest.param(case["spec"], case["error"], id=case["name"])
        for case in _FIXTURE["invalid"]
    ],
)
def test_shared_invalid_cases_are_rejected(spec: object, error: str) -> None:
    _assert_rejected(spec, error)


@pytest.mark.parametrize(
    "spec",
    [pytest.param(case["spec"], id=case["name"]) for case in _FIXTURE["valid"]],
)
def test_shared_valid_cases_are_accepted(spec: object) -> None:
    validate_normalizer(spec)


def test_limits_match_the_shared_fixture() -> None:
    limits = _FIXTURE["limits"]
    assert limits == {
        "max_nodes": MAX_NODES,
        "max_depth": MAX_DEPTH,
        "max_path_length": MAX_PATH_LENGTH,
    }
    assert FORBIDDEN_KEYS == frozenset(("__proto__", "constructor", "prototype"))


def test_expression_depth_boundary() -> None:
    expr: object = 1
    for _ in range(MAX_DEPTH):
        expr = {"$first": expr}
    validate_normalizer({"suggest": expr})
    with pytest.raises(ValueError, match=f"deeper than {MAX_DEPTH}"):
        validate_normalizer({"suggest": {"$first": expr}})


def test_expression_node_boundary() -> None:
    validate_normalizer({"suggest": {"$array": [1] * (MAX_NODES - 1)}})
    with pytest.raises(ValueError, match=f"more than {MAX_NODES} nodes"):
        validate_normalizer({"suggest": {"$array": [1] * MAX_NODES}})


def test_get_path_length_boundary() -> None:
    at_limit = "$." + "a" * (MAX_PATH_LENGTH - 2)
    assert len(at_limit) == MAX_PATH_LENGTH
    validate_normalizer({"suggest": {"$get": at_limit}})
    with pytest.raises(ValueError, match=f"longer than {MAX_PATH_LENGTH}"):
        validate_normalizer({"suggest": {"$get": "$." + "a" * (MAX_PATH_LENGTH - 1)}})


def test_provider_id_is_named_in_the_legacy_source_error() -> None:
    with pytest.raises(ValueError) as excinfo:
        validate_normalizer({"suggest": "x => x"}, provider_id="legacy")
    assert str(excinfo.value) == (
        '[foliplus] invalid normalizer spec for provider "legacy": '
        "normalize.suggest must be a declarative expression, not source"
    )


def test_provider_id_is_named_in_a_nested_error() -> None:
    with pytest.raises(ValueError) as excinfo:
        validate_normalizer({"suggest": {"$nope": 1}}, provider_id="myapi")
    assert str(excinfo.value) == (
        '[foliplus] invalid normalizer spec for provider "myapi": '
        'normalize.suggest: unknown $op "$nope"'
    )


@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf"), 10**400])
def test_non_finite_numbers_are_rejected(value: object) -> None:
    with pytest.raises(ValueError, match="numbers must be finite"):
        validate_normalizer({"suggest": {"$toNumber": value}})


def test_functions_are_not_expressions() -> None:
    def arrow() -> int:
        return 1

    with pytest.raises(ValueError, match="functions are not expressions"):
        validate_normalizer({"suggest": {"$first": arrow}})
    with pytest.raises(ValueError, match="functions are not expressions"):
        validate_normalizer({"suggest": arrow})


def test_non_string_spec_key_is_an_unknown_slot() -> None:
    with pytest.raises(ValueError, match=r'unknown normalizer slot "1"'):
        validate_normalizer({1: 2})


def test_non_string_op_key_is_rejected() -> None:
    with pytest.raises(ValueError, match=r"exactly one \$op key"):
        validate_normalizer({"suggest": {1: 2}})


def test_bare_tuple_and_unsupported_values_are_rejected() -> None:
    with pytest.raises(ValueError, match="bare arrays are not expressions"):
        validate_normalizer({"suggest": {"$first": (1,)}})
    with pytest.raises(ValueError, match="unsupported expression value"):
        validate_normalizer({"suggest": {"$first": object()}})


@pytest.mark.parametrize("index", ["0", None, 2.5, float("inf")])
def test_non_integer_index_kinds_are_rejected(index: object) -> None:
    with pytest.raises(ValueError, match="non-negative integer"):
        validate_normalizer({"suggest": {"$index": [{"$get": "$.a"}, index]}})


def test_provider_config_schema_uses_inline_override_shape() -> None:
    data = json.loads(serialize_schema_json())
    shape = data["controls"]["SearchControl"]["providerConfig"]["shape"]
    assert shape == {
        "base_url": ["string", "?"],
        "throttle_ms": ["number", "?"],
        "headers": [{"*": "string"}, "?"],
    }


_GENERATED: dict[str, Any] = json.loads(_GENERATED_CASES.read_text(encoding="utf-8"))


@pytest.mark.parametrize(
    ("spec", "error"),
    [
        pytest.param(case["spec"], case["error"], id=case["name"])
        for case in _GENERATED["invalid"]
    ],
)
def test_generated_invalid_cases_are_rejected(spec: object, error: str) -> None:
    _assert_rejected(spec, error)


@pytest.mark.parametrize(
    "spec",
    [pytest.param(case["spec"], id=case["name"]) for case in _GENERATED["valid"]],
)
def test_generated_valid_cases_are_accepted(spec: object) -> None:
    validate_normalizer(spec)


def test_generated_cases_match_the_checked_in_fixture() -> None:
    # The fixture is the cross-stack contract: if this drifts, regenerate it
    # and re-run both stacks. Never edit the JSON by hand.
    assert _GENERATED == _generate(), (
        "the generated normalizer cases drifted from their source; rerun: "
        "PYTHONPATH=. uv run python test/python/_config_schema/normalizer_cases_gen.py --write"
    )


def test_object_keys_stay_open_but_read_own_properties() -> None:
    # `$object` keys are provider field names, so the set stays open; the
    # prototype names are the only rejection. Reading is own-property only
    # (the TS runtime asserts that half in normalizer.test.ts).
    validate_normalizer(
        {
            "suggest": {
                "$object": {
                    "toString": {"$get": "$.toString"},
                    "hasOwnProperty": {"$get": "$.hasOwnProperty"},
                    "valueOf": {"$get": "$.valueOf"},
                    "__defineGetter__": {"$get": "$.__defineGetter__"},
                }
            }
        }
    )
