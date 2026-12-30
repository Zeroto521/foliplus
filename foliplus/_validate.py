"""Annotation-driven keyword validation for foliplus controls.

A control declares what it accepts **in its own type annotations**, so there is
no second table to keep in sync with the signature:

* ``Literal[...]`` — the value must be one of the literal's options
  (``position``, ``mode``, ``method``, ``agg``, ``export_format``,
  ``label_format``).
* ``Annotated[T, Bound(...)]`` — the value must be a real number inside the
  bounds (``zoom``, ``num_classes``, ``quality``, ``opacity``, ``scale``, ...).
  A non-finite number (``nan``, ``inf``, ``-inf``) is never inside a bound.
* ``T | None`` — ``None`` is always accepted, ``T`` is validated otherwise.

Only those two explicit forms are enforced. Plain annotations such as ``bool``,
``str`` or ``list[str]`` are left alone, so callers that legitimately pass ``0``
for a flag or a non-``str`` value keep working.

Integer bounds accept any integer-like value — ``int``, ``bool`` and numpy's
integer scalars — through the ``__index__`` protocol rather than
``isinstance(x, numbers.Integral)``, which is ``False`` for ``np.int64``. Float
bounds accept anything the bound can be compared against, so numpy floats and
``fractions.Fraction`` pass as well. An accepted value is then normalized to a
JSON-native number (:func:`native_number`), because ``CONFIG`` is serialized
with ``json.dumps``, which writes neither ``Fraction`` nor a numpy scalar.

Validation is opt-in per constructor through :func:`validate`::

    @validate
    def __init__(self, *, zoom: Zoom = 15, ...):
        ...

The error wording is deliberately stable — ``"{name} must be ..."`` — because the
Python test suite asserts on it.
"""

from __future__ import annotations

import math
import operator
from collections.abc import Callable
from dataclasses import dataclass
from functools import wraps
from types import NoneType, UnionType
from typing import (
    Annotated,
    Any,
    Literal,
    ParamSpec,
    TypeVar,
    Union,
    cast,
    get_args,
    get_origin,
    get_type_hints,
)

from ._typing import Bound as Bound
from ._typing import _is_non_finite as _is_non_finite
from ._typing import describe as describe

P = ParamSpec("P")
R = TypeVar("R")


#: A compiled check, plus the number type a passing value is normalized to.
@dataclass(frozen=True)
class Rule:
    """One check and the native type it normalizes to."""

    check: Callable[[str, Any], None]
    base: Any = None

    def __call__(self, name: str, value: Any) -> None:
        self.check(name, value)


def choice_rule(options: tuple[Any, ...]) -> Rule:
    """Build a checker that only accepts ``options``."""

    def check(name: str, value: Any) -> None:
        if value not in options:
            raise ValueError(f"{name} must be one of {options}, got {value!r}")

    return Rule(check)


def is_integer_like(value: Any) -> bool:
    """Whether ``value`` is an integer, numpy scalars included.

    ``isinstance(x, numbers.Integral)`` is ``False`` for ``np.int64``, so the
    ``__index__`` protocol is used instead: it accepts ``int``, ``bool`` and every
    numpy integer scalar while rejecting floats, strings and ``None``.

    Parameters
    ----------
    value : Any
        The value to test.

    Returns
    -------
    bool
        ``True`` when the value can be used as an integer index.
    """
    try:
        operator.index(value)
    except TypeError:
        return False
    return True


def bound_rule(base: Any, bound: Bound) -> Rule:
    """Build a checker that only accepts numbers inside ``bound``.

    For an ``int`` base the value must additionally be integer-like; for a
    ``float`` base any finite real number is accepted — ``nan`` and the
    infinities are refused by :meth:`Bound.contains`, while a finite value
    beyond the float range is still judged by its exact comparison. A value the
    bound cannot be compared against (a string, ``None``, ...) is reported as a
    ``ValueError`` rather than leaking the underlying ``TypeError``.
    """
    phrase = describe(base, bound)
    needs_int = base is not float

    def check(name: str, value: Any) -> None:
        failed = needs_int and not is_integer_like(value)
        if not failed:
            try:
                failed = not bound.contains(value)
            except TypeError:
                failed = True
        if failed:
            raise ValueError(f"{name} must be {phrase}, got {value!r}")

    return Rule(check, base)


def optional(rule: Rule) -> Rule:
    """Wrap ``rule`` so that an explicit ``None`` always passes.

    Any callable is accepted, not only a :class:`Rule`: a plain ``rule(name,
    value)`` check has nothing to normalize, so its base stays ``None``.
    """

    def check(name: str, value: Any) -> None:
        if value is not None:
            rule(name, value)

    return Rule(check, getattr(rule, "base", None))


def rule_for(hint: Any) -> Rule | None:
    """Compile one annotation into a checker, or ``None`` when unconstrained.

    Parameters
    ----------
    hint : Any
        A resolved type annotation, with ``Annotated`` extras kept.

    Returns
    -------
    Rule or None
        The checker for a ``Literal`` or bounded annotation; ``None`` for
        anything else (plain types are not enforced).
    """
    origin = get_origin(hint)
    if origin is Annotated:
        base, *metadata = get_args(hint)
        for item in metadata:
            if isinstance(item, Bound):
                return bound_rule(base, item)
        # Metadata that is not a bound (e.g. a FieldSpec) says nothing about
        # runtime checking, so the base type is enforced as written.
        return rule_for(base)
    if origin is Literal:
        return choice_rule(get_args(hint))
    if origin is Union or origin is UnionType:
        branches = get_args(hint)
        values = [branch for branch in branches if branch is not NoneType]
        if len(values) != 1:
            return None
        inner = rule_for(values[0])
        if inner is None:
            return None
        return optional(inner) if len(values) != len(branches) else inner
    return None


def rules_for(fn: Callable[..., Any]) -> tuple[tuple[str, Rule], ...]:
    """Compile every constrained parameter of ``fn`` into a rule.

    Parameters
    ----------
    fn : Callable
        The function whose annotations should be read.

    Returns
    -------
    tuple of (str, Rule)
        One entry per parameter that carries a ``Literal`` or ``Bound``.
    """
    rules = []
    for name, hint in get_type_hints(fn, include_extras=True).items():
        if name == "return":
            continue
        rule = rule_for(hint)
        if rule is not None:
            rules.append((name, rule))
    return tuple(rules)


def native_number(name: str, value: Any, base: Any) -> Any:
    """Return ``value`` as a JSON-native ``int`` / ``float``.

    ``json.dumps`` writes only the native types, so a numpy scalar or a
    ``Fraction`` the rule accepted would otherwise fail inside the renderer.
    Only a *non-native* type is converted: ``bool`` and a plain ``int``/``float``
    are already native and are left alone (``border_weight=10**400`` keeps
    working). A ``Fraction`` is lossy when it is not dyadic, and one ``float``
    cannot carry is the usual ``ValueError``, not an ``OverflowError``. A
    ``Decimal`` too large for a float saturates to ``inf`` instead of raising,
    so the converted result is re-checked for finiteness before it is stored.

    Parameters
    ----------
    name : str
        The public keyword name, used in the error message.
    value : Any
        The value the rule accepted.
    base : Any
        ``int`` or ``float`` for a bounded parameter, ``None`` otherwise.

    Returns
    -------
    Any
        ``value`` when it is already native, otherwise its native form.
    """
    if base is None or value is None:
        return value
    if type(value) in (int, float, bool):
        # Already a JSON-native number: CONFIG can carry it unchanged.
        return value
    if base is int:
        # The bound accepted an integer-like value (is_integer_like consulted
        # __index__), but int(value) may still raise: an object whose __int__
        # is broken beside a working __index__ leaks the conversion anomaly
        # (numpy-array-like), and __index__ itself can reject a value a later
        # Python version stops accepting. Report the parameter the same way the
        # float branch does instead of leaking the raw exception.
        try:
            return int(value)
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError(f"{name} must be an integer, got {value!r}") from exc
    try:
        result = float(value)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(
            f"{name} must be a finite number a float can carry, got {value!r}"
        ) from exc
    if not math.isfinite(result):
        # ``float(Decimal("1e400"))`` saturates to ``inf`` instead of raising,
        # so an exact bound check that passed the finite Decimal would store a
        # non-finite CONFIG value (``json.dumps`` writes it as ``Infinity``).
        raise ValueError(
            f"{name} must be a finite number a float can carry, got {value!r}"
        )
    return result


def validate(fn: Callable[P, R]) -> Callable[P, R]:
    """Enforce the annotated choices and bounds of a constructor.

    Compiles the rules once, at decoration time, then checks the keyword
    arguments actually passed. Parameters that are not supplied fall back to
    their defaults and are not re-checked.

    A bounded argument that passes is then normalized to a JSON-native number
    (see :func:`native_number`), so the constructor stores a value ``CONFIG``
    can serialize rather than a numpy scalar or a ``Fraction``.

    Parameters
    ----------
    fn : Callable
        A constructor whose configuration parameters are keyword-only.

    Returns
    -------
    Callable
        ``fn`` wrapped with validation; ``functools.wraps`` keeps the original
        signature for type checkers and documentation tools.
    """
    rules = rules_for(fn)

    @wraps(fn)
    def wrapper(*args: P.args, **kwargs: P.kwargs) -> R:
        values = cast("dict[str, Any]", kwargs)
        for name, rule in rules:
            if name in values:
                rule(name, values[name])
                values[name] = native_number(name, values[name], rule.base)
        return fn(*args, **kwargs)

    return wrapper
