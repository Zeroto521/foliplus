"""Constraint types shared by more than one control.

``Bound`` and its non-finite predicate live here because the aliases below are
built from them; the module that applies the checks re-exports both.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Annotated, Any, Literal

#: Noun phrases per annotated base type, used to build the error message.
NOUNS: dict[Any, tuple[str, str]] = {
    int: ("an int", "int"),
    float: ("a number", "number"),
}

# ``ControlPosition`` is a ``Literal`` union whose TS type is Leaflet's
# ``ControlPosition`` — the Python name and the TS name are the same so the
# schema reflector maps them without an alias-metadata entry. It stays a
# bare Literal: wrapping it in ``Annotated`` would change what
# ``ControlPosition.__args__`` exposes (a public contract) and drop the
# runtime check ``@validate`` reads from a ``Literal``. The schema tag
# therefore lives in ``_config_schema.COMMON_SCHEMA`` next to the other shared
# fields, where it belongs — the alias-metadata channel is for aliases
# that are private to one control module.
ControlPosition = Literal["topleft", "topright", "bottomleft", "bottomright"]


def _is_non_finite(value: Any) -> bool:
    """Whether ``value`` is definitely NaN or an infinity.

    Decided by exact equality - ``value != value`` for NaN, and equality against
    :data:`math.inf` / ``-math.inf`` - rather than :func:`math.isfinite`, because
    converting an exact number to ``float`` cannot answer the question:
    ``10**400`` and ``Fraction(10**400)`` raise ``OverflowError`` and a huge
    ``Decimal`` silently becomes ``inf``, so ``math.isfinite`` would either leak
    that exception or misjudge a finite value as infinite. ``math.inf`` is only a
    constant to compare against, so no conversion happens here.

    A value these tests cannot answer (a string, ``None``, a complex) is not
    called non-finite here: the caller's comparisons own its verdict, and
    :func:`bound_rule` turns their ``TypeError`` into a failed check.
    """
    try:
        if value != value:
            return True
        return bool(value == math.inf or value == -math.inf)
    except (TypeError, ValueError, ArithmeticError):
        return False


@dataclass(frozen=True)
class Bound:
    """Numeric bounds attached to an annotation via ``Annotated``.

    At least one end must be given; ``None`` leaves that end open. Attached as
    ``Annotated[float, Bound(0.0, 1.0)]`` (inclusive) or
    ``Annotated[float, Bound(0.0, None, exclusive_low=True)]`` (strictly positive).

    Parameters
    ----------
    low : int or float, optional
        Lower bound; ``None`` leaves the range unbounded below.

    high : int or float, optional
        Upper bound; ``None`` leaves the range unbounded above.

    exclusive_low : bool, default False
        Compare with ``>`` instead of ``>=``.

    exclusive_high : bool, default False
        Compare with ``<`` instead of ``<=``.
    """

    low: int | float | None = None
    high: int | float | None = None
    exclusive_low: bool = False
    exclusive_high: bool = False

    def __post_init__(self) -> None:
        if self.low is None and self.high is None:
            raise ValueError("Bound needs at least one of low/high")

    def contains(self, value: Any) -> bool:
        """Whether ``value`` sits inside the bounds.

        A non-finite number is never inside a bound: ``nan`` compares ``False``
        against every number, so a comparison-only test reports it as inside
        every range, and an infinity is not a usable number even where the end
        that would reject it is left open. Non-finiteness is decided exactly
        (see :func:`_is_non_finite`), so a finite number beyond the float range
        keeps its exact verdict instead of overflowing. A value that is not a
        number at all (a string, ``None``) reaches the comparisons below
        unchanged, and :func:`bound_rule` turns their ``TypeError`` into a
        failed check.

        Parameters
        ----------
        value : int or float
            The number to test.

        Returns
        -------
        bool
            ``True`` when the value satisfies both configured ends.
        """
        if _is_non_finite(value):
            return False
        if self.low is not None and (
            value < self.low or (self.exclusive_low and value == self.low)
        ):
            return False
        if self.high is not None and (
            value > self.high or (self.exclusive_high and value == self.high)
        ):
            return False
        return True


def describe(base: Any, bound: Bound) -> str:
    """Render ``bound`` as the noun phrase used in the error message.

    Parameters
    ----------
    base : type
        The annotated base type (``int`` or ``float``), which picks the noun.

    bound : Bound
        The bounds to describe.

    Returns
    -------
    str
        e.g. ``"an int between 1 and 18"``, ``"a positive number"``.
    """
    article, noun = NOUNS[float] if base is float else NOUNS[int]
    if bound.low is not None and bound.high is not None:
        return f"{article} between {bound.low} and {bound.high}"
    if bound.low is not None:
        if bound.low == 0 and bound.exclusive_low:
            return f"a positive {noun}"
        operator = ">" if bound.exclusive_low else ">="
        return f"{article} {operator} {bound.low}"
    operator = "<" if bound.exclusive_high else "<="
    return f"{article} {operator} {bound.high}"


# Constrained numbers shared by more than one control. The base type stays plain
# ``int`` / ``float`` so editors and docs read normally; ``Bound`` adds the runtime
# check picked up by ``@validate`` (see ``foliplus/_validate.py``). A bound used by
# a single control is written inline at that parameter instead of living here.
# ``Bound`` is a dataclass instantiated at import time, so these aliases must
# follow the ``Bound`` class they build on.
Zoom = Annotated[int, Bound(1, 18)]
PositiveInt = Annotated[int, Bound(0, None, exclusive_low=True)]
# A 0..1 float interval (border_opacity / fill_opacity / quality). Named
# UnitInterval so it does not shadow the stdlib ``fractions.Fraction``.
UnitInterval = Annotated[float, Bound(0.0, 1.0)]
