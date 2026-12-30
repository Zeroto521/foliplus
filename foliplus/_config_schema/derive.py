"""Reflect a control __init__ into a ControlSchema (and its config fields)."""

from __future__ import annotations

import inspect
from types import UnionType
from typing import (
    TYPE_CHECKING,
    Annotated,
    Any,
    Union,
    get_args,
    get_origin,
    get_type_hints,
)

from .resolve import resolve_tag
from .shape import _is_typeddict, _typeddict_shape
from .spec import (
    COMMON_PARAMS,
    ControlSchema,
    FieldSpec,
    field_spec_in,
    is_nullable,
    resolve_union_branch,
)
from .tag import UNSET

if TYPE_CHECKING:
    from ..BaseControl import BaseControl


def is_json_serializable(value: Any) -> bool:
    """Return ``True`` when ``value`` can be held by the vitest fixture.

    The fixture is JSON; anything else a default could be (an enum member, a
    bound method, a path) would have to be serialized by hand, so the dump
    fails loud rather than emitting a non-JSON default.
    """
    return (
        value is None
        or isinstance(value, (str, int, float, bool))
        or (isinstance(value, list) and all(is_json_serializable(v) for v in value))
        or (
            isinstance(value, dict)
            and all(is_json_serializable(v) for v in value.values())
        )
    )


# ── Annotation → FieldSpec derivation ────────────────────────────────────
# The automatic half of the schema reflection: everything a Python type
# annotation alone can decide — the TS tag, a Literal's union values,
# nullability, and (new) the named alias + shape of a TypedDict. The caller's
# FieldSpec metadata sits on top and wins where it is explicit; note/optional/
# default/value_dict/config_key are never type-derivable and stay metadata.


def _annotation_core(hint: Any) -> Any:
    """Peel ``Annotated`` and a single ``| None`` branch to the base type.

    ``Annotated[ProviderOverrides | None, FieldSpec(...)]`` reaches
    ``ProviderOverrides``; a multi-branch union (``ProviderId | CustomProvider``)
    is not a single type and returns unchanged so the caller can decide (such a
    union is named by an explicit ``FieldSpec(ts=...)``).
    """
    if get_origin(hint) is Annotated:
        hint = get_args(hint)[0]
    origin = get_origin(hint)
    if origin in (Union, UnionType):
        branches = [resolve_union_branch(a) for a in get_args(hint)]
        non_null = [a for a in branches if a is not type(None)]
        if len(non_null) == 1:
            return non_null[0]
    return hint


def _metadata_in(hint: Any) -> FieldSpec | None:
    """The ``FieldSpec`` metadata, wherever it sits in the annotation.

    ``Annotated[dict, FieldSpec(...)] | None`` carries the spec on the non-null
    branch rather than the outer ``Annotated``; this recurses so
    ``optional``/``note``/``value_dict`` are read the same way the reflector
    reads ``ts``/``name``/``shape``.
    """
    if get_origin(hint) is Annotated:
        args = get_args(hint)
        meta = field_spec_in(*args[1:])
        if meta is not None:
            return meta
        return _metadata_in(args[0])
    origin = get_origin(hint)
    if origin in (Union, UnionType):
        branches = [resolve_union_branch(a) for a in get_args(hint)]
        non_null = [a for a in branches if a is not type(None)]
        if len(non_null) == 1:
            return _metadata_in(non_null[0])
    return None


def spec_from_annotation(hint: Any) -> FieldSpec:
    """Derive the ``FieldSpec`` a Python type annotation alone decides.

    Returns the ``ts``/``values``/``nullable``/``name``/``shape`` the annotation
    can decide; an explicit ``FieldSpec(...)`` metadata (carried in an
    ``Annotated``) overrides each derived attribute. ``note``/``optional``/
    ``default``/``value_dict``/``config_key`` are never type-derivable and are
    left at their defaults (the caller sets them from the metadata).

    A bare ``TypedDict`` now derives a named alias + shape from its own
    ``__annotations__`` instead of requiring a handwritten
    ``FieldSpec(name=..., shape=...)`` — this is the automation that lets
    ``SearchControl.provider_config`` drop its handwritten descriptor.
    """
    core = _annotation_core(hint)
    if get_origin(core) is Annotated:
        # `Annotated[TypedDict, FieldSpec(...)] | None` peels to the Annotated
        # non-null branch (a single-branch union); unwrap it so the TypedDict
        # is recognized. The FieldSpec metadata is read separately by
        # _metadata_in, which already recurses the same union form.
        core = get_args(core)[0]
    if _is_typeddict(core):
        meta = _metadata_in(hint)
        name = core.__name__
        shape = _typeddict_shape(core)
        if meta is not None:
            if meta.name is not None:
                name = meta.name
            if meta.shape is not None:
                shape = meta.shape
        ts = meta.ts if (meta is not None and meta.ts) else name
        return FieldSpec(ts=ts, name=name, shape=shape, nullable=is_nullable(hint))
    tag, values, nullable, meta = resolve_tag(hint, None)
    return FieldSpec(
        ts=tag,
        values=values,
        nullable=nullable,
        name=meta.name if meta is not None else None,
        shape=meta.shape if meta is not None else None,
    )


def derive_schema(cls: type[BaseControl]) -> ControlSchema:
    """Reflect ``cls.__init__`` into a :class:`ControlSchema`.

    Signature order becomes schema order, and schema order becomes
    ``_config_fields`` order, so a new parameter appended to a signature
    appends a CONFIG key — moving a parameter moves the key. Parameters
    inherited from ``BaseControl.__init__`` (``position``, ``locale``) are
    skipped: they are the base's job, already covered by :data:`COMMON_SCHEMA`.

    Defaults must be JSON-serializable — the fixture is generated from them.
    A parameter whose default is a runtime decision (nothing the caller can
    write in a signature) raises; such a field is either dynamic
    (:attr:`BaseControl._dynamic_fields`) or should not be a CONFIG field at
    all.
    """
    init = cls.__init__
    sig = inspect.signature(init)
    hints = get_type_hints(init, include_extras=True)
    out: ControlSchema = {}
    for name, param in sig.parameters.items():
        if name == "self" or name == "return" or name in COMMON_PARAMS:
            continue

        hint = hints.get(name, param.annotation)
        has_default = param.default is not inspect._empty  # noqa: SLF001

        # Order matters: a missing default is a declaration error (the field
        # cannot be a CONFIG field at all), so it is reported before the
        # annotation is mapped — otherwise a caller sees a tag error for a
        # parameter they did not intend to export.
        if not has_default:
            raise ValueError(
                f"{cls.__name__}.{name} has no default — every CONFIG field needs "
                "one: JS declares the field from the schema, and the vitest "
                "fixture is generated from the default"
            )

        auto = spec_from_annotation(hint)
        # A named non-union type renders as the alias ``name``; the alias
        # definition comes from ``shape``, which the reflector either derived
        # from the TypedDict or the caller wrote in the Annotated. A shape-less
        # named non-union type cannot be rendered, so it fails here rather than
        # at dump time.
        if auto.name is not None and auto.ts != "union" and auto.shape is None:
            raise ValueError(
                f"{cls.__name__}.{name} FieldSpec.name={auto.name!r} "
                f"names a non-union type (ts={auto.ts!r}), which needs a "
                "shape descriptor — set FieldSpec.shape= in the annotation"
            )
        if not is_json_serializable(param.default):
            raise ValueError(
                f"{cls.__name__}.{name} default {param.default!r} is not JSON "
                "serializable — the vitest fixture is generated from it"
            )
        meta = _metadata_in(hint)

        # Reflection decides the tag and the type-derived attributes; the
        # caller's FieldSpec decides the render-time attributes (note, optional,
        # value_dict, config_key). `optional` defaults to False: Python emits
        # every non-runtime, non-dynamic field, so the per-control TS interface
        # declares it required — dynamic carries optionality.
        spec = FieldSpec(
            ts=auto.ts,
            values=auto.values,
            nullable=auto.nullable,
            optional=meta.optional if meta else False,
            default=param.default,
            note=meta.note if meta else "",
            shape=auto.shape,
            name=auto.name,
            value_dict=meta.value_dict if meta else False,
        )
        config_name = (meta.config_key if meta else None) or name
        if config_name in out:
            raise ValueError(
                f"{cls.__name__}.{name} exports CONFIG key {config_name!r}, "
                "which another parameter already declares"
            )
        out[config_name] = spec

    # Dynamic fields are collected at render time (LayerControl's ``data``),
    # so they are not parameters — the class declares them here as a
    # name-to-annotation map. Each entry is an ``Annotated`` type whose
    # FieldSpec carries the note/config_key; the emitted alias name and the
    # descriptor are either carried in the FieldSpec or reflected from a
    # ``list[TypedDict]`` annotation (a ``list[LayerData]`` derives the
    # ``LayerData`` alias and its shape from the type alone). _dynamic_fields
    # is never reflected, so there is no get_type_hints in the way.
    for name, declared in getattr(cls, "_dynamic_fields", {}).items():
        if name in out:
            raise ValueError(
                f"{cls.__name__}.{name} is declared both in the signature and "
                "in _dynamic_fields — a dynamic field is not a parameter"
            )
        if get_origin(declared) is Annotated:
            core = get_args(declared)[0]
            meta = field_spec_in(*get_args(declared)[1:])
        else:
            core = declared
            meta = None
        # Derive the alias name/shape from a ``list[TypedDict]`` annotation
        # (``list[LayerData]`` → name "LayerData", shape [LayerData shape]).
        alias_name = meta.name if meta is not None else None
        alias_shape = meta.shape if meta is not None else None
        if get_origin(core) is list:
            item = get_args(core)[0]
            if _is_typeddict(item):
                alias_name = alias_name or item.__name__
                alias_shape = (
                    alias_shape if alias_shape is not None else [_typeddict_shape(item)]
                )
        if alias_name is None or alias_shape is None:
            raise ValueError(
                f"{cls.__name__}._dynamic_fields[{name!r}] FieldSpec needs "
                "name= and shape= (the emitted alias and what it renders), or "
                "the annotation must be a list of one TypedDict from which both "
                "reflect."
            )
        out[name] = FieldSpec(
            ts=alias_name,
            name=alias_name,
            shape=alias_shape,
            dynamic=True,
            optional=True,
            # A dynamic field's default drives the vitest fixture (an empty
            # list for data); the FieldSpec may declare its own, else the
            # layer-list default stands. The note follows the same rule: the
            # generic note names the layer list, a dynamic field that means
            # something else carries its own.
            default=(
                meta.default if meta is not None and meta.default is not UNSET else []
            ),
            note=(
                (meta.note if meta is not None else "")
                or "Layer list collected from the parent map at render time via _extra_config."
            ),
            value_dict=meta.value_dict if meta is not None else False,
        )

    return out


# ── Per-control schemas ──────────────────────────────────────────────────
# Order within a control's schema is signature order — the derived
# ``_config_fields`` tuple inherits it verbatim, so a reordered signature
# reorders the exported CONFIG keys.


def config_fields(schema: ControlSchema) -> tuple[str, ...]:
    """Fields Python emits to CONFIG for one control (non-runtime, non-dynamic keys).

    Order is declaration order. Called by BaseControl's
    ``__init_subclass__``, which assigns the result to ``_config_fields`` —
    the schema is the single source and the tuple inherits this order.
    Dynamic fields are intentionally excluded — they are emitted via
    ``_extra_config`` rather than a static ``_config_fields`` key.
    """
    return tuple(k for k, f in schema.items() if not f.dynamic)
