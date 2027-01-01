"""Compose the schema into its JSON dump and the model-side collections."""

from __future__ import annotations

import hashlib
import json
from collections import deque
from functools import cache
from typing import TYPE_CHECKING, Any

import foliplus

from .derive import derive_schema
from .spec import COMMON_SCHEMA, ControlSchema, FieldSpec
from .tag import UNSET, tag_vocabulary, verify_tags
from .wire import wire_key, wire_value

if TYPE_CHECKING:
    from ..BaseControl import BaseControl


def all_subclasses(base: type) -> list[type]:
    """Every subclass of ``base``, recursively, once each, in discovery order.

    ``type.__subclasses__`` lists only *direct* children, so a control that
    specializes another control (``class FancyScale(ScaleControl)``) is
    invisible to a one-level walk even though ``BaseControl.__init_subclass__``
    already built its schema. The walk is breadth-first over
    ``__subclasses__`` order, which keeps the result deterministic; ``seen``
    makes a diamond (``Leaf(Left, Right)`` with both under ``Root``) yield
    ``Leaf`` once.

    Parameters
    ----------
    base : type
        Root of the walk. It is not included in the result.

    Returns
    -------
    list of type
        Reachable subclasses, ``base`` excluded, in breadth-first order.
    """
    found: list[type] = []
    seen: set[type] = set()
    pending = deque([base])
    while pending:
        cls = pending.popleft()
        children: list[type] = cls.__subclasses__()
        for sub in children:
            if sub in seen:
                continue
            seen.add(sub)
            found.append(sub)
            pending.append(sub)
    return found


def derived_control_schemas(
    base: type[BaseControl],
) -> list[tuple[str, ControlSchema]]:
    """Reflect every shipped control, returning ``(name, schema)`` pairs."""
    return [
        (c.__name__, derive_schema(c))
        for c in sorted(
            (
                c
                for c in all_subclasses(base)
                if c.__module__.startswith("foliplus.")
                and not c.__name__.startswith("_")
            ),
            key=lambda c: c.__name__,
        )
    ]


def collect_tags(*schemas: ControlSchema) -> set[str]:
    """Every tag appearing in ``schemas`` (for :func:`verify_tags`).

    Empty tags (metadata-only FieldSpecs where the reflector decides the
    tag) are skipped — they are not type names and must not be checked
    against :data:`SUPPORTED_TAGS`.
    """
    return {spec.ts for schema in schemas for spec in schema.values() if spec.ts}


def collect_named_types(*schemas: ControlSchema) -> set[str]:
    """Every generated alias name across ``schemas`` (for :func:`verify_tags`).

    ``FieldSpec.name`` values are the types the generator emits as aliases in
    ``config-schema.ts`` — the "second half" of the tag universe alongside
    primitives/base-objects/imports.
    """
    return {spec.name for schema in schemas for spec in schema.values() if spec.name}


def serialize_schema_fields(schema: ControlSchema) -> dict[str, dict[str, Any]]:
    """Convert one ControlSchema to a JSON-friendly dict of field dicts.

    Drops the Python-only ``item`` field the generators don't need; ``note`` is
    kept so the generated TS carries docstrings. ``shape`` and ``name`` are
    emitted when set: they carry the descriptor the generator needs to emit a
    named alias in ``config-schema.ts``, and the field's TS type renders as
    the name.

    The top-level key of each entry is the wire name the TS side reads, so it
    is mapped through :func:`wire_key` (snake_case → camelCase). The entry's
    own metadata keys (``ts``, ``shape``, ...) and the value dictionaries under
    them are not wire names and stay as declared — a value dict key such as
    ``data[].is_shown`` keeps its snake_case spelling.
    """
    out: dict[str, dict[str, Any]] = {}
    for name, spec in schema.items():
        entry: dict[str, Any] = {
            "ts": spec.ts,
            "optional": spec.optional,
            "nullable": spec.nullable,
            "dynamic": spec.dynamic,
        }
        if spec.values is not None:
            entry["values"] = list(spec.values)
        if spec.value_dict:
            # A value-dict field keeps its shape keys snake_case on the wire
            # (the author chose those names); emitted so the case guard can
            # skip the wire conversion for exactly this field.
            entry["value_dict"] = True
        if spec.note:
            entry["note"] = spec.note
        if spec.default is not UNSET:
            entry["default"] = spec.default
        if spec.shape is not None:
            # A shape's named keys are the nested wire keys the TS side reads
            # (``data[].is_shown``, ``fill_author.per_feature``), so they are
            # walked through wire_value to the camelCase form — except for a
            # value-dict field (provider_config), whose keys are author-chosen
            # names and keep the declared snake_case spelling.
            entry["shape"] = wire_value(spec.shape, skip=spec.value_dict)
        if spec.name is not None:
            # The alias name is a TS type name (PascalCase), never a wire key,
            # so wire_key is a no-op here — applied unconditionally so the
            # two exits of the contract stay in lockstep.
            entry["name"] = wire_key(spec.name)
        out[wire_key(name)] = entry
    return out


def serialize_schema_json() -> str:
    """Serialize the whole schema table to JSON (deterministic, not key-sorted).

    Order comes from construction order — controls sorted by class name, fields
    in signature order, tag tables in enum order, literal lists in declaration
    order — not from ``sort_keys`` (the dump uses ``sort_keys=False`` so wire
    order is preserved). Byte stability across processes is guarded by
    ``test_dump_is_byte_identical_across_hash_seeds``.

    The dumped shape is what pytest consumes as the schema source of truth,
    and what the manual emitters (``script/build/emit-config-schema.mjs``,
    ``script/build/emit-component-registry.mjs`` and
    ``test/js/script/emit-config-fixture.mjs``) read when regenerating the
    committed TS artifacts. Kept stable: adding a new ``FieldSpec`` attribute
    is a schema version bump, not a silent change.

    Every tag is checked against the union of :data:`SUPPORTED_TAGS` and the
    set of generated alias names (:func:`verify_tags`) so a tag that renders
    to a type name ``config-schema.ts`` does not declare fails here rather
    than as an unimported type in the generated TS.

    Must not touch ``sys.path`` or ``sys.modules``: in-process callers (pytest)
    already hold a live ``foliplus`` import, and re-importing the package would
    hand the reflector a second ``FieldSpec`` class — the ``isinstance`` check
    in :func:`field_spec_in` would then stop finding the ``Annotated``
    metadata and every typed field would fail to resolve. Path pinning for
    script mode lives in ``__main__`` below.
    """
    control_schemas = derived_control_schemas(foliplus.BaseControl)
    payload = {
        "version": 1,
        # The tag-render and import tables the JS generator consumes. Carried
        # in the dump so script/build/emit-config-schema.mjs reads them from
        # here (Python single source) instead of hand-writing a mirror. See
        # tag_vocabulary for the four entries.
        "tags": tag_vocabulary(),
        "common": serialize_schema_fields(COMMON_SCHEMA),
        "controls": {
            name: serialize_schema_fields(schema) for name, schema in control_schemas
        },
    }
    verify_tags(
        collect_tags(COMMON_SCHEMA, *(s for _, s in control_schemas)),
        collect_named_types(COMMON_SCHEMA, *(s for _, s in control_schemas)),
    )
    return json.dumps(payload, indent=2, ensure_ascii=False, sort_keys=False) + "\n"


@cache
def compute_schema_fingerprint() -> str:
    """Stable short fingerprint of the whole CONFIG schema dump.

    SHA-256 over :func:`serialize_schema_json` (deterministic; see it for what
    guarantees the order),
    truncated to 12 hex characters so it is readable in a rendered page and
    small enough to stamp on every page that carries the runtime.

    This is the value ``foliplus._asset._build_shared_header()`` writes as
    ``window.foliplus.contractFingerprint`` in the page's shared header: two
    pages built from different schema generations can be told apart at a
    glance, which is what distinguishes "the panel ignores this option" from
    "the panel was built against a different contract". The fingerprint is of
    the *dump*, so bumping ``payload["version"]`` or adding a ``FieldSpec``
    attribute changes it — both are schema changes by design.

    Cached for the process lifetime: the schema table is immutable after import,
    so a test that (hypothetically) mutates it must call ``cache_clear()`` —
    production never needs to.
    """
    return hashlib.sha256(serialize_schema_json().encode("utf-8")).hexdigest()[:12]
