"""The shared constructor-argument aliases: one object, used by every control.

A FieldSpec alias copied into two control signatures is a silent second
source: the generated TS contract keeps the first copy's type while the second
control validates a different shape. These tests pin the shared aliases and
prove the scan that finds equal-but-separate copies really goes RED.
"""

from __future__ import annotations

from dataclasses import fields, replace
from typing import Annotated, get_args, get_origin, get_type_hints

import foliplus
from foliplus import HeatmapControl, MeasureControl
from foliplus._config_schema import FOLDER_ARG, UNSET, ZOOM_RANGE_ARG, FieldSpec
from foliplus._config_schema.arg_alias import ZoomRange
from foliplus.BaseControl import BaseControl


def _discovered_controls() -> set[type[BaseControl]]:
    """Every shipped control, by the same rule the schema dump uses.

    Recursive subclasses, not ``foliplus.__all__``: a control missing from the
    public surface must still be scanned. Classes a test defines are excluded
    by module and name, exactly like ``derived_control_schemas``.
    """
    found: set[type[BaseControl]] = set()
    pending = [BaseControl]
    seen: set[type[BaseControl]] = set()
    while pending:
        for child in pending.pop().__subclasses__():
            if child in seen:
                continue
            seen.add(child)
            if child.__module__.startswith(
                "foliplus."
            ) and not child.__name__.startswith("_"):
                found.add(child)
            pending.append(child)
    return found


def _exported_controls() -> set[type[BaseControl]]:
    """The control classes the package's public surface exports."""
    return {
        obj
        for name in foliplus.__all__
        if isinstance(obj := getattr(foliplus, name), type)
        and issubclass(obj, BaseControl)
        and obj is not BaseControl
    }


def _universe_problems(
    discovered: set[type[BaseControl]], exported: set[type[BaseControl]]
) -> list[str]:
    """Controls one side has and the other does not, sorted by name."""
    return sorted(control.__name__ for control in discovered ^ exported)


def _controls() -> list[type[BaseControl]]:
    """The scan universe: every discovered control, sorted by name."""
    return sorted(_discovered_controls(), key=lambda control: control.__name__)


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


#: The FieldSpec fields that decide an argument's CONFIG contract. ``note`` is
#: excluded on purpose: it is prose, and two copies of one fact may word it
#: differently (the folder / ZoomRange drift) - unifying the text is the fix,
#: not a reason to stop reporting the copy. Derived from the dataclass, so a new
#: FieldSpec field participates without an edit here.
_KEY_FIELDS = tuple(field.name for field in fields(FieldSpec) if field.name != "note")


def _freeze(value: object) -> object:
    """A hashable, order-insensitive form of one FieldSpec field value."""
    if isinstance(value, dict):
        return tuple(sorted((str(key), _freeze(item)) for key, item in value.items()))
    if isinstance(value, (list, tuple)):
        return tuple(_freeze(item) for item in value)
    return value


def _spec_identity(annotation: object) -> tuple[object, ...] | None:
    """Full identity of one Annotated FieldSpec annotation, or None.

    Every FieldSpec field except ``note`` counts, and so does the base type the
    ``Annotated`` wraps: a copy that differs in ``optional``, ``nullable``,
    ``values`` or ``item`` is a different argument, not a duplicate, and
    sharing it would silently change required/optional.
    """
    if get_origin(annotation) is not Annotated:
        return None
    args = get_args(annotation)
    spec = next((meta for meta in args[1:] if isinstance(meta, FieldSpec)), None)
    if spec is None:
        return None
    return (repr(args[0]), *(_freeze(getattr(spec, name)) for name in _KEY_FIELDS))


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
    """Controls declaring equal FieldSpec facts through different objects."""
    groups: dict[tuple[object, ...], list[tuple[str, str, object]]] = {}
    for control, param, annotation in entries:
        identity = _spec_identity(annotation)
        assert identity is not None
        groups.setdefault(identity, []).append((control, param, annotation))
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

    def test_the_alias_base_types_and_flags_are_pinned(self):
        # The base type is what a caller sees; a nullable -> non-nullable edit
        # inside arg_alias.py must not stay green.
        assert get_args(ZOOM_RANGE_ARG)[0] == ZoomRange | None
        assert get_args(FOLDER_ARG)[0] == str | None
        for alias in (ZOOM_RANGE_ARG, FOLDER_ARG):
            spec = _field_spec(alias)
            assert spec is not None
            assert (spec.optional, spec.nullable, spec.values, spec.item) == (
                False,
                False,
                None,
                None,
            )
            assert (spec.dynamic, spec.default) == (False, UNSET)

    def test_the_alias_carries_the_schema_facts(self):
        zoom = _field_spec(ZOOM_RANGE_ARG)
        assert zoom is not None
        # ts/name/shape now derive from the ZoomRange TypedDict (the alias
        # carries only what a type cannot express: the CONFIG key and the
        # note). The generated schema is unchanged either way.
        assert (zoom.ts, zoom.name, zoom.shape) == ("", None, None)
        assert zoom.config_key == "zoom_range"
        assert zoom.note.strip()
        folder = _field_spec(FOLDER_ARG)
        assert folder is not None
        # ts="" is the "no override" sentinel: the reflector derives "string"
        # from `str | None`. The alias carries only what a type cannot express
        # (the note); the type tag is the type's own decision.
        assert (folder.ts, folder.name, folder.shape) == ("", None, None)
        assert folder.note.strip()

    def test_the_identity_is_derived_from_every_field(self):
        # No hand-kept list: every dataclass field but the prose note counts.
        assert set(_KEY_FIELDS) == {field.name for field in fields(FieldSpec)} - {
            "note"
        }

    def test_a_copy_differing_in_a_contract_field_is_not_a_duplicate(self):
        """A copy that changes required/optional or the type is not a duplicate."""
        spec = _field_spec(ZOOM_RANGE_ARG)
        assert spec is not None
        base = get_args(ZOOM_RANGE_ARG)[0]
        for changed in (
            replace(spec, optional=True),
            replace(spec, nullable=True),
            replace(spec, ts="union", values=("probe",)),
            replace(spec, item="string"),
            replace(spec, dynamic=True),
            replace(spec, default="probe"),
        ):
            copy = Annotated[base, changed]
            assert (
                _duplicate_aliases(
                    [("A", "zoom_range", ZOOM_RANGE_ARG), ("B", "zoom_range", copy)]
                )
                == []
            ), changed

    def test_a_copy_differing_only_in_note_is_still_a_duplicate(self):
        """The note is prose: the same facts worded differently are one fact."""
        spec = _field_spec(ZOOM_RANGE_ARG)
        assert spec is not None
        copy = Annotated[get_args(ZOOM_RANGE_ARG)[0], replace(spec, note="other words")]
        assert _duplicate_aliases(
            [("A", "zoom_range", ZOOM_RANGE_ARG), ("B", "zoom_range", copy)]
        )

    def test_the_universe_is_the_whole_control_tree(self):
        discovered = _discovered_controls()
        exported = _exported_controls()
        # Never an empty scan, and the public surface and the tree agree.
        assert discovered
        assert _universe_problems(discovered, exported) == []

    def test_the_universe_check_turns_red_on_a_missing_control(self):
        """Counter-proof: a control only one side knows is reported."""
        assert _universe_problems(
            {HeatmapControl}, {HeatmapControl, MeasureControl}
        ) == ["MeasureControl"]
        assert (
            _universe_problems(
                {HeatmapControl, MeasureControl}, {HeatmapControl, MeasureControl}
            )
            == []
        )

    def test_the_scan_turns_red_on_a_copy(self):
        """Counter-proof: an equal-but-separate annotation is reported."""
        copy = Annotated[
            ZoomRange | None,
            FieldSpec(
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
