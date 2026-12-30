"""``wire_key``: the one snake-to-camel mapping for the CONFIG wire surface."""

from __future__ import annotations

from foliplus._config_schema.wire import wire_key


def test_snake_case_becomes_camel_case() -> None:
    assert wire_key("border_color") == "borderColor"
    assert wire_key("is_collapsed_on_outside") == "isCollapsedOnOutside"
    assert wire_key("is_live_coords_shown") == "isLiveCoordsShown"
    assert wire_key("locale_tables") == "localeTables"
    assert wire_key("provider_config") == "providerConfig"
    assert wire_key("max_pixels") == "maxPixels"
    assert wire_key("num_classes") == "numClasses"
    assert wire_key("zoom_range") == "zoomRange"
    assert wire_key("export_format") == "exportFormat"
    assert wire_key("icon_prefix") == "iconPrefix"


def test_single_word_is_a_noop() -> None:
    assert wire_key("name") == "name"
    assert wire_key("position") == "position"
    assert wire_key("zoom") == "zoom"
    assert wire_key("role") == "role"


def test_pascal_case_is_a_noop() -> None:
    # A TS alias name is never a wire key; wire_key must pass it through so a
    # caller can apply it unconditionally.
    assert wire_key("LayerData") == "LayerData"
    assert wire_key("NumberStyle") == "NumberStyle"


def test_pascal_case_with_underscore_is_a_noop() -> None:
    # The no-underscore aliases above short-circuit on `"_" not in name`; this
    # one carries an underscore so it falls through to the `name[0].isupper()`
    # guard. A PascalCase name is a TS type alias, never a wire key, so it must
    # still pass through unchanged — the guard is what keeps wire_key safe to
    # apply to every key without a lookup table.
    assert wire_key("Layer_Data") == "Layer_Data"
    assert wire_key("Number_Style") == "Number_Style"


def test_empty_string_is_a_noop() -> None:
    assert wire_key("") == ""


def test_already_camel_is_a_noop() -> None:
    assert wire_key("borderColor") == "borderColor"


def test_applying_twice_is_idempotent() -> None:
    for name in ("border_color", "is_collapsed_on_outside", "name", "LayerData", ""):
        assert wire_key(wire_key(name)) == wire_key(name)
