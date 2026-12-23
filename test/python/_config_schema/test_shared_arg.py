"""The shared constructor-argument aliases: one object, used by every control.

A FieldSpec alias copied into two control signatures is a silent second
source: the generated TS contract keeps the first copy's type while the second
control validates a different shape. These tests pin the shared aliases and
prove the scan that finds equal-but-separate copies really goes RED.
"""

from __future__ import annotations

import json
from typing import Annotated, Any, get_args, get_origin, get_type_hints

import foliplus
from foliplus import HeatmapControl, MeasureControl
from foliplus._config_schema import FOLDER_ARG, ZOOM_RANGE_ARG, FieldSpec
from foliplus.BaseControl import BaseControl


def _controls() -> list[type[BaseControl]]:
    """Every shipped control class, from the package's own public surface."""
    return [
        obj
        for name in foliplus.__all__
        if isinstance(obj := getattr(foliplus, name), type)
        and issubclass(obj, BaseControl)
        and obj is not BaseControl
    ]


def _field_spec(annotation: object) -> FieldSpec | None:
    """The FieldSpec metadata of one Annotated parameter annotation."""
    if get_origin(annotation) is not Annotated:
        return None
    return next(
        (meta for meta in get_args(annotation)[1:] if isinstance(meta, FieldSpec)),
        None,
    )


def _is_distinctive(spec: FieldSpec) -> bool:
    """Whether a FieldSpec copy is a duplicate rather than a coincidence.

    A bare ``ts`` (every string or bool parameter) is not distinctive. A named
    alias, a shape descriptor or a CONFIG key is.
    """
    return (
        spec.name is not None or spec.shape is not None or spec.config_key is not None
    )


def _distinctive(spec: FieldSpec) -> tuple[object, ...]:
    """The metadata two controls must share through one object."""
    return (spec.ts, spec.name, json.dumps(spec.shape, sort_keys=True), spec.config_key)


def _alias_entries() -> list[tuple[str, str, object]]:
    """(control, parameter, annotation) for every distinctive FieldSpec param."""
    entries: list[tuple[str, str, object]] = []
    for control in _controls():
        hints = get_type_hints(control.__init__, include_extras=True)
        for param, annotation in hints.items():
            spec = _field_spec(annotation)
            if spec is not None and _is_distinctive(spec):
                entries.append((control.__name__, param, annotation))
    return entries


def _duplicate_aliases(entries: list[tuple[str, str, object]]) -> list[str]:
    """Controls declaring equal FieldSpec metadata through different objects."""
    groups: dict[tuple[object, ...], list[tuple[str, str, object]]] = {}
    for control, param, annotation in entries:
        spec = _field_spec(annotation)
        assert spec is not None
        groups.setdefault(_distinctive(spec), []).append((control, param, annotation))
    problems: list[str] = []
    for key, group in groups.items():
        first_control, first_param, first_annotation = group[0]
        for control, param, annotation in group[1:]:
            if annotation is not first_annotation:
                problems.append(
                    f"{control}.{param} duplicates {first_control}.{first_param}: {key}"
                )
    return problems


class TestSharedArgumentAliases:
    """One authoritative alias per shared constructor argument."""

    def test_no_control_declares_a_copy_of_a_shared_alias(self):
        entries = _alias_entries()
        # Real scan, not an empty loop: the shared zoom range is in it.
        assert any(
            control == "HeatmapControl"
            and param == "zoom_range"
            and annotation is ZOOM_RANGE_ARG
            for control, param, annotation in entries
        )
        assert _duplicate_aliases(entries) == []

    def test_the_shared_aliases_are_the_ones_the_controls_use(self):
        for control in (HeatmapControl, MeasureControl):
            hints = get_type_hints(control.__init__, include_extras=True)
            assert hints["zoom_range"] is ZOOM_RANGE_ARG
            assert hints["folder"] is FOLDER_ARG

    def test_the_alias_carries_the_schema_facts(self):
        zoom = _field_spec(ZOOM_RANGE_ARG)
        assert zoom is not None
        assert (zoom.ts, zoom.name, zoom.config_key) == (
            "ZoomRange",
            "ZoomRange",
            "zoom_range",
        )
        assert zoom.shape == {"min": "number", "max": "number"}
        assert zoom.note.strip()
        folder = _field_spec(FOLDER_ARG)
        assert folder is not None
        assert (folder.ts, folder.name, folder.shape) == ("string", None, None)
        assert folder.note.strip()

    def test_the_scan_turns_red_on_a_copy(self):
        """Counter-proof: an equal-but-separate annotation is reported."""
        copy = Annotated[
            dict[str, Any] | None,
            FieldSpec(
                ts="ZoomRange",
                name="ZoomRange",
                shape={"min": "number", "max": "number"},
                config_key="zoom_range",
            ),
        ]
        assert copy is not ZOOM_RANGE_ARG
        assert _duplicate_aliases(
            [("A", "zoom_range", copy), ("B", "zoom_range", ZOOM_RANGE_ARG)]
        )
        # The same object declared twice is the target state, not a duplicate.
        assert (
            _duplicate_aliases(
                [
                    ("A", "zoom_range", ZOOM_RANGE_ARG),
                    ("B", "zoom_range", ZOOM_RANGE_ARG),
                ]
            )
            == []
        )
