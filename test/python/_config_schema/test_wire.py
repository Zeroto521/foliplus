"""``wire_key``: the one snake-to-camel mapping for the CONFIG wire surface."""

from __future__ import annotations

from foliplus._config_schema.wire import wire_key


def test_snake_case_becomes_camel_case() -> None:
    assert wire_key("border_color") == "borderColor"
    assert wire_key("collapse_on_outside") == "collapseOnOutside"
    assert wire_key("show_live_coords") == "showLiveCoords"
    assert wire_key("locale_tables") == "localeTables"
    assert wire_key("nested_labels") == "nestedLabels"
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
    assert wire_key("NestedLabels") == "NestedLabels"


def test_empty_string_is_a_noop() -> None:
    assert wire_key("") == ""


def test_already_camel_is_a_noop() -> None:
    assert wire_key("borderColor") == "borderColor"


def test_applying_twice_is_idempotent() -> None:
    for name in ("border_color", "collapse_on_outside", "name", "LayerData", ""):
        assert wire_key(wire_key(name)) == wire_key(name)
