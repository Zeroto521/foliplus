"""Tests for the label declaration (foliplus._declaration.label)."""

from __future__ import annotations

import math
import warnings

import pytest

from foliplus._declaration import NUMBER_FORMATS, normalize_label


class TestNormalizeLabel:
    """The per-layer label block: value validation and warning."""

    def test_absent_is_none_without_a_warning(self) -> None:
        # An error filter asserts "no warning" directly: any warning (not just a
        # UserWarning some code decided to record) fails at the call site.
        with warnings.catch_warnings():
            warnings.simplefilter("error")
            assert normalize_label(None, owner="Owner") is None

    def test_a_non_mapping_is_rejected_with_a_warning(self) -> None:
        with pytest.warns(UserWarning, match="expected a mapping"):
            assert normalize_label("name", owner="Owner") is None

    def test_a_full_block_is_normalized_to_its_partial_record(self) -> None:
        assert normalize_label(
            {
                "field": "name",
                "format": "comma",
                "color": "#0F0",
                "size": 24,
                "is_collision_avoided": False,
                "is_shown": False,
            },
            owner="Owner",
        ) == {
            "field": "name",
            "format": "comma",
            "color": "#00ff00",
            "size": 24,
            "is_collision_avoided": False,
            "is_shown": False,
        }

    def test_a_field_is_stripped_and_turns_the_labels_on(self) -> None:
        record = normalize_label({"field": "  name  "}, owner="Owner")
        assert record == {"field": "name", "is_shown": True}

    def test_a_field_is_trimmed_with_the_shared_whitespace_set(self) -> None:
        # U+FEFF is whitespace to JS but not to str.strip(): only the shared
        # set keeps the emptiness check and the stored value on one spelling.
        record = normalize_label({"field": "\ufeffname\ufeff"}, owner="Owner")
        assert record == {"field": "name", "is_shown": True}

    def test_an_explicit_show_false_survives_a_declared_field(self) -> None:
        record = normalize_label({"field": "name", "is_shown": False}, owner="Owner")
        assert record == {"field": "name", "is_shown": False}

    def test_show_without_a_field_is_carried(self) -> None:
        assert normalize_label({"is_shown": True}, owner="Owner") == {"is_shown": True}

    def test_a_non_string_field_warns_and_drops_only_that_key(self) -> None:
        with pytest.warns(UserWarning, match="with a field 1200"):
            record = normalize_label({"field": 1200, "format": "comma"}, owner="Owner")
        assert record == {"format": "comma"}

    def test_a_blank_field_warns(self) -> None:
        with pytest.warns(UserWarning, match="empty or whitespace-only field"):
            assert normalize_label({"field": "   "}, owner="Owner") is None

    def test_every_declared_format_is_accepted(self) -> None:
        for fmt in NUMBER_FORMATS:
            assert (
                normalize_label({"field": "name", "format": fmt}, owner="Owner")[
                    "format"
                ]
                == fmt
            )

    def test_an_unknown_format_warns(self) -> None:
        with pytest.warns(UserWarning, match="with a format 'thousands'"):
            record = normalize_label(
                {"field": "name", "format": "thousands"}, owner="Owner"
            )
        assert "format" not in record

    def test_a_non_string_format_warns(self) -> None:
        with pytest.warns(UserWarning, match="with a format 3"):
            assert normalize_label({"field": "name", "format": 3}, owner="Owner") == {
                "field": "name",
                "is_shown": True,
            }

    def test_a_three_digit_hex_is_expanded_and_lowered(self) -> None:
        assert normalize_label({"color": "#ABC"}, owner="Owner") == {"color": "#aabbcc"}

    def test_a_non_hex_color_warns(self) -> None:
        with pytest.warns(UserWarning, match="expected a CSS hex"):
            assert normalize_label({"color": "green"}, owner="Owner") is None

    def test_an_explicit_none_color_warns(self) -> None:
        with pytest.warns(UserWarning, match="with a color None"):
            assert normalize_label({"color": None}, owner="Owner") is None

    def test_the_size_bounds_are_inclusive(self) -> None:
        assert normalize_label({"size": 6}, owner="Owner") == {"size": 6}
        assert normalize_label({"size": 32}, owner="Owner") == {"size": 32}

    def test_an_out_of_range_size_warns_and_is_clamped(self) -> None:
        with pytest.warns(UserWarning, match="clamped to 32"):
            assert normalize_label({"size": 99}, owner="Owner") == {"size": 32}
        with pytest.warns(UserWarning, match="clamped to 6"):
            assert normalize_label({"size": 1}, owner="Owner") == {"size": 6}

    @pytest.mark.parametrize(
        ("raw", "expected"),
        [
            (5.5, 6),  # a fraction below the min bound clamps up, not down
            (32.5, 32),  # a fraction above the max bound clamps down
            (12.5, 12.5),  # an in-range fraction keeps its fraction
            (-3.5, 6),  # a negative lands on the min bound, not on 0
            (6.4, 6.4),  # a value just above the min keeps its fraction
        ],
    )
    def test_a_fractional_size_clamps_on_the_shared_bounds(
        self, raw: float, expected: float
    ) -> None:
        if raw == expected:
            # In range: the value is kept as written and no clamp warning fires.
            # The error filter makes that a direct assertion, not a list compare.
            with warnings.catch_warnings():
                warnings.simplefilter("error")
                assert normalize_label({"size": raw}, owner="Owner") == {
                    "size": expected
                }
        else:
            with pytest.warns(UserWarning, match=f"clamped to {expected:g}"):
                assert normalize_label({"size": raw}, owner="Owner") == {
                    "size": expected
                }

    def test_a_non_numeric_size_warns(self) -> None:
        with pytest.warns(UserWarning, match="with a size '12'"):
            assert normalize_label({"size": "12"}, owner="Owner") is None

    def test_a_bool_size_warns(self) -> None:
        with pytest.warns(UserWarning, match="with a size True"):
            assert normalize_label({"size": True}, owner="Owner") is None

    def test_a_non_finite_size_is_rejected_before_the_clamp(self) -> None:
        # NaN and +/-Infinity are not clamped into the bounds: there is no
        # sensible clamp target for them, so the declaration drops the size.
        for bad in (math.nan, math.inf, -math.inf):
            with pytest.warns(UserWarning, match="with a size"):
                assert normalize_label({"size": bad}, owner="Owner") is None

    def test_collide_and_show_require_bools(self) -> None:
        with pytest.warns(UserWarning, match="with a is_collision_avoided 'yes'"):
            assert normalize_label(
                {"field": "name", "is_collision_avoided": "yes"}, owner="Owner"
            ) == {"field": "name", "is_shown": True}
        with pytest.warns(UserWarning, match="with a is_shown 'yes'"):
            assert normalize_label(
                {"field": "name", "is_shown": "yes"}, owner="Owner"
            ) == {
                "field": "name",
                "is_shown": True,
            }

    def test_an_unknown_key_warns_and_the_siblings_still_apply(self) -> None:
        with pytest.warns(UserWarning, match="unknown key 'fields'"):
            record = normalize_label({"field": "name", "fields": "typo"}, owner="Owner")
        assert record == {"field": "name", "is_shown": True}

    def test_a_block_with_nothing_usable_is_none(self) -> None:
        with pytest.warns(UserWarning):
            assert normalize_label({"format": "thousands"}, owner="Owner") is None

    def test_a_mixed_key_payload_warns_instead_of_raising(self) -> None:
        with pytest.warns(UserWarning, match="unknown key 1"):
            assert normalize_label({1: "x"}, owner="Owner") is None

    def test_the_subject_and_source_are_in_the_warning(self) -> None:
        with pytest.warns(UserWarning, match="layer Rivers"):
            normalize_label(
                {"format": "thousands"},
                owner="LayerControl",
                subject="layer Rivers",
                source="foliplus['label']",
            )
