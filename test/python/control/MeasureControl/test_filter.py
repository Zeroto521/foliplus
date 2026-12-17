"""The MeasureControl type filter: declared seed, live view, and its docs.

The filter is a view filter: the map DOM, the row count, the result line and
the export must all describe the same kept set. Counts are asserted exactly as
a partition of the per-type counts (each type's leaves are disjoint), so a leaf
that is not registered with the filter cannot slip through unnoticed.

The author-facing half is a list of measurement-type names; Python normalises
it into the shared enum AST. The type domain itself lives in the runtime
(MeasureControl/const.ts), so Python checks the shape only and an unknown name
still reaches CONF here. The runtime then validates the whole list at
construction: one unknown name makes the declaration invalid as a whole
(warned once, treated as undeclared), never a filtered subset.

The class docstring is the author-facing contract for ``filter=[...]``. Its
tests pin the *documented promises* — the list-of-type-names shape, the
whole-declaration rejection of an unknown name, and the difference between the
filter row's Clear and the factory Reset — so a later docstring edit cannot
silently drop a promise the behaviour tests already rely on. Assertions are
semantic invariants (section presence, key names, rule wording), never the
exact prose.
"""

from __future__ import annotations

import inspect
import json
import re

import folium
import pytest
from conftest import _js, make_browser_page, use_page

from foliplus import MeasureControl

from .helper import _TURF_STUB, _make_page, _stub_cdn


def _class_doc() -> str:
    """The class docstring is the single contract surface for the declaration."""
    doc = inspect.getdoc(MeasureControl)
    assert doc is not None, "MeasureControl must carry a class docstring"
    return doc


# ── live filter ──
CLEAR = _js("MeasureControl/clear_filter")

READ_STATE = _js("MeasureControl/read_state")

EXPAND_MEASURE = _js("MeasureControl/expand_measure")

CLICK_EXPORT = _js("MeasureControl/click_export")

DRAW_MARKER = _js("MeasureControl/draw_marker")

TYPES = ["distance", "polygon", "circle", "marker"]

COUNT_KEYS = ("paths", "labels", "dots")

# ── declared filter ──
_DRAW_ALL = _js("MeasureControl/draw_all")

_READ_STATE = _js("MeasureControl/read_state")
_QUEUE = _js("MeasureControl/queue_filter_same_frame")

_DECLARED = {
    "kind": "enum",
    "field": "type",
    "values": ["distance", "polygon"],
}

# ── docstring contract ──
_DOC = _class_doc()

# The Notes section (the last major section) holds the declaration tables
# and the resolution rules; anchor on the exact section header.
_NOTES = _DOC.split("Notes\n-----", 1)[1]

# Grid-table rows wrap mid-sentence and carry cell borders. Collapse both so a
# rule can be asserted as one phrase regardless of where the column broke.
_FLAT = " ".join(_NOTES.replace("|", " ").split())


def _count(state):
    return int(state["count"].replace(",", ""))


def _counts(state):
    return {key: state[key] for key in COUNT_KEYS}


def _sum_counts(*states):
    return {key: sum(state[key] for state in states) for key in COUNT_KEYS}


def _open_filter(page):
    page.evaluate(_js("MeasureControl/expand_layers"))
    page.wait_for_selector(".foliplus-layer-ctrl.foliplus-is-expanded", timeout=5000)
    # Drawing a measurement can rebuild the row and close an already-open
    # panel; only re-open when it is actually gone.
    if page.query_selector(".foliplus-layer-filter-panel"):
        return
    opened = page.evaluate(_js("MeasureControl/open_filter"))
    assert opened["ok"], f"filter panel not reachable: {opened}"
    page.wait_for_selector(
        ".foliplus-layer-filter-panel", state="visible", timeout=5000
    )
    page.wait_for_timeout(200)


def _draw_all_options(page):
    """Open the filter panel without drawing anything new and read its state."""
    _open_filter(page)
    return page.evaluate(READ_STATE)


def _draw_all(page):
    # Draw first: LayerControl rebuilds its list from runtime content changes, so
    # the Measure row is there once the measurements exist.
    page.evaluate(_js("MeasureControl/draw_all"))
    page.wait_for_timeout(600)
    _open_filter(page)
    return page.evaluate(READ_STATE)


def _select(page, values):
    # A filter write can rebuild the row and drop the panel; re-open it before
    # touching the checkboxes.
    _open_filter(page)
    result = page.evaluate(_js("MeasureControl/set_filter_values"), values)
    assert result["ok"], result
    # Capability writes are queued: wait for the frame to flush before the
    # read, so the model observed here is the last committed value.
    page.wait_for_function(
        "() => window.__measureManager.filterFrame.pending() === 0",
        timeout=5000,
    )
    return page.evaluate(READ_STATE)


class TestMeasureTypeFilterBrowser:
    def test_live_filter_partitions_each_type_exactly(self, browser, tmp_path):
        with use_page(_make_page, browser, tmp_path) as (page, errors):
            baseline = _draw_all(page)
            assert sorted(baseline["stored"]) == [
                "circle",
                "distance",
                "marker",
                "polygon",
            ]
            assert _counts(baseline)["paths"] > 0
            assert _counts(baseline)["labels"] > 0
            assert _counts(baseline)["dots"] > 0

            per_type = {}
            for kind in TYPES:
                only = _select(page, [kind])
                assert only["visible"] == [kind], only
                assert _count(only) == 1, only
                assert "25%" in only["result"], only
                per_type[kind] = _counts(only)

            # A distance measurement keeps its polyline, its one segment label
            # and its two endpoint dots — nothing else.
            assert per_type["distance"] == {"paths": 1, "labels": 1, "dots": 2}, (
                per_type["distance"]
            )

            # Every rendered leaf belongs to exactly one measurement type: the
            # per-type counts must partition the unfiltered DOM exactly.
            assert _sum_counts(*per_type.values()) == _counts(baseline), (
                per_type,
                _counts(baseline),
            )

            # A multi-select paints both types' leaves, no more and no less.
            two = _select(page, ["distance", "polygon"])
            assert sorted(two["visible"]) == ["distance", "polygon"], two
            assert _count(two) == 2, two
            assert "50%" in two["result"], two
            assert _counts(two) == _sum_counts(
                per_type["distance"], per_type["polygon"]
            ), (two, per_type)

            assert page.evaluate(CLEAR)
            page.wait_for_function(
                "() => window.__measureManager.filterFrame.pending() === 0",
                timeout=5000,
            )
            cleared = page.evaluate(READ_STATE)
            assert cleared["filter"] is None, cleared
            assert _count(cleared) == 4, cleared
            assert "100%" in cleared["result"], cleared
            assert _counts(cleared) == _counts(baseline), (cleared, baseline)
            assert not errors, f"JS errors: {errors}"

    def test_filter_survives_reload_and_restores_seeded_intent(self, browser, tmp_path):
        with use_page(_make_page, browser, tmp_path) as (page, errors):
            baseline = _draw_all(page)
            distance_only = _select(page, ["distance"])
            distance_counts = _counts(distance_only)

            page.reload(wait_until="domcontentloaded")
            page.wait_for_selector(
                ".foliplus-measure-ctrl", state="attached", timeout=10000
            )
            page.wait_for_timeout(600)
            _open_filter(page)
            restored = page.evaluate(READ_STATE)

            # One persistence rule for every control: a user filter is an
            # LayerDoc.layers[id].filter[source] intent and reload restores it, not session-only
            # state owned by the panel.
            assert restored["filter"] == {
                "kind": "enum",
                "field": "type",
                "values": ["distance"],
            }, restored
            assert restored["visible"] == ["distance"], restored
            assert _count(restored) == 1, restored
            assert "25%" in restored["result"], restored
            assert _counts(restored) == distance_counts, (restored, distance_counts)

            # A persisted intent written before load is restored and applied,
            # exactly like a panel write. No stale-record concept survives the
            # removal of the old standalone filter record.
            page.evaluate(_js("MeasureControl/seed_persisted_intent"))
            page.reload(wait_until="domcontentloaded")
            page.wait_for_selector(
                ".foliplus-measure-ctrl", state="attached", timeout=10000
            )
            page.wait_for_timeout(600)
            _open_filter(page)
            seeded = page.evaluate(READ_STATE)
            assert seeded["filter"] == {
                "kind": "enum",
                "field": "type",
                "values": ["circle"],
            }, seeded
            assert seeded["visible"] == ["circle"], seeded
            assert _count(seeded) == 1, seeded
            assert "25%" in seeded["result"], seeded
            assert not errors, f"JS errors: {errors}"

    def test_measurement_drawn_under_filter_starts_hidden(self, browser, tmp_path):
        with use_page(_make_page, browser, tmp_path) as (page, errors):
            baseline = _draw_all(page)
            per_type = {}
            for kind in TYPES:
                per_type[kind] = _counts(_select(page, [kind]))
            distance_only = _select(page, ["distance"])

            # Draw a polygon and a marker while only distance is kept. Their
            # attach path re-adds leaves (z-order sort / centroid build); the
            # filter must replay on top of that and keep them off the map.
            stored = page.evaluate(_js("MeasureControl/draw_hidden_types"))
            assert len(stored) == 6, stored
            page.wait_for_timeout(500)
            # The draw interaction rebuilds the row and closes the panel; the
            # filter itself stays committed, so re-open to read the result row.
            _open_filter(page)
            after_draw = page.evaluate(READ_STATE)
            assert after_draw["visible"] == ["distance"], after_draw
            assert _count(after_draw) == 1, after_draw
            assert "17%" in after_draw["result"] or "16%" in after_draw["result"], (
                after_draw
            )
            assert _counts(after_draw) == _counts(distance_only), (
                after_draw,
                distance_only,
            )

            assert page.evaluate(CLEAR)
            page.wait_for_function(
                "() => window.__measureManager.filterFrame.pending() === 0",
                timeout=5000,
            )
            cleared = page.evaluate(READ_STATE)
            assert _count(cleared) == 6, cleared
            assert "100%" in cleared["result"], cleared
            # The new polygon and marker render the same leaf shape as the kept
            # baseline ones, so the restored DOM is the old total plus one
            # polygon and one marker.
            expected = _sum_counts(
                baseline,
                per_type["polygon"],
                per_type["marker"],
            )
            assert _counts(cleared) == expected, (cleared, expected)
            assert not errors, f"JS errors: {errors}"

    def test_export_geojson_contains_only_kept_measurements(self, browser, tmp_path):
        with use_page(_make_page, browser, tmp_path) as (page, errors):
            _draw_all(page)
            assert _select(page, ["distance"])["visible"] == ["distance"]

            assert page.evaluate(EXPAND_MEASURE)
            with page.expect_download() as download:
                assert page.evaluate(CLICK_EXPORT)
            data = json.loads(download.value.path().read_text(encoding="utf-8-sig"))

            assert len(data["features"]) == 1
            assert data["features"][0]["properties"]["type"] == "distance"
            assert not errors, f"JS errors: {errors}"

    def test_export_csv_rows_equal_kept_measurements(self, browser, tmp_path):
        with use_page(_make_page, browser, tmp_path, export_format="csv") as (
            page,
            errors,
        ):
            _draw_all(page)
            assert _select(page, ["distance"])["visible"] == ["distance"]

            assert page.evaluate(EXPAND_MEASURE)
            with page.expect_download() as download:
                assert page.evaluate(CLICK_EXPORT)
            text = download.value.path().read_text(encoding="utf-8-sig")
            rows = [line for line in text.splitlines() if line.strip()]

            # Header + one kept row: hidden measurements are not exported.
            assert len(rows) == 2
            assert "distance" in rows[1]
            assert not errors, f"JS errors: {errors}"

    def test_options_follow_present_types(self, browser, tmp_path):
        """The disclosure offers only the measurement types that exist.

        A marker-only map offers one type; drawing a distance while the panel is
        open adds its option through the item-count signal; clearing every
        measurement empties the list without touching the committed filter.
        """
        with use_page(_make_page, browser, tmp_path) as (page, errors):
            page.evaluate(DRAW_MARKER)
            page.wait_for_timeout(600)
            state = _draw_all_options(page)
            assert state["options"] == ["marker"], state
            assert state["stored"] == ["marker"], state

            page.evaluate(_js("MeasureControl/draw_distance_for_filter"))
            page.wait_for_timeout(700)
            state = _draw_all_options(page)
            assert sorted(state["options"]) == ["distance", "marker"], state

            # Filter marker, then delete the last marker: the value stays
            # committed, its option disappears and the readout reports 0 kept
            # instead of silently clearing the filter.
            state = _select(page, ["marker"])
            assert state["filter"]["values"] == ["marker"], state
            page.evaluate(_js("MeasureControl/delete_first_type"), "marker")
            page.wait_for_timeout(700)
            state = _draw_all_options(page)
            assert state["stored"] == ["distance"], state
            assert state["options"] == ["distance"], state
            assert state["filter"] == {
                "kind": "enum",
                "field": "type",
                "values": ["marker"],
            }, state
            assert state["visible"] == [], state
            assert _count(state) == 0, state
            assert "0%" in state["result"], state

            # Drawing a marker again restores the option and the visible item.
            page.evaluate(DRAW_MARKER)
            page.wait_for_timeout(700)
            state = _draw_all_options(page)
            assert sorted(state["options"]) == ["distance", "marker"], state
            assert state["visible"] == ["marker"], state
            assert not errors, f"JS errors: {errors}"

    def test_dropdown_escape_closes_popup_then_panel(self, browser, tmp_path):
        """The enum control is the shared dropdown: one Escape closes the popup,
        the next closes the panel, and no native multi-select exists."""
        with use_page(_make_page, browser, tmp_path) as (page, errors):
            baseline = _draw_all(page)
            assert baseline["selected"] == [], baseline
            assert baseline["popupOpen"] is True, baseline
            assert baseline["nativeMultipleSelects"] == 0, baseline
            assert baseline["ariaExpanded"] == "true", baseline

            page.keyboard.press("Escape")
            page.wait_for_timeout(120)
            after_popup = page.evaluate(READ_STATE, {"keepClosed": True})
            assert after_popup["popupOpen"] is False, after_popup
            assert after_popup["ariaExpanded"] == "false", after_popup
            assert page.query_selector(".foliplus-layer-filter-panel") is not None, (
                after_popup
            )

            page.keyboard.press("Escape")
            page.wait_for_timeout(120)
            assert page.query_selector(".foliplus-layer-filter-panel") is None
            assert not errors, f"JS errors: {errors}"

    def test_real_row_clicks_filter_two_types(self, browser, tmp_path):
        """Real Chromium presses on two popup rows toggle exactly those types.

        Multiple mode toggles on a plain press (no Ctrl) and keeps the popup
        open for the next pick. This drives real pointer presses at the row
        boxes (not synthetic events) and checks the filter, the readout and the
        painted leaves.
        """
        with use_page(_make_page, browser, tmp_path) as (page, errors):
            baseline = _draw_all(page)
            rects = page.evaluate(_js("MeasureControl/read_option_rects"))
            assert rects, "dropdown rows have no hit boxes"
            by_value = {row["value"]: row for row in rects}

            page.mouse.click(by_value["distance"]["x"], by_value["distance"]["y"])
            page.wait_for_timeout(300)
            one = page.evaluate(READ_STATE)
            assert one["selected"] == ["distance"], one
            assert _count(one) == 1, one
            assert one["count"] == "1", one
            assert "25%" in one["result"], one

            # The panel is pinned under its row and the row reflows when the
            # kept count changes, so re-read the hit boxes before the second
            # press.
            rects = page.evaluate(_js("MeasureControl/read_option_rects"))
            by_value = {row["value"]: row for row in rects}
            page.mouse.click(by_value["polygon"]["x"], by_value["polygon"]["y"])
            page.wait_for_timeout(300)
            two = page.evaluate(READ_STATE)
            assert two["selected"] == ["distance", "polygon"], two
            assert sorted(two["visible"]) == ["distance", "polygon"], two
            assert _count(two) == 2, two
            assert "50%" in two["result"], two
            assert sum(_counts(two).values()) < sum(_counts(baseline).values()), (
                two,
                baseline,
            )
            assert not errors, f"JS errors: {errors}"


def _conf(html: str) -> dict:
    marker = "CONFIG = "
    start = html.index(marker) + len(marker)
    end = html.index(";", start)
    return json.loads(html[start:end])


def _render(**kwargs: object) -> dict:
    m = folium.Map()
    MeasureControl(**kwargs).add_to(m)
    return _conf(m.get_root().render())


def test_declared_types_reach_conf_as_an_enum_ast_atom():
    conf = _render(filter=["distance", "polygon"])

    assert conf["filter"] == {
        "kind": "enum",
        "field": "type",
        "values": ["distance", "polygon"],
    }


def test_duplicates_are_dropped_in_first_seen_order():
    conf = _render(filter=["polygon", "distance", "polygon"])

    assert conf["filter"]["values"] == ["polygon", "distance"]


def test_undeclared_filter_is_null():
    assert _render()["filter"] is None


def test_empty_list_warns_and_leaves_the_filter_undeclared():
    # An empty selection means "no filter", so an empty declaration is a
    # statement that means nothing: report it rather than emitting a filter
    # that would read as a user choice.
    with pytest.warns(UserWarning, match="empty list"):
        conf = _render(filter=[])

    assert conf["filter"] is None


@pytest.mark.parametrize("declaration", [["distance", 3], ["distance", ""], [None]])
def test_non_string_values_warn_and_leave_the_filter_undeclared(declaration):
    with pytest.warns(UserWarning, match="non-empty strings"):
        conf = _render(filter=declaration)

    assert conf["filter"] is None


def test_a_mapping_is_not_a_measure_declaration():
    # The range branch belongs to HeatmapControl; Measure's panel dimension is the
    # measurement type, so a field/min-max mapping has no row to render it on.
    with pytest.warns(UserWarning, match="must be a list of value names"):
        conf = _render(filter={"field": "type", "min": 1, "max": 2})

    assert conf["filter"] is None


def _declared_make_page(browser, tmp_path, **ctrl_kwargs):
    """A MeasureControl page with the test hooks the snippets read back.

    Mirrors ``helper._make_page`` (the manager is created lazily during
    addTo, so the hooks are injected into the rendered script) but forwards
    control kwargs, which the shared helper does not.
    """
    from foliplus import LayerControl, MeasureControl

    m = folium.Map(location=[26.08, 119.30], zoom_start=12)
    LayerControl().add_to(m)
    MeasureControl(**ctrl_kwargs).add_to(m)

    html = m.get_root().render()
    html, n = re.subn(
        r"(new MeasureControl\(\{ position: CONFIG\.position \}\)\.addTo\(map\);)",
        r"window.__measureCtrl = \1 "
        r"window.__measureManager = window.__measureCtrl.mgr; "
        r"window.__map = map; "
        r"window.__measureStorageKey = STORAGE.KEY;",
        html,
        count=1,
    )
    assert n == 1, "MeasureControl instantiation not found in rendered HTML"
    html = _stub_cdn(html, {"turf": _TURF_STUB})
    page, errors = make_browser_page(browser, tmp_path, html, "measure_filter")
    page.wait_for_selector(".foliplus-measure-ctrl", state="attached", timeout=10000)
    return page, errors


def _draw_and_read(page):
    page.evaluate(_DRAW_ALL)
    page.wait_for_timeout(600)
    return page.evaluate(_READ_STATE)


class TestDeclaredMeasureFilterBrowser:
    def test_queued_writes_are_invisible_in_the_same_frame(self, browser, tmp_path):
        """The capability setter queues; a same-frame read still sees the old
        model and the last of two writes wins after the frame."""
        with use_page(_make_page, browser, tmp_path) as (page, errors):
            # The filter row only exists once a measurement exists.
            _draw_all(page)
            _open_filter(page)
            before = page.evaluate(_QUEUE)
            assert before["before"] is None, before
            assert before["pending"] == 1, before
            page.wait_for_function(
                "() => window.__measureManager.filterFrame.pending() === 0",
                timeout=5000,
            )
            state = page.evaluate(_READ_STATE)
            assert state["filter"] == {
                "kind": "enum",
                "field": "type",
                "values": ["polygon"],
            }, state
            assert not errors, f"JS errors: {errors}"

    def test_declared_types_are_the_first_render(self, browser, tmp_path):
        with use_page(
            _declared_make_page,
            browser,
            tmp_path,
            filter=["distance", "polygon"],
        ) as (page, errors):
            state = _draw_and_read(page)

            assert sorted(state["stored"]) == [
                "circle",
                "distance",
                "marker",
                "polygon",
            ], state
            assert state["filter"] == _DECLARED, state
            assert state["visible"] == ["distance", "polygon"], state
            # The row count and the rendered leaves describe the same kept set.
            assert state["count"] == "2", state
            assert state["paths"] == 2, state
            assert not errors, f"JS errors: {errors}"

    def test_without_a_declaration_every_measurement_is_visible(
        self, browser, tmp_path
    ):
        with use_page(_declared_make_page, browser, tmp_path) as (page, errors):
            state = _draw_and_read(page)

            assert state["filter"] is None, state
            assert sorted(state["visible"]) == [
                "circle",
                "distance",
                "marker",
                "polygon",
            ], state
            assert state["count"] == "4", state
            assert not errors, f"JS errors: {errors}"

    def test_an_unknown_declared_type_does_not_hide_everything(self, browser, tmp_path):
        # The runtime owns the type domain: a name it does not know is dropped,
        # and a declaration that keeps nothing reads as "no filter".
        with use_page(
            _declared_make_page,
            browser,
            tmp_path,
            filter=["bogus"],
        ) as (page, errors):
            state = _draw_and_read(page)

            assert state["filter"] is None, state
            assert len(state["visible"]) == 4, state
            assert not errors, f"JS errors: {errors}"


def test_docstring_documents_the_type_name_list_form() -> None:
    """The enum declaration is documented as a list of measurement-type names."""
    assert "``filter`` is a list of measurement-type names" in _DOC
    # Each entry is a string naming a type the filter row offers.
    assert "``str``" in _FLAT
    for name in ("distance", "polygon", "circle", "marker"):
        assert name in _FLAT


def test_docstring_declares_an_unknown_name_rejects_the_whole_list() -> None:
    """One unknown name invalidates the declaration whole, not just itself."""
    assert "unknown type name" in _FLAT.lower()
    assert "alone or beside" in _FLAT
    assert "rejected whole" in _FLAT
    assert "never a partial subset" in _FLAT
    assert "reported once" in _FLAT.lower()


def test_docstring_declares_the_range_branch_as_warned_and_ignored() -> None:
    """A mapping is the other branch: warned once and treated as undeclared."""
    assert "a mapping (the range branch)" in _FLAT.lower()
    assert "``HeatmapControl``" in _FLAT
    assert "treated as" in _FLAT.lower()
    assert "undeclared" in _FLAT.lower()


def test_docstring_separates_filter_row_clear_from_factory_reset() -> None:
    """The filter row's Clear keeps the clear; the factory Reset re-seeds."""
    assert "The filter row's Clear" in _FLAT
    assert "does not come back" in _FLAT
    assert "Factory Reset" in _FLAT
    assert "re-seeds the declaration" in _FLAT
    # The Reset is the toolbar's CLEAR mode, not the filter row.
    assert "CLEAR mode" in _FLAT


def test_docstring_calls_the_declaration_a_starting_condition() -> None:
    """User writes win; the declaration only seeds the first open."""
    assert "starting condition only" in _FLAT
    assert "Wins from then on" in _FLAT
