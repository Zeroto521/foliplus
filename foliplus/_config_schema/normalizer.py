"""Closed-schema validator for the declarative geocode normalizer DSL.

A custom geocode provider maps raw API responses to foliplus' shape with
data, not code: one JSON-serialisable expression tree per slot, built only
from JSON literals and the fixed ``$op`` set. The JavaScript evaluator is
``foliplus/js/core/geocode/normalizer.ts``; this module is the Python source
gate, run by ``SearchControl(provider={...})`` before CONFIG is serialized.
Both sides use the same limits and rejection rules, pinned by the shared
cases in ``test/data/core/geocode/normalizer_cases.json``.

A spec is a mapping with optional ``suggest``, ``search`` and ``reverse``
keys. Each slot is one expression; a bare string slot is rejected as legacy
JavaScript source. Expression objects carry exactly one ``$op`` key:

``$get``       read an own-property path (``$.a.b[0]``) from the response
``$index``     ``[expression, non-negative integer]`` into an array
``$first``     first element of an array, else ``undefined``
``$last``      last element of an array, else ``undefined``
``$map``       ``{from, to}`` map an array through an expression
``$coalesce``  first non-nullish value of a list of expressions
``$default``   ``[expression, fallback]`` for nullish values
``$concat``    concatenate the string forms of a list of expressions
``$toString``  primitive to string (objects answer ``undefined``)
``$toNumber``  finite number or numeric string to number, else ``undefined``
``$object``    build a plain object from ``{key: expression}`` entries
``$array``     build an array from a list of expressions
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from typing import Any, NoReturn, TypedDict

MAX_NODES = 256
MAX_DEPTH = 32
MAX_PATH_LENGTH = 512
SLOTS = ("suggest", "search", "reverse")
FORBIDDEN_KEYS = frozenset(("__proto__", "constructor", "prototype"))

# What one expression may be: JSON literals or a single-key ``$op`` mapping.
NormalizerExpr = str | int | float | bool | None | Sequence[Any] | Mapping[str, Any]
# A slot root cannot be a bare string: that shape is legacy arrow source.
NormalizerSlot = int | float | bool | None | Sequence[Any] | Mapping[str, Any]


class NormalizerSpec(TypedDict, total=False):
    """Declarative response normalizers a custom provider may declare."""

    suggest: NormalizerSlot
    search: NormalizerSlot
    reverse: NormalizerSlot


class _Validator:
    """One validation walk; ``nodes`` is shared by all slots of one spec."""

    def __init__(self, provider_id: str | None) -> None:
        self.provider_id = provider_id
        self.nodes = 0

    def fail(self, path: str, message: str) -> NoReturn:
        if self.provider_id is not None:
            raise ValueError(
                f"[foliplus] invalid normalizer spec for provider "
                f'"{self.provider_id}": {path}: {message}'
            )
        raise ValueError(f"[foliplus] invalid normalizer at {path}: {message}")

    def reject_source(self, path: str) -> NoReturn:
        if self.provider_id is not None:
            raise ValueError(
                f"[foliplus] invalid normalizer spec for provider "
                f'"{self.provider_id}": {path} must be a declarative '
                "expression, not source"
            )
        raise ValueError(
            f"[foliplus] invalid normalizer at {path}: must be a declarative "
            "expression, not source"
        )

    def spec(self, spec: object) -> None:
        if not isinstance(spec, Mapping):
            self.fail("normalize", "expected an object")
        for key in spec:
            if key in FORBIDDEN_KEYS:
                self.fail("normalize", f'forbidden key "{key}"')
            if key not in SLOTS:
                self.fail(f"normalize.{key}", f'unknown normalizer slot "{key}"')
        for slot in SLOTS:
            if slot not in spec:
                continue
            value = spec[slot]
            path = f"normalize.{slot}"
            if isinstance(value, str):
                self.reject_source(path)
            self.expr(value, path, 0)

    def path(self, raw: object, at: str) -> None:
        if not isinstance(raw, str) or not raw.startswith("$"):
            self.fail(at, '$get path must be a string starting with "$"')
        if len(raw) > MAX_PATH_LENGTH:
            self.fail(at, f"$get path is longer than {MAX_PATH_LENGTH}")
        i = 1
        while i < len(raw):
            ch = raw[i]
            if ch == ".":
                end = i + 1
                while end < len(raw) and raw[end] not in ".[":
                    end += 1
                key = raw[i + 1 : end]
                if key == "":
                    self.fail(at, "empty path segment")
                if key in FORBIDDEN_KEYS:
                    self.fail(at, f'forbidden path segment "{key}"')
                i = end
            elif ch == "[":
                close = raw.find("]", i)
                if close < 0:
                    self.fail(at, "unclosed index in path")
                index = raw[i + 1 : close]
                if not (index.isascii() and index.isdigit()):
                    self.fail(
                        at, f'index must be a non-negative integer, got "{index}"'
                    )
                i = close + 1
            else:
                self.fail(at, f'unexpected "{ch}" in path')

    def operand_list(self, arg: object, at: str, message: str) -> list[Any]:
        if not isinstance(arg, list):
            self.fail(at, message)
        return arg

    def expr(self, expr: object, at: str, depth: int) -> None:
        if depth > MAX_DEPTH:
            self.fail(at, f"expression is deeper than {MAX_DEPTH}")
        self.nodes += 1
        if self.nodes > MAX_NODES:
            self.fail(at, f"expression has more than {MAX_NODES} nodes")
        if expr is None or isinstance(expr, (bool, str)):
            return
        if isinstance(expr, (int, float)):
            try:
                finite = math.isfinite(float(expr))
            except OverflowError:
                finite = False
            if not finite:
                self.fail(at, "numbers must be finite")
            return
        if callable(expr):
            self.fail(at, "functions are not expressions")
        if isinstance(expr, (list, tuple)):
            self.fail(at, "bare arrays are not expressions; use $array")
        if not isinstance(expr, Mapping):
            self.fail(at, "unsupported expression value")
        keys = list(expr.keys())
        for key in keys:
            if key in FORBIDDEN_KEYS:
                self.fail(at, f'forbidden key "{key}"')
        if (
            len(keys) != 1
            or not isinstance(keys[0], str)
            or not keys[0].startswith("$")
        ):
            self.fail(at, "an expression object must have exactly one $op key")
        op = keys[0]
        arg = expr[op]
        child = depth + 1
        if op == "$get":
            self.path(arg, at)
        elif op == "$index":
            if not isinstance(arg, list) or len(arg) != 2:
                self.fail(at, "$index takes [expression, index]")
            index = arg[1]
            if isinstance(index, bool):
                valid_index = False
            elif isinstance(index, int):
                valid_index = index >= 0
            elif isinstance(index, float):
                valid_index = math.isfinite(index) and index.is_integer() and index >= 0
            else:
                valid_index = False
            if not valid_index:
                self.fail(at, "$index index must be a non-negative integer")
            self.expr(arg[0], f"{at}.0", child)
        elif op in ("$first", "$last", "$toString", "$toNumber"):
            self.expr(arg, at, child)
        elif op == "$map":
            if not isinstance(arg, Mapping):
                self.fail(at, "$map takes { from, to }")
            if len(arg) != 2 or "from" not in arg or "to" not in arg:
                self.fail(at, "$map takes exactly { from, to }")
            self.expr(arg["from"], f"{at}.0", child)
            self.expr(arg["to"], f"{at}.1", child)
        elif op in ("$coalesce", "$concat", "$array"):
            parts = self.operand_list(arg, at, f"{op} takes an array")
            for i, part in enumerate(parts):
                self.expr(part, f"{at}.{i}", child)
        elif op == "$default":
            if not isinstance(arg, list) or len(arg) != 2:
                self.fail(at, "$default takes [expression, fallback]")
            self.expr(arg[0], f"{at}.0", child)
            self.expr(arg[1], f"{at}.1", child)
        elif op == "$object":
            if not isinstance(arg, Mapping):
                self.fail(at, "$object takes an object of expressions")
            for key, value in arg.items():
                if key in FORBIDDEN_KEYS:
                    self.fail(at, f'forbidden key "{key}"')
                self.expr(value, at, child)
        else:
            self.fail(at, f'unknown $op "{op}"')


def validate_normalizer(spec: object, *, provider_id: str | None = None) -> None:
    """Validate one declarative normalizer spec, raising ``ValueError``.

    Parameters
    ----------
    spec : object
        The ``normalize`` value from a custom provider dict.
    provider_id : str, optional
        The custom provider's ``id``, included in the error message when the
        provider is known.
    """
    _Validator(provider_id).spec(spec)
