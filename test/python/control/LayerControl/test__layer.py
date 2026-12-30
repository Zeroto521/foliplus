"""The layer-side declaration namespace: ``foliplus={...}`` on a layer.

A layer declares its own defaults rather than the control: the dict is a folium
passthrough onto layer.options, and each key is read by whichever side owns it.
``zoom_range``, ``folder`` and ``label`` are normalised by Python into CONF so each
policy reads one fact; the remaining keys stay a JS-side namespace the panel
reads off the layer. These tests assert the shipped payload, the layer channel
that carries it, and the warnings a misspelled or malformed declaration
produces; the policy itself is covered by the JS projection tests.

That documented channel is also what pins the supported floor — folium only
forwards those kwargs onto a layer's options from 0.15 on.
"""

from __future__ import annotations

import json
import re
import warnings
from pathlib import Path

import folium
import pytest
from conftest import feature_collection

from foliplus import LayerControl
from foliplus._declaration import normalize_layer_filter
from foliplus.control.LayerControl._layer import (
    FOLIPLUS_KEYS,
    declared_border,
    declared_fill,
    declared_filter,
    declared_folder,
    declared_icon_size,
    declared_label,
    declared_marker_color,
    declared_zoom_range,
    foliplus_namespace,
)
from foliplus.control.LayerControl._role import LayerRole

_EMPTY = json.dumps(feature_collection())


def _render(*layers: folium.Layer) -> str:
    # No tiles= default: CONF.data is in writing order (the contract), so the
    # auto-added basemap would be the first row and the declared layer the one
    # under test is data[0] only without it. These tests are about the
    # declared layer's declaration channel, not the basemap row.
    m = folium.Map(location=[26.08, 119.30], zoom_start=12, tiles=None)
    for layer in layers:
        layer.add_to(m)
    LayerControl().add_to(m)
    return m.get_root().render()


def _conf(html: str) -> dict:
    marker = "CONFIG = "
    start = html.index(marker) + len(marker)
    end = html.index(";", start)
    return json.loads(html[start:end])


def _declared_namespace(html: str) -> dict:
    """The layer's own foliplus options as rendered into the JS config.

    The declaration channel is the layer's JS options (the panel reads it off
    layer.options.foliplus), so the rendered page is where a Python test can
    see the payload the runtime will receive.
    """
    # folium 0.15 renders an unquoted `foliplus: {...}`; newer releases
    # quote the key. Accept either spelling (the value is a JS literal).
    match = re.search(r'["\']?foliplus["\']?\s*:\s*\{', html)
    if match is None:
        raise AssertionError("foliplus namespace not found in the rendered HTML")
    start = match.end() - 1
    depth = 0
    for index in range(start, len(html)):
        char = html[index]
        if char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                # folium renders the options as a JS object literal, so a
                # nested object may carry a trailing comma; strip those
                # before handing the slice to the JSON parser.
                block = html[start : index + 1]
                return json.loads(re.sub(r",(\s*[}\]])", r"\1", block))
    raise AssertionError("unterminated foliplus namespace in rendered HTML")


def _geo(name: str = "Declared", **options: object) -> folium.GeoJson:
    return folium.GeoJson(feature_collection(), name=name, **options)


def test_declared_zoom_reaches_conf():
    entry = _conf(_render(_geo(foliplus={"zoom_range": {"min": 8, "max": 12}})))[
        "data"
    ][0]

    assert entry["zoomRange"] == {"min": 8, "max": 12}


def test_undeclared_layer_has_no_zoom_key():
    entry = _conf(_render(_geo()))["data"][0]

    assert "zoomRange" not in entry


def test_the_old_zoom_key_is_unknown_and_ignored():
    # The rename is not a compatibility alias: `zoom` is now just a typo and
    # must not reach CONF, where the policy would still honour it.
    with pytest.warns(UserWarning, match="unknown foliplus key 'zoom'"):
        html = _render(_geo(foliplus={"zoom": {"min": 8, "max": 12}}))

    assert "zoomRange" not in _conf(html)["data"][0]


def test_the_guide_unknown_key_example_is_the_real_output():
    """The guide quotes the unknown-key warning verbatim: a drift is a doc lie."""
    guide = (
        Path(__file__).resolve().parents[4]
        / "doc"
        / "source"
        / "guide"
        / "declaration.md"
    ).read_text(encoding="utf-8")
    marker = "An unknown key warns once and is ignored:"
    assert marker in guide, "the unknown-key example moved; update this pin"
    fenced = guide.split(marker, 1)[1]
    assert "```" in fenced, "the unknown-key example is no longer a fenced block"
    section = fenced.split("```")[1]
    documented = " ".join(
        line.lstrip("#").strip()
        for line in section.splitlines()
        if line.startswith("#")
    )
    documented = " ".join(documented.split()).replace(
        "layer '...'", "layer 'GuideExample'"
    )

    with pytest.warns(UserWarning) as caught:
        _render(_geo(name="GuideExample", foliplus={"fill_scheme": "Reds"}))

    assert " ".join(str(caught[0].message).split()) == documented


def test_other_foliplus_keys_stay_a_js_side_namespace():
    # fill / label are read by the panel off layer.options.foliplus; only
    # zoom_range is normalised into CONF.
    entry = _conf(_render(_geo(foliplus={"fill": {"ramp": {"field": "score"}}})))[
        "data"
    ][0]

    assert "zoomRange" not in entry


def test_icon_url_declaration_stays_unknown_and_warns_once():
    # Decision: an icon URL is authored verbatim through folium's own
    # folium.Icon(icon_url=...), NOT through the foliplus={...} namespace. The
    # panel writes a user URL onto the intent at runtime; the declaration
    # channel deliberately does NOT accept it (no FOLIPLUS_KEYS addition this
    # card), so icon_url here is an unknown key: warned once, never applied.
    with pytest.warns(UserWarning, match="unknown foliplus key 'icon_url'"):
        html = _render(_geo(foliplus={"icon_url": "https://example.com/a.png"}))

    assert "icon_url" not in _conf(html)["data"][0]


@pytest.mark.parametrize(
    "declaration",
    [
        # One shape per failure class: ordering, endpoint type, structure. The
        # full per-reason matrix (and its exact wording) is pinned on the reader
        # in test/python/_declaration/test__declaration.py; here the claim is the wiring -
        # a rejected declaration still renders and CONF stays undeclared.
        {"zoom_range": {"min": 12, "max": 8}},
        {"zoom_range": {"min": 8.5, "max": 12}},
        {"zoom_range": [8, 12]},
    ],
)
def test_invalid_zoom_is_dropped_with_a_warning(declaration):
    with pytest.warns(UserWarning, match="foliplus"):
        html = _render(_geo(foliplus=declaration))

    entry = _conf(html)["data"][0]
    assert "zoomRange" not in entry
    # An invalid declaration is ignored, never fatal: the layer still renders.
    assert entry["name"] == "Declared"


def test_unknown_key_warns_once_per_layer():
    # One typo on three layers is three attributable warnings, not one: the
    # de-duplication note carries the layer name (see warn_foliplus), so a
    # reader can tell which layer holds the misspelled key.
    layers = [
        _geo(name=f"L{i}", foliplus={"zooom": {"min": 1, "max": 2}}) for i in range(3)
    ]

    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        _render(*layers)

    unknown = [w for w in caught if "unknown foliplus key" in str(w.message)]
    assert len(unknown) == 3
    for index, warning in enumerate(unknown):
        assert f"layer 'L{index}'" in str(warning.message)
        assert "'zooom'" in str(warning.message)


def test_a_repeated_render_repeats_no_declaration_warning():
    # The log filter lives for the process (#781's convention, reused here):
    # re-rendering the same page must not print the same line again.
    layers = [
        _geo(name=f"Repeat{i}", foliplus={"zooom": {"min": 1, "max": 2}})
        for i in range(2)
    ]

    with warnings.catch_warnings(record=True) as first:
        warnings.simplefilter("always")
        _render(*layers)

    with warnings.catch_warnings(record=True) as second:
        warnings.simplefilter("always")
        _render(*layers)

    assert len([w for w in first if "unknown foliplus key" in str(w.message)]) == 2
    assert [w for w in second if "unknown foliplus key" in str(w.message)] == []


def test_a_warning_points_at_the_calling_cell():
    # The declaration is written in the user's own cell, so the warning has to
    # name that file: a warning pointing inside the library is not actionable
    # where the author can see it. Same contract as the declared-filter branch
    # (#805): one shared frame walk in _declaration.caller_stacklevel, so both
    # entry points blame the author's cell.
    with pytest.warns(UserWarning) as record:
        _render(_geo(name="Blame", foliplus={"zooom": {"min": 1, "max": 2}}))

    assert Path(record[0].filename).resolve() == Path(__file__).resolve()


def test_non_mapping_namespace_warns_once_and_is_ignored():
    with pytest.warns(UserWarning, match="expected a mapping") as record:
        html = _render(_geo(foliplus=["zoomRange"]))

    assert len(record) == 1, [str(w.message) for w in record]
    assert "zoomRange" not in _conf(html)["data"][0]


def test_declared_zoom_does_not_touch_leaflet_zoom_options():
    # The declaration is a policy fact in CONF, never a Leaflet option:
    # foliplus does not write layer.options.minZoom/maxZoom.
    layer = _geo(foliplus={"zoom_range": {"min": 8, "max": 12}})

    _render(layer)

    assert "minZoom" not in layer.options
    assert "maxZoom" not in layer.options
    assert layer.options["foliplus"] == {"zoom_range": {"min": 8, "max": 12}}


@pytest.mark.parametrize("key", ["fill", "label", "filter", "border"])
def test_a_non_mapping_mapping_valued_key_warns_once(key):
    # Each key's own reader owns the value-shape warning; the namespace gate
    # only reports the namespace itself, so one mistake is reported once.
    # Before the ownership split the gate added a second, identical warning.
    # One layer name per key: the warning family de-duplicates per process, so
    # a shared name would let an earlier test's identical warning hide this one.
    with pytest.warns(UserWarning, match="expected a mapping") as record:
        _render(_geo(name=f"Param{key}", foliplus={key: "nope"}))

    assert len(record) == 1, [str(w.message) for w in record]


def test_non_mapping_fill_namespace_warns_and_is_ignored():
    # fill / label are the JS panel's namespace: a non-mapping value cannot
    # be a config object, so it is reported once and left to the panel.
    # zoom_range stays independent of that shape check.
    with pytest.warns(UserWarning, match=r"foliplus\['fill'\]"):
        html = _render(_geo(foliplus={"fill": "red"}))

    entry = _conf(html)["data"][0]
    assert "zoomRange" not in entry
    assert entry["name"] == "Declared"


# --- Direct unit tests for declared_zoom_range() ---------------------------


def test_declared_zoom_range_returns_normalized_bounds():
    layer = _geo(foliplus={"zoom_range": {"min": 8, "max": 12}})
    assert declared_zoom_range(layer, "Declared") == {"min": 8, "max": 12}


def test_declared_zoom_range_undeclared_layer_is_none():
    layer = _geo()
    assert declared_zoom_range(layer, "Declared") is None


def test_declared_zoom_range_invalid_is_dropped():
    layer = _geo(foliplus={"zoom_range": {"min": "eight"}})
    assert declared_zoom_range(layer, "Declared") is None


# --- The layer is its own declaration channel ------------------------------


def test_label_key_reaches_the_layer_options() -> None:
    """The documented author channel lands the declaration on the layer."""
    m = folium.Map()
    ctrl = LayerControl().add_to(m)
    layer = folium.GeoJson(
        _EMPTY, name="declared", foliplus={"label": {"field": "name"}}
    )
    layer.add_to(ctrl)

    # folium's typing does not declare `options` on a Layer, hence the
    # defensive read; the constructor above is what pins the supported floor.
    options = getattr(layer, "options", {})
    assert options.get("foliplus") == {"label": {"field": "name"}}

    data = ctrl._extra_config()["data"]  # type: ignore[attr-defined]
    entry = next(row for row in data if row["name"] == "declared")
    # Label is normalised into CONF like zoom_range/folder; the raw namespace
    # above stays on the layer options for folium, but it is not the read
    # channel anymore.
    assert entry["label"] == {"field": "name", "is_shown": True}


def test_declared_label_returns_the_normalized_record():
    layer = _geo(foliplus={"label": {"field": "name"}})
    assert declared_label(layer, "Declared") == {"field": "name", "is_shown": True}


def test_declared_label_is_normalized_into_conf():
    with pytest.warns(UserWarning, match="clamped to 32"):
        html = _render(
            _geo(foliplus={"label": {"field": "name", "color": "#0F0", "size": 99}})
        )
    entry = _conf(html)["data"][0]
    assert entry["label"] == {
        "field": "name",
        "color": "#00ff00",
        "size": 32,
        "isShown": True,
    }


def test_an_invalid_label_key_warns_and_leaves_no_conf_key():
    with pytest.warns(UserWarning, match="with a field 1200"):
        html = _render(_geo(foliplus={"label": {"field": 1200}}))
    entry = _conf(html)["data"][0]
    assert "label" not in entry


# --- Folder declaration ------------------------------------------------------


def test_declared_folder_reaches_conf():
    entry = _conf(_render(_geo(foliplus={"folder": "North"})))["data"][0]
    assert entry["folder"] == "North"


def test_undeclared_layer_has_no_folder_key():
    entry = _conf(_render(_geo()))["data"][0]
    assert "folder" not in entry


def test_blank_folder_is_dropped_with_a_warning():
    with pytest.warns(UserWarning, match="expected a non-empty string"):
        html = _render(_geo(foliplus={"folder": "   "}))
    entry = _conf(html)["data"][0]
    assert "folder" not in entry
    assert entry["name"] == "Declared"


def test_non_string_folder_is_dropped_with_a_warning():
    with pytest.warns(UserWarning, match="expected a non-empty string"):
        html = _render(_geo(foliplus={"folder": {"name": "x"}}))
    entry = _conf(html)["data"][0]
    assert "folder" not in entry


def test_overlong_folder_is_dropped_with_a_warning():
    with pytest.warns(UserWarning, match="expected at most 64"):
        html = _render(_geo(foliplus={"folder": "N" * 65}))
    entry = _conf(html)["data"][0]
    assert "folder" not in entry
    # The malformed folder is a warning, never a reason to drop the layer:
    # the row still reaches the panel, just at the section root.
    assert entry["name"] == "Declared"


def test_shared_folder_adopted_by_all_declaring_layers():
    # Two layers sharing a folder name are one group, not a conflict: each
    # declaring layer adopts the folder (no discard, no ambiguity warning) -
    # grouping is the declared intent and one folder may hold many member rows.
    layers = [_geo(name=f"L{i}", foliplus={"folder": "Shared"}) for i in range(2)]
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        html = _render(*layers)

    assert not [w for w in caught if "ambiguous" in str(w.message)]
    data = _conf(html)["data"]
    declared = [entry for entry in data if "folder" in entry]
    assert [entry["folder"] for entry in declared] == ["Shared", "Shared"]


def test_same_name_different_role_not_merged():
    # authorFolderId is a pure (role, name) function: the same name under a
    # different role is a different folder, so the JS side does not merge them.
    # The Python side hands over the role and never discards on name alone.
    base = _geo(name="Base", foliplus={"folder": "Shared"})
    base.overlay = False
    overlay = _geo(name="Overlay", foliplus={"folder": "Shared"})
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        html = _render(base, overlay)

    assert not [w for w in caught if "ambiguous" in str(w.message)]
    data = _conf(html)["data"]
    declared = [entry for entry in data if "folder" in entry]
    assert all(entry["folder"] == "Shared" for entry in declared)
    assert sorted(entry["role"] for entry in declared) == [
        LayerRole.BASE,
        LayerRole.OVERLAY,
    ]


def test_data_order_is_registration_order_not_folder_grouped():
    # Cross-end hard constraint: CONF data[] order IS the layer registration
    # order — the anchor axis for the JS-side folder blocks. Python must NOT
    # reorder data[] by folder: a folder-grouped serialisation would silently
    # move a block's anchor (min member index), breaking the folder block
    # ordering the JS side relies on. Interleave two folders with root layers
    # and assert the serialised data[] keeps the registration sequence.
    layers = [
        _geo(name="F1-a", foliplus={"folder": "F1"}),
        _geo(name="Root1"),
        _geo(name="F2-a", foliplus={"folder": "F2"}),
        _geo(name="Root2"),
        _geo(name="F1-b", foliplus={"folder": "F1"}),
    ]
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        html = _render(*layers)

    assert not [w for w in caught if "ambiguous" in str(w.message)]
    data = _conf(html)["data"]
    # The auto-added OpenStreetMap basemap may follow the declared layers; the
    # declared layers themselves must keep their registration sequence (a
    # folder-grouped reorder would break invariant 3's anchor).
    declared = [
        entry["name"]
        for entry in data
        if entry["name"] in {"F1-a", "Root1", "F2-a", "Root2", "F1-b"}
    ]
    assert declared == ["F1-a", "Root1", "F2-a", "Root2", "F1-b"]


def test_foliplus_keys_contains_folder():
    # The folder key is accepted by the declaration namespace: a regression
    # here would turn a valid folder declaration into an "unknown key" warning.
    assert "folder" in FOLIPLUS_KEYS


# --- Direct unit tests for declared_folder() --------------------------------


def test_declared_folder_returns_normalized_name():
    layer = _geo(foliplus={"folder": "  North  "})
    assert declared_folder(layer, "Declared") == "North"


def test_declared_folder_undeclared_layer_is_none():
    layer = _geo()
    assert declared_folder(layer, "Declared") is None


def test_declared_folder_blank_is_none():
    layer = _geo(foliplus={"folder": "   "})
    assert declared_folder(layer, "Declared") is None


def test_declared_folder_non_string_is_none():
    layer = _geo(foliplus={"folder": 5})
    assert declared_folder(layer, "Declared") is None


def test_folder_display_name_preserves_case_and_folds_whitespace():
    # The Python side emits the author's display name: case is preserved (the
    # group key's casefold is the JS side's job) and only NFC + whitespace
    # folding normalise it (NFC composes accents, runs of whitespace collapse).
    cases = [
        ("Basemap", "Basemap"),
        ("basemap", "basemap"),
        ("  basemap ", "basemap"),
        ("底 图", "底 图"),
        ("底图", "底图"),
        ("底  图", "底 图"),
    ]
    for raw, expected in cases:
        layer = _geo(foliplus={"folder": raw})
        assert declared_folder(layer, "Declared") == expected


def test_third_party_layer_kwargs_reads_folder():
    # A non-foliplus folium layer (GeoJson here) forwards foliplus= into its
    # options; the options channel reads it like any other layer.
    layer = _geo(foliplus={"folder": "North"})
    assert declared_folder(layer, "Declared") == "North"


def test_layer_attribute_channel_reads_folder():
    # folium's base Layer.__init__ never consumes **kwargs: a custom/extension
    # layer sets layer.foliplus = {...} directly. The attribute channel wins
    # over the options channel.
    layer = _geo(name="Attr")
    layer.foliplus = {"folder": "North"}
    assert declared_folder(layer, "Attr") == "North"


def test_malformed_options_treated_as_undeclared():
    # A layer whose options container is absent or not a mapping reads as
    # undeclared and never raises: a third-party layer written wrong must not
    # break the whole map. Any object with the shape is read defensively (no
    # isinstance whitelist).
    class _FakeLayer:
        pass

    for options in (None, ["not", "a", "mapping"]):
        layer = _FakeLayer()
        layer.options = options
        assert declared_folder(layer, "Fake") is None


def test_third_party_and_own_layer_share_folder_zero_warning():
    # The same folder name through two channels (own layer via options,
    # third-party layer via attribute) is one group: both adopt the folder and
    # nothing warns - grouping is the declared intent, not a conflict.
    own = _geo(name="Own", foliplus={"folder": "Shared"})
    third = _geo(name="Third")
    third.foliplus = {"folder": "Shared"}
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        html = _render(own, third)
    assert not [w for w in caught if "ambiguous" in str(w.message)]
    data = _conf(html)["data"]
    declared = [entry for entry in data if "folder" in entry]
    assert len(declared) == 2
    assert all(entry["folder"] == "Shared" for entry in declared)


def test_declared_filter_range_reaches_conf():
    layer = _geo(
        name="Pop", foliplus={"filter": {"field": "pop", "min": 0, "max": 100}}
    )
    html = _render(layer)
    data = _conf(html)["data"]
    entry = next(e for e in data if e.get("name") == "Pop")
    assert entry["filter"] == {
        "kind": "atom",
        "field": "pop",
        "op": "between",
        "range": [0, 100],
    }


def test_declared_filter_enum_reaches_conf():
    layer = _geo(
        name="Cat", foliplus={"filter": {"field": "cat", "values": ["A", "B"]}}
    )
    html = _render(layer)
    data = _conf(html)["data"]
    entry = next(e for e in data if e.get("name") == "Cat")
    assert entry["filter"] == {"kind": "enum", "field": "cat", "values": ["A", "B"]}


def test_undeclared_filter_absent_from_conf():
    layer = _geo(name="Plain")
    html = _render(layer)
    data = _conf(html)["data"]
    entry = next(e for e in data if e.get("name") == "Plain")
    assert "filter" not in entry


def test_malformed_filter_treated_as_undeclared():
    layer = _geo(name="Bad", foliplus={"filter": {"min": 0, "max": 1}})
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        html = _render(layer)
    assert any("filter" in str(w.message) for w in caught)
    data = _conf(html)["data"]
    entry = next(e for e in data if e.get("name") == "Bad")
    assert "filter" not in entry


def test_third_source_reuses_shared_normalizer():
    # A third declaration source (a hypothetical 'demo' control) reuses the
    # shared normalize_layer_filter without touching the shared layer: it
    # reads the same friendly shape through the same namespace helper and gets
    # the same AST as LayerControl, so a per-layer filter means the same thing
    # on every source. This is the proof the shared layer needs no third
    # source-specific branch.

    layer = _geo(
        name="Pop", foliplus={"filter": {"field": "pop", "min": 0, "max": 100}}
    )

    def demo_declared_filter(item, name):
        namespace = foliplus_namespace(item, name)
        if namespace is None:
            return None
        return normalize_layer_filter(
            namespace.get("filter"),
            owner="Demo",
            subject=f"layer {name!r}",
            source="demo['filter']",
        )

    assert demo_declared_filter(layer, "Pop") == declared_filter(layer, "Pop")


def test_declared_border_follow_fill_is_read():
    layer = _geo(foliplus={"border": {"mode": "follow_fill"}})
    assert declared_border(layer, "Declared") == {"mode": "follow_fill"}


def test_undeclared_border_is_none_without_a_warning():
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        assert declared_border(_geo(), "Declared") is None

    assert caught == []


def test_invalid_border_warns_and_reads_none():
    with pytest.warns(UserWarning, match="border"):
        assert (
            declared_border(_geo(foliplus={"border": {"mode": "nope"}}), "Declared")
            is None
        )


def test_border_stays_out_of_conf():
    # The border declaration is read by the JS panel off layer.options.foliplus
    # (the same channel as fill/label): CONF must not carry a border key.
    html = _render(_geo(foliplus={"border": {"mode": "follow_fill"}}))
    entry = _conf(html)["data"][0]
    assert "border" not in entry


def test_declared_border_solid_color_and_weight_are_read():
    layer = _geo(
        foliplus={"border": {"mode": "solid", "color": "#FF0000", "weight": 2}}
    )
    assert declared_border(layer, "Declared") == {
        "mode": "solid",
        "color": "#ff0000",
        "weight": 2,
    }


def test_declared_fill_solid_color_is_read():
    layer = _geo(foliplus={"fill": {"mode": "solid", "color": "#ff0000"}})
    assert declared_fill(layer, "Declared") == {"mode": "solid", "color": "#ff0000"}


def test_declared_fill_value_mode_is_read():
    layer = _geo(foliplus={"fill": {"field": "score", "scheme": "Reds"}})
    assert declared_fill(layer, "Declared") == {"mode": "value", "field": "score"}


def test_undeclared_fill_is_none_without_a_warning():
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        assert declared_fill(_geo(), "Declared") is None

    assert caught == []


def test_invalid_fill_warns_and_reads_none():
    with pytest.warns(UserWarning, match="fill"):
        assert (
            declared_fill(_geo(foliplus={"fill": {"mode": "nope"}}), "Declared") is None
        )


def test_fill_stays_out_of_conf():
    # Same channel as border: the fill declaration is read by the JS panel off
    # layer.options.foliplus, so CONF must not carry a fill key.
    entry = _conf(
        _render(_geo(foliplus={"fill": {"mode": "solid", "color": "#ff0000"}}))
    )["data"][0]
    assert "fill" not in entry


def test_declared_fill_and_border_reach_the_rendered_layer_options():
    # The declaration channel is the layer's own JS options (the rendered
    # CONF): the panel reads it off layer.options.foliplus, so the new
    # subkeys must survive the render verbatim.
    html = _render(
        _geo(
            foliplus={
                "fill": {"mode": "solid", "color": "#ff0000", "opacity": 0.5},
                "border": {"mode": "solid", "color": "#00ff00", "weight": 2},
            }
        )
    )
    namespace = _declared_namespace(html)
    assert namespace["fill"] == {
        "mode": "solid",
        "color": "#ff0000",
        "opacity": 0.5,
    }
    assert namespace["border"] == {
        "mode": "solid",
        "color": "#00ff00",
        "weight": 2,
    }


# ── marker_color declaration (audit #12: the chassis preset palette is not
#    folium's named colours, so Python cannot express it via folium kwargs) ──
def test_declared_marker_color_is_read():
    layer = _geo(foliplus={"marker_color": "darkred"})
    assert declared_marker_color(layer, "Declared") == "darkred"


def test_declared_marker_color_accepts_a_css_hex():
    layer = _geo(foliplus={"marker_color": "#00A6A6"})
    assert declared_marker_color(layer, "Declared") == "#00a6a6"


def test_declared_marker_color_accepts_a_short_hex():
    layer = _geo(foliplus={"marker_color": "#abc"})
    assert declared_marker_color(layer, "Declared") == "#aabbcc"


def test_undeclared_marker_color_is_none_without_a_warning():
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        assert declared_marker_color(_geo(), "Declared") is None

    assert caught == []


def test_non_string_marker_color_warns_and_reads_none():
    with pytest.warns(UserWarning, match="marker_color"):
        assert (
            declared_marker_color(_geo(foliplus={"marker_color": 7}), "Declared")
            is None
        )


def test_blank_marker_color_warns_and_reads_none():
    with pytest.warns(UserWarning, match="marker_color"):
        assert (
            declared_marker_color(_geo(foliplus={"marker_color": "   "}), "Declared")
            is None
        )


def test_marker_color_stays_out_of_conf():
    # Read by the JS panel off layer.options.foliplus (the border channel):
    # CONF must not carry a marker_color key.
    entry = _conf(_render(_geo(foliplus={"marker_color": "darkred"})))["data"][0]
    assert "marker_color" not in entry


def test_marker_color_key_is_a_known_foliplus_key():
    assert "marker_color" in FOLIPLUS_KEYS


# ── icon_size declaration (audit #13: folium Icon has no pixel-size channel) ──
def test_declared_icon_size_is_read():
    layer = _geo(foliplus={"icon_size": 36})
    assert declared_icon_size(layer, "Declared") == 36


def test_undeclared_icon_size_is_none_without_a_warning():
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        assert declared_icon_size(_geo(), "Declared") is None

    assert caught == []


@pytest.mark.parametrize("raw", [0, -8, 12.5, "36", True])
def test_invalid_icon_size_warns_and_reads_none(raw):
    with pytest.warns(UserWarning, match="icon_size"):
        assert declared_icon_size(_geo(foliplus={"icon_size": raw}), "Declared") is None


def test_icon_size_stays_out_of_conf():
    entry = _conf(_render(_geo(foliplus={"icon_size": 36})))["data"][0]
    assert "icon_size" not in entry


def test_icon_size_key_is_a_known_foliplus_key():
    assert "icon_size" in FOLIPLUS_KEYS


def test_unknown_foliplus_key_still_warns():
    # The two new keys joined the whitelist: an actually-unknown key must
    # still trip the namespace warning (the whitelist did not swallow it).
    with pytest.warns(UserWarning, match="unknown foliplus key"):
        declared_marker_color(_geo(foliplus={"marker_colour": "darkred"}), "Declared")
