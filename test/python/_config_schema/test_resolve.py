"""Tests for tag resolution (``foliplus._config_schema.resolve``)."""

from __future__ import annotations

from foliplus._config_schema import (
    COMMON_SCHEMA,
    SUPPORTED_TAGS,
    FieldSpec,
    collect_named_types,
    collect_tags,
    derive_schema,
    verify_tags,
)

from .helper import CONTROL_CLASSES, _derived


class TestSchemaTypes:
    """Every reflected spec resolves to a tag the dump can carry.

    The Python side no longer renders TS type text — the JS emitter
    (``script/build/emit-config-schema.mjs``) does, from the dump's ``ts`` /
    ``name`` / ``shape`` — but it still owes the emitter a known tag or a
    named alias per field. ``verify_tags`` is the dump-time guard for the
    unknown-tag half; this pins that every shipped spec resolves to one.
    """

    def test_all_shared_and_control_specs_resolve_to_a_known_tag(self) -> None:
        specs: list[tuple[str, FieldSpec]] = []
        for name, field in COMMON_SCHEMA.items():
            specs.append((f"COMMON_SCHEMA.{name}", field))

        for name in CONTROL_CLASSES:
            for field_name, field in _derived(name).items():
                specs.append((f"{name}.{field_name}", field))
        assert specs, "no specs collected"
        for where, spec in specs:
            assert spec.ts, f"{where} resolved to an empty tag"
            assert spec.name is not None or spec.ts in SUPPORTED_TAGS | {"union"}, (
                f"{where} resolved to unknown tag {spec.ts!r} with no alias name"
            )

        schemas = [
            COMMON_SCHEMA,
            *(derive_schema(cls) for cls in CONTROL_CLASSES.values()),
        ]
        verify_tags(collect_tags(*schemas), collect_named_types(*schemas))
