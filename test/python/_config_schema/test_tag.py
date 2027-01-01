"""Tests for the CONFIG tag grammar (``foliplus._config_schema.tag``)."""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Annotated, Any, Literal

import pytest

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
    SHAPE_PRIMITIVES,
    SUPPORTED_TAGS,
    UNSET,
    FieldSpec,
    ShapeTag,
    config_fields,
    derive_schema,
    derived_control_schemas,
    serialize_schema_json,
    tag_vocabulary,
    validate_shape,
)
from foliplus._config_schema.tag import FOREIGN_TAGS, IMPORTS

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
)


class TestShapeTag:
    """The shape-tag vocabulary is one StrEnum, not scattered magic strings.

    A member is a ``str`` subclass, so it is usable as a dict key, JSON value
    and comparison target — the serialized schema is byte-identical to the old
    bare-string tags. This pins the vocabulary and that a member round-trips
    as its string value.
    """

    def test_members_are_the_shape_tag_strings(self) -> None:
        assert ShapeTag.STRING.value == "string"
        assert ShapeTag.NUMBER.value == "number"
        assert ShapeTag.BOOL.value == "bool"
        assert ShapeTag.NULL.value == "null"
        assert ShapeTag.OBJECT.value == "object"
        assert ShapeTag.OBJECT_UNKNOWN.value == "object_unknown"

    def test_member_is_a_str_subclass(self) -> None:
        assert isinstance(ShapeTag.STRING, str)
        assert str(ShapeTag.STRING) == "string"
        # A member is hash-equal to its plain string, so it is usable as a dict
        # key and membership/JSON round-trips as the bare string.
        table: dict[str, int] = {ShapeTag.STRING: 1}
        assert table["string"] == 1
        assert json.loads(json.dumps(ShapeTag.STRING)) == "string"

    def test_shape_tag_members_validate(self) -> None:
        # A ShapeTag member is a legal shape leaf and a legal ts tag.
        validate_shape({"field": ShapeTag.STRING}, "T")
        validate_shape({"bag": {"*": ShapeTag.OBJECT_UNKNOWN}}, "T")

    def test_members_carry_their_ts_render_and_leaf_legality(self) -> None:
        # Each member self-holds its TS render and whether it is a legal shape
        # leaf — the single source of truth the derived tables and the JS
        # mirror check against. OBJECT_UNKNOWN / ARRAY_NUMBER are leaves that
        # render as Record<string, unknown> / number[].
        expected = {
            ShapeTag.STRING: ("string", True),
            ShapeTag.NUMBER: ("number", True),
            ShapeTag.BOOL: ("boolean", True),
            ShapeTag.NULL: ("null", True),
            ShapeTag.ANY: ("unknown", False),
            ShapeTag.OBJECT: ("Record<string, unknown>", False),
            ShapeTag.OBJECT_STRING: ("Record<string, string>", False),
            ShapeTag.OBJECT_NESTED: (
                "Record<string, Record<string, string>>",
                False,
            ),
            ShapeTag.OBJECT_UNKNOWN: ("Record<string, unknown>", True),
            ShapeTag.ARRAY_STRING: ("string[]", True),
            ShapeTag.ARRAY_NUMBER: ("number[]", True),
            ShapeTag.ARRAY_UNKNOWN: ("unknown[]", False),
        }
        assert {m: (m.ts, m.is_shape_leaf) for m in ShapeTag} == expected
        assert ShapeTag.leaf_tags() == frozenset(
            m for m, (_, leaf) in expected.items() if leaf
        )

    def test_supported_tags_covers_every_member_and_the_foreign_names(self) -> None:
        # SUPPORTED_TAGS derives from the enum, so every member — including
        # OBJECT_UNKNOWN / ARRAY_NUMBER, which the old hand-written tables
        # missed — and the non-enum names are valid FieldSpec.ts tags.
        for member in ShapeTag:
            assert member in SUPPORTED_TAGS
        assert "ControlPosition" in SUPPORTED_TAGS
        assert "string | CustomProvider" in SUPPORTED_TAGS
        assert "NormalizerSpec" in SUPPORTED_TAGS

    def test_shape_primitives_derives_from_the_leaf_members(self) -> None:
        # SHAPE_PRIMITIVES is exactly the leaf members plus the imported
        # NormalizerSpec name — a non-leaf member is never a shape leaf.
        assert ShapeTag.leaf_tags() <= SHAPE_PRIMITIVES
        assert "NormalizerSpec" in SHAPE_PRIMITIVES
        for member in ShapeTag:
            if member.is_shape_leaf:
                assert member in SHAPE_PRIMITIVES
            else:
                assert member not in SHAPE_PRIMITIVES

    def test_tag_vocabulary_exports_each_shape_leaf_with_its_render(self) -> None:
        # The dump's `tags.shapePrimitives` is the single source the JS
        # generator consumes: every shape leaf (the enum's leaf members plus
        # NormalizerSpec) maps to the TS render it emits. A leaf must never be
        # dropped or re-rendered silently on the JS side.
        vocab = tag_vocabulary()
        leaves = vocab["shapePrimitives"]
        assert set(leaves) == SHAPE_PRIMITIVES
        for member in ShapeTag:
            if member.is_shape_leaf:
                assert leaves[member.value] == member.ts
        assert leaves["NormalizerSpec"] == "NormalizerSpec"

    def test_dump_carries_the_tag_vocabulary(self) -> None:
        # The dump (what the JS generator reads) embeds the vocabulary, so the
        # generator never has to hand-write a shape-leaf mirror.
        dump = json.loads(serialize_schema_json())
        assert dump["tags"] == tag_vocabulary()

    def test_tag_vocabulary_exports_every_render_import_and_foreign_tag(self) -> None:
        # The full tag → TS render table, the import table and the foreign tag
        # list are exported too: the JS generator keeps no copy of any of them,
        # so a new tag or a changed import is a single Python-side edit.
        vocab = tag_vocabulary()
        assert vocab["renders"] == {m.value: m.ts for m in ShapeTag}
        assert list(vocab["renders"]) == [m.value for m in ShapeTag]
        assert vocab["foreignTags"] == sorted(FOREIGN_TAGS)
        assert vocab["imports"] == IMPORTS

    def test_tag_vocabulary_order_is_not_hash_seed_dependent(self) -> None:
        # Every table is built in definition order (enum order, sorted
        # frozenset, dict insertion order); a set-driven table would reorder
        # under a different PYTHONHASHSEED and break the byte-stable dump.
        vocab = tag_vocabulary()
        assert list(vocab) == ["shapePrimitives", "renders", "foreignTags", "imports"]
        assert vocab["foreignTags"] == sorted(vocab["foreignTags"])
        assert vocab["shapePrimitives"]["NormalizerSpec"] == "NormalizerSpec"

    def test_object_unknown_and_array_number_are_valid_ts_tags(self) -> None:
        # These two were legal shape leaves but absent from the old
        # TS_OBJECTS / SUPPORTED_TAGS tables, so FieldSpec(ts=...) rejected
        # them and the renderer did not know them. They are members now, so
        # they construct and carry their own TS render (the JS emitter reads
        # that render from tag_vocabulary).
        spec = FieldSpec(ShapeTag.OBJECT_UNKNOWN)
        assert spec.ts == "object_unknown"
        assert ShapeTag.OBJECT_UNKNOWN.ts == "Record<string, unknown>"
        assert (
            tag_vocabulary()["renders"]["object_unknown"] == "Record<string, unknown>"
        )
        spec2 = FieldSpec(ShapeTag.ARRAY_NUMBER)
        assert spec2.ts == "array_number"
        assert ShapeTag.ARRAY_NUMBER.ts == "number[]"
        assert tag_vocabulary()["renders"]["array_number"] == "number[]"

    def test_from_python_maps_annotations_the_reflector_decides(self) -> None:
        # ``from_python`` is the reflector's "annotation → tag" rule for the
        # annotations it can decide alone: a primitive, a ``list[T]`` item type
        # or a ``dict[K, V]`` pair. The list rules mirror ``shape._shape_leaf``
        # (a list of one number is ``number[]``), so both reflection paths agree
        # on the array tags; the dict rules keep the old table's pairs. An
        # unlisted array item / dict value keeps the open-ended tag.
        assert ShapeTag.from_python(str) is ShapeTag.STRING
        assert ShapeTag.from_python(int) is ShapeTag.NUMBER
        assert ShapeTag.from_python(float) is ShapeTag.NUMBER
        assert ShapeTag.from_python(bool) is ShapeTag.BOOL
        assert ShapeTag.from_python(list[str]) is ShapeTag.ARRAY_STRING
        assert ShapeTag.from_python(list[int]) is ShapeTag.ARRAY_NUMBER
        assert ShapeTag.from_python(list[float]) is ShapeTag.ARRAY_NUMBER
        assert ShapeTag.from_python(list[Any]) is ShapeTag.ARRAY_UNKNOWN
        # No ARRAY_BOOL tag exists, so a bool list keeps the open-ended tag.
        assert ShapeTag.from_python(list[bool]) is ShapeTag.ARRAY_UNKNOWN
        assert ShapeTag.from_python(dict[str, str]) is ShapeTag.OBJECT_STRING
        assert ShapeTag.from_python(dict[str, dict]) is ShapeTag.OBJECT_NESTED
        assert ShapeTag.from_python(dict[str, Any]) is ShapeTag.OBJECT
        assert ShapeTag.from_python(dict[Any, Any]) is ShapeTag.OBJECT
        # dict[str, int] has no ``{"*": number}`` tag (that is a shape
        # descriptor, not a tag), so it keeps the open-object tag.
        assert ShapeTag.from_python(dict[str, int]) is ShapeTag.OBJECT

    def test_from_python_returns_none_for_the_richer_reflection_paths(self) -> None:
        # A hint the tag rule cannot decide alone falls through to the richer
        # paths: Literal / Enum / Annotated / TypedDict / ``X | None``.
        assert ShapeTag.from_python(Literal["a", "b"]) is None
        assert ShapeTag.from_python(int | None) is None
        assert ShapeTag.from_python(Annotated[str, "meta"]) is None
        assert ShapeTag.from_python(dict) is None


class TestShapeConvention:
    """A shape-driven alias carries its descriptor in the schema.

    Every field that names a generated alias (``FieldSpec.name``) renders as
    ``name`` rather than a primitive, so the alias needs a definition: either a
    ``shape`` descriptor, or — for a literal union like ``NumberStyle`` — the
    ``values`` the union renders from. A named field with neither would render
    a type name nothing defines. ``ts`` sits alongside ``name`` for a
    shape-driven alias by convention, so a ``ts`` is not itself a violation.
    """

    @pytest.mark.parametrize("name", sorted(CONTROL_CLASSES))
    def test_named_fields_have_something_to_render(self, name: str) -> None:
        bad = []
        for field, spec in _derived(name).items():
            if spec.name is not None and not spec.shape and not spec.values:
                bad.append(f"{name}.{field}: name={spec.name!r} with no shape")
        assert not bad, "\n".join(bad)


class TestValidateShape:
    """The shape-descriptor grammar: valid shapes pass, bad ones fail loudly.

    Every error names the path it failed at, so an author fixing a typo knows
    which key to touch. These are the branches :func:`validate_shape` raises
    in — without them the validator would be untested outside the happy path.
    """

    VALID_SHAPES: list[object] = [
        "string",
        {"a": "number", "b": "bool", "c": "null"},
        {"*": "string"},
        {"items": [{"x": "number"}]},
        {"tags": ("auto", "int", "comma")},
        {"params": {"*": ("string", "number")}},
        {"only": ("string",)},
        {"a": ("string", "?")},
        {"nested": {"inner": {"deep": "string"}}},
        {"matrix": [["string"]]},
        {"normalize": ("NormalizerSpec", "?")},
        # The author scale (LayerData[].fill_author.scale): vmin/vmax are
        # optional keys, so a scale that carries them and one that omits them
        # are both legal shapes - the optional marker renders them as
        # vmin?: number / vmax?: number and the missing-key case stays valid.
        {
            "scale": {
                "kind": ("continuous", "stepped"),
                "vmin": ("number", "?"),
                "vmax": ("number", "?"),
            }
        },
        {"scale": {"kind": ("continuous", "stepped")}},
    ]

    @pytest.mark.parametrize("shape", VALID_SHAPES)
    def test_valid_shapes_pass(self, shape: object) -> None:
        validate_shape(shape, "T")

    @pytest.mark.parametrize(
        ("shape", "message"),
        [
            ("int", "unknown primitive"),
            (("string", "?"), "optional marker"),
            (("a", 1), "union elements must be strings"),
            ([], "empty array"),
            ({"*": "string", "b": "string"}, "key cannot be mixed"),
            ({"1abc": "string"}, "not a valid JS identifier"),
            (42, "unknown shape type"),
            ({"ok": 42}, "unknown shape type"),
            (
                [{"a": "string"}, {"b": "string"}],
                "array shape must have exactly one element",
            ),
            (
                {"rows": [{"a": "string"}, "string"]},
                "array shape must have exactly one element",
            ),
        ],
    )
    def test_bad_shapes_name_the_problem(self, shape: object, message: str) -> None:
        with pytest.raises(ValueError, match=message):
            validate_shape(shape, "T")

    def test_object_unknown_is_a_leaf_for_open_value_bags(self) -> None:
        # LayerData[].filter carries the normalised filter AST, whose inner shape
        # is arbitrary. The grammar has no inline open-object tag, so the leaf
        # renders as Record<string, unknown> (mirrored by SHAPE_PRIMITIVES in
        # script/build/emit-config-schema.mjs).
        validate_shape({"filter": (("object_unknown", "null"), "?")}, "T")

    def test_none_is_a_no_op(self) -> None:
        # None is only reachable from callers that guard first; it must not
        # raise, so a descriptor that resolves to None is harmless.
        validate_shape(None, "T")

    def test_error_reports_the_path(self) -> None:
        with pytest.raises(ValueError, match=r"T\.a\.bad"):
            validate_shape({"a": {"bad": 42}}, "T")

    def test_union_kind_is_carried_in_content_not_the_container(self) -> None:
        # A tuple of primitive names is a primitive union (`string | number`);
        # a tuple of anything else is a literal union. The validator accepts
        # both and cannot tell them apart — JSON flattens tuples into lists, so
        # both descriptors reach the generator byte-for-byte alike and it must
        # decide by content. Asserting the round trip pins that: a dump which
        # coerced the tuples would destroy the very signal the renderer reads.
        primitive = {"params": {"*": ("string", "number")}}
        literal = {"role": ("base", "overlay")}
        validate_shape(primitive, "T")
        validate_shape(literal, "T")
        assert json.loads(json.dumps(primitive)) == {
            "params": {"*": ["string", "number"]}
        }
        assert json.loads(json.dumps(literal)) == {"role": ["base", "overlay"]}

    def test_mixed_literal_null_union_round_trips(self) -> None:
        # A literal union may mix one literal with null (the method field of
        # the author scale: "equal" or null). null is a primitive name, so the
        # generator renders it unquoted beside the quoted literal — the
        # validator must accept the descriptor and the round trip must not
        # coerce the null into a string.
        mixed = {"method": ("equal", "null")}
        validate_shape(mixed, "T")
        assert json.loads(json.dumps(mixed)) == {"method": ["equal", "null"]}

    def test_shape_without_a_name_has_no_emitting_target(self) -> None:
        with pytest.raises(ValueError, match="requires FieldSpec.name"):
            FieldSpec(shape={"a": "string"})
