"""The one spelling rule for the CONFIG wire surface.

Python owns the CONFIG contract (the ``__init__`` signature reflection in
:mod:`foliplus._config_schema`), but the TS side reads the payload through the
generated ``ComponentConfig`` type. The two sides must spell every key the
same way — historically they did not (``zoomRange`` vs ``zoom_range``, #1341)
and the mismatch type-checked on both sides while the panel silently read
``undefined`` at runtime.

:func:`wire_key` is the single mapping from Python's snake_case contract names
to the camelCase keys both the emitted CONFIG payload and the generated TS
type use. It is applied at exactly two exits:

* the Python emitter (``BaseControl._build_config`` / ``_config_block``), so
  the runtime payload carries camelCase keys; and
* the schema dump (``serialize_schema_fields``), so ``config-schema.ts`` declares
  camelCase fields.

Only the top-level contract keys are mapped. A value dict's own keys
(``data[].is_shown``, ``fill_author.per_feature``, ``provider_config.base_url``)
are *not* names on the wire surface and keep the snake_case spelling the shape
grammar declares.

Names that are not snake_case pass through unchanged: an already-camel or
single-word key (``name``, ``position``, ``zoom``), a PascalCase alias name
(``LayerData``, ``NumberStyle`` — these are TS type names, never wire keys) and
the empty string. This makes applying :func:`wire_key` idempotent and safe to
call on every key without a lookup table.
"""

from __future__ import annotations


def wire_key(name: str) -> str:
    """Map a snake_case contract name to its camelCase wire form.

    ``border_color`` → ``borderColor``, ``is_collapsed_on_outside`` →
    ``isCollapsedOnOutside``. Anything that is not snake_case — a single word
    (``name``), an already-camel key, a PascalCase alias name (``LayerData``),
    the empty string — returns unchanged.
    """
    if not name or "_" not in name:
        return name
    # A PascalCase name (a TS alias like ``LayerData``) is never a wire key;
    # leave it alone so a caller can apply wire_key unconditionally.
    if name[0].isupper():
        return name
    head, *rest = name.split("_")
    return head + "".join(part.capitalize() for part in rest)


def wire_value(value: object, *, skip: bool = False) -> object:
    """Recursively map every dict key of a CONFIG value to camelCase.

    This is the nested half of the wire rule: the top-level contract keys are
    mapped by :func:`wire_key` at the exits, and the value dicts they carry
    (``data[].is_shown``, ``fill_author.per_feature``, ``folders[].is_folded``)
    are mapped here so the runtime payload and the generated TS shape spell the
    same camelCase name.

    A list is walked element-wise; a scalar passes through unchanged. A tuple
    is left as-is — shape descriptors carry tuples as union/optional markers
    whose members are literal vocabulary values, never wire keys.

    ``skip`` marks a value dict whose keys are *not* wire keys — the sole case
    is a ``value_dict`` field (``provider_config`` and ``provider`` in
    SearchControl), where the keys are data names the author chose
    (``base_url``, ``throttle_ms``, ``headers``). Those keys keep the spelling
    the shape grammar declares, so ``wire_value`` returns the value unchanged
    instead of recursing into it: the field boundary stops the recursion. The
    caller sets ``skip`` from ``FieldSpec.value_dict`` (via
    ``BaseControl._value_dict_fields``), the single source of the boundary —
    this function never infers it, so a value dict that is not flagged would be
    camelCased like any other value.
    """
    if skip:
        return value
    if isinstance(value, dict):
        return {wire_key(k): wire_value(v) for k, v in value.items()}
    if isinstance(value, list):
        return [wire_value(v) for v in value]
    if isinstance(value, tuple):
        # Shape descriptors carry tuples as union/optional markers whose members
        # are literal vocabulary values or a nested dict; walk the dicts, leave
        # the literal strings alone (wire_key is a no-op on a single word).
        return tuple(wire_value(v) for v in value)
    return value
