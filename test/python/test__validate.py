"""Tests for foliplus._validate — the annotation-driven argument checks."""

from __future__ import annotations

import inspect
import json
from decimal import Decimal
from fractions import Fraction
from typing import Annotated, Literal

import pytest

import foliplus
from foliplus._validate import (
    Bound,
    _is_non_finite,
    bound_rule,
    choice_rule,
    describe,
    is_integer_like,
    native_number,
    optional,
    rule_for,
    rules_for,
    validate,
)

Zoom = Annotated[int, Bound(1, 18)]
Mode = Literal["coord", "addr"]


class _Indexable:
    """Integer-like object that is not an ``int`` (stands in for numpy scalars).

    numpy's integer scalars are not registered with :class:`numbers.Integral`, so
    they can only be recognized through the ``__index__`` protocol — exactly what
    this stand-in exercises without depending on numpy.
    """

    def __init__(self, value: int) -> None:
        self.value = value

    def __index__(self) -> int:
        return self.value

    def __eq__(self, other: object) -> bool:
        return self.value == other

    def __lt__(self, other: object) -> bool:
        return self.value < other

    def __gt__(self, other: object) -> bool:
        return self.value > other

    def __repr__(self) -> str:
        return f"_Indexable({self.value})"


class TestNonFinitePredicate:
    """The exact non-finite predicate that :meth:`Bound.contains` consults."""

    def test_a_signaling_decimal_nan_is_declined_rather_than_propagated(self):
        """``Decimal('sNaN')`` raises ``InvalidOperation`` when compared.

        The predicate cannot answer first: the comparison raises, so the verdict
        is the catch's - a declined question, not a "false" it earned.
        Declining rather than propagating is what keeps an exotic ``__ne__``
        from taking the page down.
        """
        assert _is_non_finite(Decimal("sNaN")) is False

    def test_a_non_scalar_real_leaves_the_verdict_to_the_comparisons(self):
        """An array's ``!=`` is ambiguous, so the predicate must not claim it."""
        numpy = pytest.importorskip("numpy")
        assert _is_non_finite(numpy.array([1.0, 2.0])) is False


class TestBound:
    """Bounds attached to an annotation."""

    def test_requires_at_least_one_end(self):
        with pytest.raises(ValueError, match="at least one of low/high"):
            Bound()

    def test_inclusive_ends_are_inclusive(self):
        bound = Bound(1, 18)
        assert bound.contains(1)
        assert bound.contains(18)
        assert not bound.contains(0)
        assert not bound.contains(19)

    def test_exclusive_low(self):
        bound = Bound(0, None, exclusive_low=True)
        assert not bound.contains(0)
        assert bound.contains(0.1)

    def test_exclusive_high(self):
        bound = Bound(None, 1, exclusive_high=True)
        assert not bound.contains(1)
        assert bound.contains(0.9)

    def test_open_ends(self):
        assert Bound(0, None).contains(10_000_000)
        assert Bound(None, 0).contains(-10_000_000)

    @pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf")])
    def test_non_finite_values_are_never_inside(self, value):
        """A non-finite number sits inside no bound, open ends included.

        ``nan`` compares ``False`` against every number, so a bound that only
        compared would report it as inside every range; an infinity is not a
        usable number even where the end that would reject it is open.
        """
        assert not Bound(1, 18).contains(value)
        assert not Bound(0.0, 1.0).contains(value)
        assert not Bound(0.0, None, exclusive_low=True).contains(value)
        assert not Bound(None, 0.0).contains(value)

    @pytest.mark.parametrize(
        ("bound", "value", "inside"),
        [
            (Bound(0.0, 1.0), 10**400, False),
            (Bound(0.0, 1.0), -(10**400), False),
            (Bound(0, None), 10**400, True),
            (Bound(None, 0), -(10**400), True),
            (Bound(0.0, 1.0), Fraction(10**400), False),
            (Bound(0, None), Fraction(10**400), True),
            (Bound(0.0, 1.0), Decimal("1e999999"), False),
            (Bound(0, None), Decimal("1e999999"), True),
            (Bound(None, 0), Decimal("-1e999999"), True),
        ],
    )
    def test_finite_values_beyond_float_are_compared_exactly(
        self, bound, value, inside
    ):
        """A huge finite number keeps its exact verdict instead of raising.

        ``math.isfinite`` cannot judge these: ``10**400`` and
        ``Fraction(10**400)`` overflow when converted to float, and a huge
        ``Decimal`` converts to ``inf``. They are finite, so the exact
        comparisons own the verdict — and nothing may leak an ``OverflowError``.
        """
        assert bound.contains(value) is inside

    @pytest.mark.parametrize(
        "value", [Decimal("NaN"), Decimal("Infinity"), Decimal("-Infinity")]
    )
    def test_decimal_non_finite_values_are_never_inside(self, value):
        """A ``Decimal`` non-finite is refused before any comparison runs."""
        assert not Bound(0.0, 1.0).contains(value)
        assert not Bound(0, None).contains(value)


class TestDescribe:
    """The noun phrase used in the error message."""

    def test_int_between(self):
        assert describe(int, Bound(1, 18)) == "an int between 1 and 18"

    def test_number_between(self):
        assert describe(float, Bound(0.0, 1.0)) == "a number between 0.0 and 1.0"

    def test_zero_exclusive_low_reads_as_positive(self):
        assert describe(float, Bound(0.0, None, exclusive_low=True)) == (
            "a positive number"
        )

    def test_non_zero_exclusive_low_keeps_the_operator(self):
        assert describe(int, Bound(1, None, exclusive_low=True)) == "an int > 1"

    def test_inclusive_low_keeps_the_operator(self):
        assert describe(int, Bound(0, None)) == "an int >= 0"

    def test_exclusive_high_keeps_the_operator(self):
        assert describe(int, Bound(None, 10, exclusive_high=True)) == "an int < 10"

    def test_inclusive_high_keeps_the_operator(self):
        assert describe(int, Bound(None, 10)) == "an int <= 10"


class TestIsIntegerLike:
    """Integer detection that numpy scalars survive."""

    def test_plain_int(self):
        assert is_integer_like(3)

    def test_bool_counts_as_int(self):
        assert is_integer_like(True)

    def test_index_protocol(self):
        assert is_integer_like(_Indexable(7))

    def test_float_is_rejected(self):
        assert not is_integer_like(3.5)
        assert not is_integer_like(3.0)

    def test_str_and_none_are_rejected(self):
        assert not is_integer_like("3")
        assert not is_integer_like(None)

    def test_numpy_integer(self):
        numpy = pytest.importorskip("numpy")
        assert is_integer_like(numpy.int64(7))
        assert not is_integer_like(numpy.float64(7.0))


class TestRules:
    """The compiled per-parameter checkers."""

    def test_choice_rule_accepts_a_member(self):
        choice_rule(("coord", "addr"))("mode", "addr")

    def test_choice_rule_rejects_an_outsider(self):
        with pytest.raises(
            ValueError, match=r"mode must be one of \('coord', 'addr'\)"
        ):
            choice_rule(("coord", "addr"))("mode", "invalid")

    def test_int_bound_rejects_a_float(self):
        with pytest.raises(ValueError, match="zoom must be an int between 1 and 18"):
            bound_rule(int, Bound(1, 18))("zoom", 6.5)

    def test_int_bound_accepts_an_indexable(self):
        bound_rule(int, Bound(1, 18))("zoom", _Indexable(15))

    def test_int_bound_rejects_an_indexable_out_of_range(self):
        with pytest.raises(ValueError, match="zoom must be an int between 1 and 18"):
            bound_rule(int, Bound(1, 18))("zoom", _Indexable(19))

    def test_number_bound_accepts_an_int(self):
        bound_rule(float, Bound(0.0, 1.0))("quality", 1)

    @pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf")])
    @pytest.mark.parametrize(
        ("base", "bound", "name"),
        [
            (float, Bound(0.0, 1.0), "quality"),
            (float, Bound(0.0, None, exclusive_low=True), "scale"),
            (float, Bound(0.0, None), "border_weight"),
            (float, Bound(None, 1.0), "label_ratio"),
            (int, Bound(1, 18), "zoom"),
        ],
    )
    def test_non_finite_values_fail_the_bound_rule(self, base, bound, name, value):
        """Every bound rule refuses nan/inf, whatever its ends.

        The int rows are the shield that already existed (``is_integer_like``);
        they stay here so that shield cannot be traded away for the finite check.
        """
        with pytest.raises(ValueError, match=f"{name} must be "):
            bound_rule(base, bound)(name, value)

    def test_finite_values_still_pass_the_bound_rule(self):
        bound_rule(float, Bound(0.0, 1.0))("quality", 0.92)
        bound_rule(float, Bound(0.0, None, exclusive_low=True))("scale", 2.0)
        bound_rule(float, Bound(0.0, None))("border_weight", 1.5)
        bound_rule(int, Bound(1, 18))("zoom", 15)

    @pytest.mark.parametrize(
        ("base", "bound", "name", "value"),
        [
            (float, Bound(0.0, 1.0), "quality", 10**400),
            (float, Bound(0.0, 1.0), "quality", Fraction(10**400)),
            (float, Bound(0.0, 1.0), "quality", Decimal("1e999999")),
            (int, Bound(2, 9), "num_classes", 10**400),
        ],
    )
    def test_huge_finite_values_fail_the_rule_with_a_value_error(
        self, base, bound, name, value
    ):
        """The rejection stays the ordinary ValueError, never an OverflowError."""
        with pytest.raises(ValueError, match=f"{name} must be "):
            bound_rule(base, bound)(name, value)

    @pytest.mark.parametrize("value", [10**400, Fraction(10**400), Decimal("1e999999")])
    def test_huge_finite_values_pass_an_open_float_bound(self, value):
        """An open end accepted these before: the exact comparison still does."""
        bound_rule(float, Bound(0.0, None, exclusive_low=True))("scale", value)

    def test_huge_int_passes_an_open_int_bound(self):
        """A ``Fraction``/``Decimal`` is not integer-like, so this row is an int."""
        bound_rule(int, Bound(0, None))("timeout", 10**400)

    def test_uncomparable_value_reports_a_value_error(self):
        """A bound cannot be compared with a str — that must not leak a TypeError."""
        with pytest.raises(
            ValueError, match="quality must be a number between 0.0 and 1.0"
        ):
            bound_rule(float, Bound(0.0, 1.0))("quality", "high")

    def test_none_reports_a_value_error(self):
        with pytest.raises(ValueError, match="quality must be a number"):
            bound_rule(float, Bound(0.0, 1.0))("quality", None)

    def test_optional_skips_none_but_checks_the_value(self):
        seen = []

        def spy(name: str, value: object) -> None:
            seen.append((name, value))

        rule = optional(spy)
        rule("zoom", None)
        rule("zoom", 15)
        assert seen == [("zoom", 15)]


class TestRuleFor:
    """Turning a single annotation into a checker."""

    def test_plain_types_are_not_enforced(self):
        assert rule_for(int) is None
        assert rule_for(str) is None
        assert rule_for(bool) is None
        assert rule_for(list[str]) is None

    def test_annotated_without_a_bound_is_not_enforced(self):
        assert rule_for(Annotated[int, "note"]) is None

    def test_literal_becomes_a_choice_rule(self):
        rule = rule_for(Mode)
        assert rule is not None
        rule("mode", "addr")
        with pytest.raises(ValueError, match="mode must be one of"):
            rule("mode", "invalid")

    def test_annotated_bound_becomes_a_range_rule(self):
        rule = rule_for(Zoom)
        assert rule is not None
        rule("zoom", 18)
        with pytest.raises(ValueError, match="zoom must be an int between 1 and 18"):
            rule("zoom", 19)

    def test_optional_bound_allows_none(self):
        rule = rule_for(Zoom | None)
        assert rule is not None
        rule("zoom", None)
        with pytest.raises(ValueError, match="zoom must be an int between 1 and 18"):
            rule("zoom", 0)

    def test_union_of_two_plain_types_is_not_enforced(self):
        assert rule_for(int | str) is None

    def test_union_with_two_constrained_arms_is_not_enforced(self):
        assert rule_for(Zoom | Mode) is None


class TestRulesFor:
    """Collecting the constrained parameters of a function."""

    def test_only_constrained_parameters_are_collected(self):
        def fn(
            *,
            zoom: Zoom = 15,
            mode: Mode = "coord",
            filename: str = "map",
            enabled: bool = True,
        ):
            return None

        assert [name for name, _ in rules_for(fn)] == ["zoom", "mode"]

    def test_return_annotation_is_ignored(self):
        def fn(*, zoom: Zoom = 15) -> Mode:
            return "coord"

        assert [name for name, _ in rules_for(fn)] == ["zoom"]


class TestValidate:
    """The decorator applied to a constructor."""

    def test_valid_arguments_pass_through(self):
        @validate
        def fn(*, zoom: Zoom = 15, mode: Mode = "coord") -> tuple[int, str]:
            return zoom, mode

        assert fn(zoom=3, mode="addr") == (3, "addr")

    def test_no_arguments_passes_through(self):
        @validate
        def fn(*, zoom: Zoom = 15) -> int:
            return zoom

        assert fn() == 15

    def test_out_of_range_argument_raises(self):
        @validate
        def fn(*, zoom: Zoom = 15) -> int:
            return zoom

        with pytest.raises(ValueError, match="zoom must be an int between 1 and 18"):
            fn(zoom=0)

    def test_defaults_are_never_revalidated(self):
        """Only the arguments actually passed are checked."""

        @validate
        def fn(*, zoom: Zoom = 99) -> int:
            return zoom

        assert fn() == 99

    def test_unconstrained_parameters_are_left_alone(self):
        @validate
        def fn(*, enabled: bool = True) -> bool:
            return enabled

        assert fn(enabled=0) == 0

    def test_positional_arguments_are_forwarded(self):
        @validate
        def fn(value: str, *, zoom: Zoom = 15) -> tuple[str, int]:
            return value, zoom

        assert fn("v", zoom=2) == ("v", 2)

    def test_name_and_signature_are_preserved(self):
        @validate
        def fn(*, zoom: Zoom = 15) -> int:
            return zoom

        assert fn.__name__ == "fn"
        assert inspect.signature(fn) == inspect.signature(fn.__wrapped__)


#: Every constructor parameter whose annotation carries a ``Bound``, paired with
#: a value of a type the rule accepts but ``json`` cannot write.
NON_NATIVE_CASES = [
    ("ExportControl", "quality", "fraction", (1, 2)),
    ("ExportControl", "quality", "np.float32", 0.5),
    ("ExportControl", "scale", "fraction", (3, 2)),
    ("ExportControl", "scale", "np.float32", 2.0),
    ("ExportControl", "timeout", "np.int64", 100),
    ("HeatmapControl", "border_weight", "np.float32", 2.0),
    ("HeatmapControl", "border_weight", "fraction", (3, 2)),
    ("HeatmapControl", "border_opacity", "fraction", (9, 10)),
    ("HeatmapControl", "fill_opacity", "np.float32", 0.7),
    ("HeatmapControl", "label_size", "np.int64", 11),
    ("HeatmapControl", "num_classes", "np.int64", 6),
    ("LocateControl", "zoom", "np.int64", 15),
    ("SearchControl", "zoom", "np.int64", 15),
]


def _accepted(kind: str, payload: object) -> object:
    """Build one value of a type the bound accepts but ``json`` cannot write."""
    if kind == "fraction":
        numerator, denominator = payload  # type: ignore[misc]
        return Fraction(numerator, denominator)
    numpy = pytest.importorskip("numpy")
    return getattr(numpy, kind.removeprefix("np."))(payload)


class TestJsonNativeValues:
    """An accepted value must also survive ``CONFIG`` serialization.

    ``json.dumps`` writes only the native types, so a numpy scalar or a
    ``Fraction`` that ``@validate`` let through used to fail later, inside the
    renderer, with a ``TypeError`` that never mentioned the parameter.
    """

    @pytest.mark.parametrize(
        ("owner", "name", "kind", "payload"),
        NON_NATIVE_CASES,
        ids=[f"{case[0]}.{case[1]}-{case[2]}" for case in NON_NATIVE_CASES],
    )
    def test_a_non_native_number_is_stored_native(self, owner, name, kind, payload):
        control = getattr(foliplus, owner)(**{name: _accepted(kind, payload)})
        stored = getattr(control, name)
        assert type(stored) is float or type(stored) is int
        # A Fraction becomes a float, so compare in float space: ``0.9`` is not
        # exactly ``Fraction(9, 10)`` and the conversion is documented as lossy.
        assert stored == float(_accepted(kind, payload))
        json.dumps(control._build_config())

    def test_the_decorator_normalizes_a_float_bound(self):
        @validate
        def fn(*, quality: Annotated[float, Bound(0.0, 1.0)] = 0.5) -> float:
            return quality

        assert type(fn(quality=Fraction(1, 2))) is float

    def test_the_decorator_normalizes_an_int_bound(self):
        @validate
        def fn(*, zoom: Zoom = 15) -> int:
            return zoom

        assert type(fn(zoom=_Indexable(15))) is int

    def test_a_bool_stays_a_bool(self):
        """``bool`` is a JSON literal of its own, so it is not rewritten."""

        @validate
        def fn(*, zoom: Zoom = 15) -> int:
            return zoom

        assert fn(zoom=True) is True

    def test_a_fraction_too_large_for_a_float_is_a_value_error(self):
        """A finite value ``float`` cannot carry is refused, never an overflow."""

        @validate
        def fn(
            *, scale: Annotated[float, Bound(0.0, None, exclusive_low=True)] = 1.0
        ) -> float:
            return scale

        with pytest.raises(ValueError, match="scale must be"):
            fn(scale=Fraction(10**400))

    def test_a_decimal_too_large_for_a_float_is_a_value_error(self):
        """``float(Decimal("1e400"))`` saturates to ``inf``; it must not store.

        ``border_weight`` has an open upper bound, so the exact check passes
        the finite ``Decimal`` — the refusal has to come from normalization,
        before ``inf`` can reach ``CONFIG`` as non-standard ``Infinity`` JSON.
        """
        with pytest.raises(
            ValueError, match="border_weight must be a finite number a float can carry"
        ):
            foliplus.HeatmapControl(border_weight=Decimal("1e400"))

    def test_a_negative_decimal_too_large_for_a_float_is_a_value_error(self):
        """The symmetric underflow-to-``-inf`` case on an open-low bound."""

        @validate
        def fn(*, offset: Annotated[float, Bound(None, 0.0)] = -1.0) -> float:
            return offset

        with pytest.raises(
            ValueError, match="offset must be a finite number a float can carry"
        ):
            fn(offset=Decimal("-1e400"))

    def test_a_huge_decimal_still_fails_a_closed_bound_exactly(self):
        """A closed bound keeps its exact verdict ahead of normalization."""
        with pytest.raises(
            ValueError, match=r"quality must be a number between 0\.0 and 1\.0"
        ):
            foliplus.ExportControl(quality=Decimal("1e400"))

    def test_a_huge_native_int_stays_accepted_and_serializable(self):
        """Native values bypass conversion, so ``10**400`` keeps working."""
        control = foliplus.HeatmapControl(border_weight=10**400)
        assert control.border_weight == 10**400
        assert type(control.border_weight) is int
        assert "Infinity" not in json.dumps(control._build_config())

    def test_an_integer_like_value_whose_int_leaks_reports_the_parameter(self):
        """A value ``__index__`` accepts but ``int()`` cannot carry (a custom
        ``__int__`` raising beside a working ``__index__``, the numpy-array
        anomaly) must report the parameter instead of leaking the raw
        conversion exception from ``native_number``'s int branch."""

        class _IntLeaks:
            def __index__(self) -> int:
                return 7

            def __int__(self) -> int:
                raise ValueError("cannot convert to int")

        with pytest.raises(ValueError, match="scale must be an integer"):
            native_number("scale", _IntLeaks(), int)

    def test_a_finite_decimal_is_still_normalized(self):
        """A ``Decimal`` a float can carry converts as before."""
        control = foliplus.HeatmapControl(border_weight=Decimal("2.5"))
        assert control.border_weight == 2.5
        assert type(control.border_weight) is float
        json.dumps(control._build_config())
