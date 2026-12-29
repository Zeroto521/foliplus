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
* the schema dump (``schema_to_field_dicts``), so ``config-schema.ts`` declares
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
