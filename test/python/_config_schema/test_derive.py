"""Tests for schema derivation (``foliplus._config_schema.derive``)."""

from __future__ import annotations

import gc
import json
import re
import subprocess
import sys
from collections.abc import Mapping
from enum import Enum, StrEnum
from pathlib import Path
from typing import Annotated, Any, Literal, NotRequired, Required, TypedDict

import pytest


class _Mode(StrEnum):
    """Module-level so a stringized TypedDict annotation can resolve it."""

    COORD = "coord"
    ADDRESS = "address"


import foliplus
from foliplus import (
    BaseControl,
    ExportControl,
    FullscreenControl,
    HeatmapControl,
    LayerControl,
    LocateControl,
    MeasureControl,
    ScaleControl,
    SearchControl,
)
from foliplus._config_schema import (
    COMMON_SCHEMA,
    UNSET,
    FieldSpec,
    ShapeTag,
    config_fields,
    derive_schema,
    derived_control_schemas,
    render_ts_type,
    serialize_schema_json,
    spec_from_annotation,
    validate_shape,
    wire_key,
)
from foliplus._config_schema.export import all_subclasses
from foliplus._declaration import NumberStyle
from foliplus.control.SearchControl import ProviderOverrides

from .helper import (
    CONTROL_CLASSES,
    _default_literal,
    _derived,
    _js_files,
    _py_control_field_sets,
    _read_committed_fixture_defaults,
    _schema_defaults,
    _schema_dict,
    _spec_dict,
    _ts_interface_fields,
    _ts_short_to_control,
    _walk_specs,
    make_indirect_control,
)


def _shipped_control_names() -> set[str]:
    """Names of the shipped controls, found by the recursive walk.

    Shared by the orphan guard and the injection test below so a regression to
    a direct ``BaseControl.__subclasses__()`` read shows up as a missing
    indirect control instead of a silent skip.
    """
    return {
        c.__name__
        for c in all_subclasses(BaseControl)
        if c.__module__.startswith("foliplus.") and not c.__name__.startswith("_")
    }


class _ProbePoint(TypedDict):
    """Module-level probe TypedDict: nested shape reflection needs module globals."""

    x: float


class _ProbeBag(TypedDict, total=False):
    """Module-level probe TypedDict with a nested TypedDict / list / Mapping."""

    name: str
    xs: list[int]
    lookup: Mapping[str, str]
    table: dict[str, int]
    enabled: bool
    nothing: None
    point: _ProbePoint


class TestSchemaCoverage:
    """Every control's signature must reflect to a non-empty schema."""

    def test_every_control_has_schema(self) -> None:
        for name in CONTROL_CLASSES:
            schema = _derived(name)
            assert schema, f"{name} reflected to an empty schema"

    def test_no_orphan_schemas(self) -> None:
        # Every shipped control is a foliplus-module subclass, direct or
        # indirect; reflection covers exactly those, so a name that is neither
        # a subclass nor in CONTROL_CLASSES would be a stale entry.
        shipped = _shipped_control_names()
        orphans = set(CONTROL_CLASSES) - shipped
        assert not orphans, (
            f"CONTROL_CLASSES has entries that are not foliplus-module "
            f"BaseControl subclasses: {sorted(orphans)}"
        )

    def test_every_basecontrol_subclass_has_a_schema(self) -> None:
        # Discover every BaseControl subclass reachable from foliplus and
        # require it to reflect to a non-empty schema. This is what catches a
        # NEW control added without an exportable ``__init__`` parameter —
        # derivation is keyed off the signature, so a control with no
        # signature parameters silently gets an empty ``_config_fields``
        # (nothing to export) and no ``default_js`` rather than a loud error.
        #
        # The control classes live in submodules (``foliplus.FullscreenControl``),
        # so the module check must be a prefix match — the earlier
        # ``== "foliplus"`` excluded every control and made this test a no-op.

        for attr in dir(foliplus):
            obj = getattr(foliplus, attr)
            if (
                isinstance(obj, type)
                and issubclass(obj, BaseControl)
                and obj is not BaseControl
                and obj.__module__.startswith("foliplus.")
            ):
                schema = derive_schema(obj)
                assert schema, (
                    f"foliplus.{obj.__name__} reflected to an empty schema — "
                    f"declare its CONFIG fields as ``__init__`` parameters."
                )


class TestOrphanGuardSeesIndirectSubclasses:
    """The guard's set must come from the recursive walk, not direct children.

    Reverting :func:`_shipped_control_names` to ``BaseControl.__subclasses__()``
    turns this test red: the injected control is an indirect subclass, so the
    direct read cannot see it while the recursive walk can.
    """

    def test_indirect_control_joins_the_shipped_set(self) -> None:
        cls = make_indirect_control(ScaleControl)
        name = cls.__name__
        try:
            assert name not in {c.__name__ for c in BaseControl.__subclasses__()}
            assert name in _shipped_control_names()
        finally:
            del cls
            gc.collect()
            # Symmetric release: dropping the test's last strong reference
            # must also drop the class from the recursive walk, or a schema
            # cache / registry holds it and later tests see a phantom control.
            assert name not in _shipped_control_names(), (
                f"the injected control {name} was not released after the test"
            )


class TestSchemaMatchesConfigFields:
    """Derived ``_config_fields`` must equal the schema's non-runtime keys."""

    @pytest.mark.parametrize("name", sorted(CONTROL_CLASSES))
    def test_schema_keys_match_config_fields(self, name: str) -> None:
        cls = CONTROL_CLASSES[name]
        derived = tuple(cls._config_fields)
        expected = config_fields(_derived(name))
        assert derived == expected, (
            f"{name}._config_fields = {derived!r}\n"
            f"  schema derives    {expected!r}\n"
            f"The tuple is derived from the signature; a mismatch means a "
            f"hand-written _config_fields survived in {name}."
        )

    @pytest.mark.parametrize("name", sorted(CONTROL_CLASSES))
    def test_derivation_is_not_empty_for_controls_with_fields(self, name: str) -> None:
        # Non-vacuity guard: the derivation must not be ground down to an
        # empty tuple. A control whose signature declares at least one
        # exportable parameter must expose it.
        schema = _derived(name)
        exportable = [k for k, f in schema.items() if not f.dynamic]
        if not exportable:
            pytest.skip(f"{name} declares no exportable fields")
        assert CONTROL_CLASSES[name]._config_fields, (
            f"{name} has {len(exportable)} exportable schema fields but an empty "
            f"_config_fields — derivation silently dropped them."
        )

    @pytest.mark.parametrize("name", sorted(CONTROL_CLASSES))
    def test_schema_key_order_matches_config_fields_order(self, name: str) -> None:
        cls = CONTROL_CLASSES[name]
        derived = tuple(cls._config_fields)
        expected = config_fields(_derived(name))
        # Same as the previous test but kept separate so the failure message
        # pins the exact position where ordering diverges.
        for i, (a, b) in enumerate(zip(derived, expected)):
            assert a == b, f"{name}._config_fields[{i}] = {a!r}, schema[{i}] = {b!r}"


class TestConfigKeyCollision:
    """Two parameters may not export the same CONFIG key.

    ``config_key`` is how a Python kwarg (``zoom_range``) reaches CONF under
    the shared name (``zoom_range``). It also makes a silent overwrite possible
    if a second parameter maps onto the same key, so derivation must fail loud
    rather than let one field disappear from ``_config_fields``.
    """

    def test_duplicate_config_key_raises(self) -> None:
        class Collision(BaseControl):
            def __init__(
                self,
                *,
                zoom: Annotated[
                    dict[str, Any] | None,
                    FieldSpec(ts="object", config_key="zoom_range"),
                ] = None,
                zoom_range: Annotated[
                    dict[str, Any] | None,
                    FieldSpec(ts="object", config_key="zoom_range"),
                ] = None,
            ) -> None:
                super().__init__()

        with pytest.raises(ValueError, match="exports CONFIG key 'zoom_range'"):
            derive_schema(Collision)


class TestSchemaDefaultsMatchPython:
    """Every schema `default` must equal the value a default-constructed
    control instance exposes, including explicit null defaults.

    Without this, changing a Python default (e.g. `zoom=15` → `zoom=16`)
    leaves the schema's default stale and the vitest fixture wrong, while
    every name/order test stays green. Runtime-only and dynamic fields are
    skipped — Python has no such attribute. Fields without a declared schema
    default (``UNSET``) are skipped.
    """

    @pytest.mark.parametrize("name", sorted(CONTROL_CLASSES))
    def test_default_constructed_instance_matches_schema(self, name: str) -> None:
        cls = CONTROL_CLASSES[name]
        instance = cls()  # default constructor args only
        for field_name, spec in _derived(name).items():
            if spec.dynamic:
                continue
            if spec.default is UNSET:
                continue
            assert getattr(instance, field_name) == spec.default, (
                f"{name} default {field_name}={getattr(instance, field_name)!r} "
                f"does not match schema default {spec.default!r} — update the "
                f"``__init__`` signature in foliplus/{name}.py."
            )

    @pytest.mark.parametrize("name", sorted(CONTROL_CLASSES))
    def test_explicit_null_defaults_are_serialized(self, name: str) -> None:
        # Regression for the sentinel fix: a field whose real default is None
        # (e.g. SearchControl.provider_config) must carry `default: null` in
        # the dump, not be treated as "no default declared".
        data = json.loads(serialize_schema_json())
        for field_name, spec in _derived(name).items():
            if spec.default is None:
                entry = data["controls"][name][wire_key(field_name)]
                assert "default" in entry and entry["default"] is None, (
                    f"{name}.{field_name} default=None must be serialized as "
                    f"JSON null (got entry without a default key)."
                )


class TestDynamicFields:
    """Dynamic fields are declared in schema but not in _config_fields."""

    def test_dynamic_fields_are_not_in_config_fields(self) -> None:
        for name in CONTROL_CLASSES:
            dynamic_in_schema = [k for k, f in _derived(name).items() if f.dynamic]
            declared = set(CONTROL_CLASSES[name]._config_fields)
            overlap = set(dynamic_in_schema) & declared
            assert not overlap, (
                f"{name} has dynamic fields in schema that are also in "
                f"_config_fields: {sorted(overlap)} — dynamic means Python "
                f"emits them via _extra_config, not as static fields."
            )


class TestRuntimeZeroChange:
    """Rendering CONFIG must not consult the schema at runtime.

    The schema is declaration-only at runtime: ``BaseControl._build_config``
    reads ``self._config_fields`` directly and never touches the schema. The
    tuple is derived once, at class-definition time, from the ``__init__``
    signature, so the emitted CONFIG JSON is unchanged. These tests pin the
    derived values against the tuples each control used to declare by hand.
    """

    def test_control_config_fields_unchanged(self) -> None:
        # Snapshot-style: ``_config_fields`` is now derived from the
        # signature. These tuples must still equal what each control declared
        # by hand before the derivation landed.
        assert FullscreenControl._config_fields == (
            "is_self_hidden",
            "is_others_hidden",
        )
        assert ScaleControl._config_fields == ("is_zoom_shown",)
        assert LocateControl._config_fields == ("zoom",)
        assert LayerControl._config_fields == (
            "is_label_collision_avoided",
            "is_collapsed_on_outside",
            "icon_prefix",
            "folders",
            "roles",
            "is_panel_open",
        )
        # The full tuple for MeasureControl is asserted in the parametrized
        # derivation test above; this is a targeted snapshot for spot-check.
        assert "filename" in MeasureControl._config_fields
        assert "export_format" in MeasureControl._config_fields

    def test_out_of_package_subclass_with_colliding_name_is_not_overwritten(
        self,
    ) -> None:
        # A third-party subclass named the same as a foliplus control must not
        # be silently overwritten by foliplus's signature. The class is defined
        # in this test module, so its ``__module__`` does not start with
        # ``"foliplus."`` — the module guard in ``__init_subclass__`` skips it.
        class SearchControl(BaseControl):
            _config_fields = ("my_own_field",)
            default_js = []

        assert SearchControl._config_fields == ("my_own_field",)
        assert SearchControl.default_js == []

    def test_schema_module_does_not_touch_basecontrol(self) -> None:
        # the `_config_schema` package imports nothing from foliplus.* at module
        # level;
        # importing it must not alter BaseControl's behavior. Verified in a
        # subprocess so this test cannot mutate the test-runner's module state
        # (importlib.reload would redefine BaseControl in place and split class
        # identity).
        repo_root = Path(__file__).resolve().parents[3]
        probe = (
            "import foliplus\n"
            "from foliplus import FullscreenControl\n"
            "assert FullscreenControl._config_fields == ('is_self_hidden', 'is_others_hidden'), \\\n"
            "    FullscreenControl._config_fields\n"
        )
        result = subprocess.run(
            [sys.executable, "-X", "utf8", "-c", probe],
            cwd=repo_root,
            capture_output=True,
            text=True,
            check=False,
        )
        assert result.returncode == 0, (
            f"fresh interpreter failed to import foliplus cleanly:\n"
            f"stdout: {result.stdout}\nstderr: {result.stderr}"
        )

    def test_module_entry_point_dumps_the_schema(self) -> None:
        # The dump is consumed through ``python -m foliplus._config_schema``;
        # the entry point must resolve argparse's gettext import and print the
        # same JSON the in-process call produces. Verified in a subprocess so
        # the test does not depend on the test-runner's ``sys.path``.
        repo_root = Path(__file__).resolve().parents[3]
        result = subprocess.run(
            [sys.executable, "-X", "utf8", "-m", "foliplus._config_schema", "--dump"],
            cwd=repo_root,
            capture_output=True,
            text=True,
            check=False,
        )
        assert result.returncode == 0, result.stderr
        assert json.loads(result.stdout)["version"] == 1


class TestSpecFromAnnotation:
    """``spec_from_annotation`` maps a type annotation to FieldSpec base attrs.

    The automatic half of the schema reflection: a type annotation decides the
    TS tag, Literal values, nullability and (new) a TypedDict's named alias +
    shape. This is what lets a control field drop the handwritten
    ``FieldSpec(ts=..., name=..., shape=...)`` for a type that already carries
    the same facts.
    """

    def test_typeddict_derives_name_and_shape(self) -> None:
        spec = spec_from_annotation(ProviderOverrides | None)
        assert spec.ts == "ProviderOverrides"
        assert spec.name == "ProviderOverrides"
        assert spec.nullable is True
        # Reflected from __annotations__; a total=False TypedDict marks every
        # field optional.
        assert spec.shape == {
            "base_url": (ShapeTag.STRING, "?"),
            "throttle_ms": (ShapeTag.NUMBER, "?"),
            "headers": ({"*": ShapeTag.STRING}, "?"),
        }
        assert spec.values is None

    def test_total_true_typeddict_marks_fields_required(self) -> None:
        # A total=True TypedDict's fields are required: no (leaf, "?") marker.
        class Required(TypedDict):
            name: str
            count: int

        spec = spec_from_annotation(Required)
        assert spec.name == "Required"
        assert spec.shape == {"name": ShapeTag.STRING, "count": ShapeTag.NUMBER}

    def test_typeddict_leaf_kinds(self) -> None:
        # A nested TypedDict, a list, a Mapping and a plain dict each reflect to
        # their shape leaf; bool and None map to their primitive leaves. A list
        # of one primitive is its array leaf (`list[int]` → `array_number`), not
        # a `[number]` list — the leaf is the only spelling that round-trips.
        spec = spec_from_annotation(_ProbeBag)
        assert spec.name == "_ProbeBag"
        assert spec.shape == {
            "name": (ShapeTag.STRING, "?"),
            "xs": (ShapeTag.ARRAY_NUMBER, "?"),
            "lookup": ({"*": ShapeTag.STRING}, "?"),
            "table": ({"*": ShapeTag.NUMBER}, "?"),
            "enabled": (ShapeTag.BOOL, "?"),
            "nothing": (ShapeTag.NULL, "?"),
            "point": ({"x": ShapeTag.NUMBER}, "?"),
        }

    def test_typeddict_nullable_field_derives_a_nullable_leaf(self) -> None:
        # `X | None` no longer fails loud: a primitive value stays a nullable
        # primitive union (`int | None` → `("number", "null")`).
        class T(TypedDict, total=False):
            field: int | None

        assert spec_from_annotation(T).shape == {
            "field": ((ShapeTag.NUMBER, ShapeTag.NULL), "?")
        }

    def test_typeddict_union_field_fails_loud(self) -> None:
        # A multi-branch union that is not `X | None` cannot round-trip the
        # shape grammar, so it fails loud (the author writes
        # FieldSpec(shape=...) instead).
        class Bad(TypedDict, total=False):
            field: int | str

        with pytest.raises(ValueError, match="cannot derive a shape leaf"):
            spec_from_annotation(Bad)

    def test_typeddict_unknown_leaf_fails_loud(self) -> None:
        # An annotation the shape grammar has no leaf for fails loud.
        class Bad(TypedDict, total=False):
            field: bytes

        with pytest.raises(ValueError, match="cannot derive a shape leaf"):
            spec_from_annotation(Bad)

    def test_typeddict_open_value_bag_derives_object_unknown(self) -> None:
        # A bare dict / dict[str, Any] / dict[Any, Any] / Mapping[str, Any] and
        # a bare `object` or `Any` field are the open-ended value bag: no shape
        # to reflect, so the leaf is the open-object tag directly (NOT a
        # `{"*": OBJECT_UNKNOWN}` record, which would wrap it a second time
        # into Record<string, Record<string, unknown>>). These used to fail
        # loud (Any had no leaf); mapping them lets the common `dict[str, Any]`
        # field derive.
        class Bag(TypedDict, total=False):
            any_dict: dict[str, Any]
            bare_dict: dict  # type: ignore[type-arg]  # bare dict is the case under test
            any_any: dict[Any, Any]
            mapping_any: Mapping[str, Any]
            free: object
            anything: Any
            # A concrete value type is NOT an open bag: the leaf stays a
            # `{"*": <leaf>}` record.
            string_map: Mapping[str, str]
            int_dict: dict[str, int]

        spec = spec_from_annotation(Bag)
        assert spec.shape == {
            "any_dict": (ShapeTag.OBJECT_UNKNOWN, "?"),
            "bare_dict": (ShapeTag.OBJECT_UNKNOWN, "?"),
            "any_any": (ShapeTag.OBJECT_UNKNOWN, "?"),
            "mapping_any": (ShapeTag.OBJECT_UNKNOWN, "?"),
            "free": (ShapeTag.OBJECT_UNKNOWN, "?"),
            "anything": (ShapeTag.OBJECT_UNKNOWN, "?"),
            "string_map": ({"*": ShapeTag.STRING}, "?"),
            "int_dict": ({"*": ShapeTag.NUMBER}, "?"),
        }

    def test_typeddict_literal_derives_a_value_tuple(self) -> None:
        # A Literal field derives its values as one tuple; a one-element literal
        # stays the literal `"x"` (not a bare primitive).
        class T(TypedDict, total=False):
            kind: Literal["continuous", "stepped"]
            only: Literal["a"]

        assert spec_from_annotation(T).shape == {
            "kind": (("continuous", "stepped"), "?"),
            "only": (("a",), "?"),
        }

    def test_typeddict_literal_of_primitive_names_keeps_the_union_ambiguity(
        self,
    ) -> None:
        # A Literal whose values are primitive names is indistinguishable from a
        # primitive union by the existing grammar: `Literal["string", "number"]`
        # renders `string | number`, not `"string" | "number"`. Pinned as the
        # documented ambiguity.
        class T(TypedDict, total=False):
            both: Literal["string", "number"]

        assert spec_from_annotation(T).shape == {"both": (("string", "number"), "?")}

    def test_typeddict_enum_derives_member_values(self) -> None:
        # An Enum/StrEnum field derives its member values, consistent with
        # resolve_tag's Enum branch. The enum is module-level so the stringized
        # annotation resolves through get_type_hints.
        class T(TypedDict, total=False):
            mode: _Mode

        assert spec_from_annotation(T).shape == {"mode": (("coord", "address"), "?")}

    def test_typeddict_required_and_not_required_control_optionality(self) -> None:
        # Per-field Required / NotRequired decide optionality; a total=True
        # TypedDict with a NotRequired field and a total=False one with a
        # Required field both honor the per-field wrapper.
        class Mixed(TypedDict, total=True):
            required: Required[str]
            optional: NotRequired[str]

        class Flipped(TypedDict, total=False):
            required: Required[str]
            optional: str

        assert spec_from_annotation(Mixed).shape == {
            "required": ShapeTag.STRING,
            "optional": (ShapeTag.STRING, "?"),
        }
        assert spec_from_annotation(Flipped).shape == {
            "required": ShapeTag.STRING,
            "optional": (ShapeTag.STRING, "?"),
        }

    def test_functional_typeddict_with_enum_keys_derives(self) -> None:
        # A functional TypedDict keyed by StrEnum members (the LayerData form)
        # reflects to the same shape a string-keyed one does — the members are
        # hash-equal to their string values, and the shape's dict keys compare
        # equal either way.
        class ConfKey(StrEnum):
            NAME = "name"
            ROLE = "role"

        T = TypedDict(
            "T",
            {ConfKey.NAME: str, ConfKey.ROLE: NotRequired[Literal["base", "overlay"]]},
        )
        assert spec_from_annotation(T).shape == {
            ConfKey.NAME: ShapeTag.STRING,
            ConfKey.ROLE: (("base", "overlay"), "?"),
        }

    def test_typeddict_annotated_union_form_derives(self) -> None:
        # `Annotated[TypedDict, FieldSpec(...)] | None` (the FieldSpec on the
        # non-null branch, the union outside the Annotated) must derive the
        # TypedDict's name + shape the same way the `Annotated[X | None, ...]`
        # spelling does — _metadata_in's docstring already promised this form,
        # and the reflector must not fail loud on it.
        class Override(TypedDict, total=False):
            base_url: str

        spec = spec_from_annotation(Annotated[Override, FieldSpec(note="n")] | None)
        assert spec.ts == "Override"
        assert spec.name == "Override"
        assert spec.shape == {"base_url": (ShapeTag.STRING, "?")}
        assert spec.nullable is True

    def test_str_enum_derives_literal_union(self) -> None:
        # A StrEnum annotation derives a literal union of its member values,
        # mirroring a bare Literal (values stringified the same way).
        class Mode(StrEnum):
            COORD = "coord"
            ADDRESS = "address"

        spec = spec_from_annotation(Mode)
        assert spec.ts == "union"
        assert spec.values == ("coord", "address")
        assert spec.name is None
        assert spec.nullable is False

    def test_enum_alias_keeps_its_handwritten_name(self) -> None:
        # A named Enum alias carries the TS alias name in the metadata (an Enum
        # has no __name__ to reflect the way a TypedDict does), mirroring the
        # Literal-alias rule: the union values reflect, the name survives.
        class Mode(StrEnum):
            COORD = "coord"
            ADDRESS = "address"

        spec = spec_from_annotation(Annotated[Mode, FieldSpec(name="Mode")])
        assert spec.ts == "union"
        assert spec.values == ("coord", "address")
        assert spec.name == "Mode"
        assert spec.shape is None

    def test_enum_alias_without_name_raises(self) -> None:
        # An Enum inside a FieldSpec without a name cannot name its TS alias —
        # fail loud the same way a nameless Literal alias does.
        class Mode(StrEnum):
            COORD = "coord"
            ADDRESS = "address"

        with pytest.raises(ValueError, match="an Enum alias needs FieldSpec"):
            spec_from_annotation(Annotated[Mode, FieldSpec()])

    def test_typeddict_note_is_metadata_only(self) -> None:
        # A note is not type-derivable: it stays on the caller's metadata, not on
        # the auto spec (derive_schema applies it from the metadata channel).
        spec = spec_from_annotation(
            Annotated[ProviderOverrides | None, FieldSpec(note="override note")]
        )
        assert spec.ts == "ProviderOverrides"
        assert spec.shape == {
            "base_url": (ShapeTag.STRING, "?"),
            "throttle_ms": (ShapeTag.NUMBER, "?"),
            "headers": ({"*": ShapeTag.STRING}, "?"),
        }
        assert spec.note == ""

    def test_explicit_name_and_shape_override_the_typeddict(self) -> None:
        # The escape hatch: an author who wants a different alias name or a
        # hand-written shape writes it explicitly and it wins.
        spec = spec_from_annotation(
            Annotated[
                ProviderOverrides | None,
                FieldSpec(name="ProviderCfg", shape={"base_url": ShapeTag.STRING}),
            ]
        )
        assert spec.name == "ProviderCfg"
        assert spec.shape == {"base_url": ShapeTag.STRING}

    def test_primitive_derives_tag(self) -> None:
        assert spec_from_annotation(str).ts == ShapeTag.STRING
        assert spec_from_annotation(int).ts == ShapeTag.NUMBER
        assert spec_from_annotation(float).ts == ShapeTag.NUMBER
        assert spec_from_annotation(bool).ts == ShapeTag.BOOL

    def test_nullable_union_derives_nullable(self) -> None:
        spec = spec_from_annotation(int | None)
        assert spec.ts == ShapeTag.NUMBER
        assert spec.nullable is True

    def test_literal_derives_union_values(self) -> None:
        spec = spec_from_annotation(Literal["a", "b"])
        assert spec.ts == "union"
        assert spec.values == ("a", "b")
        assert spec.name is None

    def test_list_derives_array_tag(self) -> None:
        spec = spec_from_annotation(list[str])
        assert spec.ts == ShapeTag.ARRAY_STRING
        assert spec.name is None

    def test_a_named_literal_alias_keeps_its_handwritten_name(self) -> None:
        # A Literal alias has no __name__ on the type, so the alias name is not
        # derivable — it must be carried by the metadata (the pre-change
        # behavior). Pin that the name survives and the union values reflect.
        spec = spec_from_annotation(
            Annotated[NumberStyle, FieldSpec(name="NumberStyle")]
        )
        assert spec.ts == "union"
        assert spec.name == "NumberStyle"
        assert spec.values is not None
        assert spec.shape is None

    def test_typeddict_explicit_ts_wins(self) -> None:
        # An explicit ts on the metadata overrides the derived named-alias tag;
        # name and shape still reflect from the TypedDict.
        spec = spec_from_annotation(
            Annotated[_ProbePoint, FieldSpec(ts=ShapeTag.OBJECT)]
        )
        assert spec.ts == ShapeTag.OBJECT
        assert spec.name == "_ProbePoint"
        assert spec.shape == {"x": ShapeTag.NUMBER}

    def test_nested_metadata_union_form_reads_note(self) -> None:
        # `Annotated[X, FieldSpec] | None` (FieldSpec inside the union's non-null
        # branch) is the other legal metadata placement. derive_schema reads it
        # through _metadata_in's union recursion; the note survives.
        class Probe(BaseControl):
            def __init__(
                self,
                *,
                extra: Annotated[dict[str, str], FieldSpec(ts="object", note="n")]
                | None = None,
            ) -> None:
                super().__init__()
                self.extra = extra

        schema = derive_schema(Probe)
        assert schema["extra"].ts == "object"
        assert schema["extra"].note == "n"
        assert schema["extra"].nullable is True
