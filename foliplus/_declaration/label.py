"""Label declarations: the per-layer text-label defaults.

The foliplus={"label": {...}} block is the one declaration whose every
consumer is the JS panel's label manager. Before this module Python checked
only that the block was a mapping, so a wrong type, an unknown key or an
out-of-range value was silently dropped by the JS reader - the author saw a
built-in default instead of a typo. This normalizer owns the values (the
format vocabulary, the color hex shape, the size bounds, the field/
is_collision_avoided/is_shown types) and reports every rejected key once, so "declared but unusable"
is a warning rather than a silent downgrade.

The normalized record is the one fact the JS side reads: _collect.py puts it
into CONF data[].label, and the label manager applies it as the middle layer
of its defaults -> declaration -> user-choice merge. The raw
layer.options.foliplus namespace is no longer a second read channel for
labels, the same single-normalizer split filter already follows.

The JS mirror is readDeclaredLabel in
foliplus/js/control/LayerControl/label/index.ts (it reads this record rather
than picking fields): a key accepted here must be one the label manager
consumes, and the format literals / size bounds below must stay in step with
NUMBER_FORMAT (platform/format.ts) and LABEL_SIZE (ui/form/form.ts), or the same
declaration would be valid in one channel and ignored in the other.
"""

from __future__ import annotations

import math
import numbers
from typing import Literal, get_args

from .key import DeclarationKey, LabelKey
from .paint import _declared_hex, trim_declared_string
from .reader import make_rejector, require_mapping, warn_declaration

#: The number formats a declared format may name: the one Python declaration of
#: the vocabulary. HeatmapControl.LABEL_FORMAT wraps this alias, so the
#: NumberStyle union in the generated foliplus/js/config-schema.ts is derived
#: from this literal rather than hand-copied a fourth time; the JS presets in
#: foliplus/js/platform/format.ts are pinned to it by
#: test/js/guard/twin-literal-sync.test.ts.
NumberStyle = Literal["auto", "int", "comma", "percent"]

#: The same vocabulary as a runtime tuple, for shape descriptors that need
#: values rather than a type (LayerData.label.format in LayerControl/_spec.py).
#: Order is the order the format dropdown and the warning messages render.
NUMBER_FORMATS: tuple[str, ...] = get_args(NumberStyle)

#: The label font-size bounds in px. Mirrors LABEL_SIZE in
#: foliplus/js/ui/form/form.ts (the style panel's number input and the shared
#: clampLabelSize); a declared size outside them is clamped, not dropped, so
#: the behavior matches the panel's own input clamp while the author is told.
LABEL_SIZE_MIN = 6
LABEL_SIZE_MAX = 32

# The keys the block accepts - the dimensions the style drawer's label row
# can set. A reported unknown key is dropped; the remaining keys still apply.
# The booleans carry the is_ prefix (is_shown / is_collision_avoided) so the
# label-record keys stay unambiguous against the flat surfaces' label_* keys.
# ``LabelKey.words()`` is the one source; there is no module-level alias.


def normalize_label(
    raw: object,
    *,
    owner: str,
    subject: str | None = None,
    source: str | None = None,
) -> dict[str, object] | None:
    """Normalize one declared foliplus={"label": {...}} block.

    Returns the canonical partial record (only the keys the author wrote, plus
    the is_shown a declared field implies) when anything in the block is usable,
    else None: "not declared" and "declared but unusable" are the same state
    downstream - the label config stays on its built-in default rather than
    showing a value the author never saw accepted.

    Each key is validated on its own, the same way fill/border validate their
    sub-keys: one bad sibling (a non-hex color) warns and drops that key,
    while the others (a valid field, format) still apply. Unknown keys warn
    too. field must be a non-empty string, format one of NUMBER_FORMATS,
    color a CSS hex, size a finite number (clamped to LABEL_SIZE_MIN..
    LABEL_SIZE_MAX with a warning), and is_collision_avoided / is_shown booleans.

    Declaring a field turns the labels on unless is_shown says otherwise - the
    built-in default is off, so the field alone would only be the panel's
    starting value. That rule lives here rather than in the JS reader so the
    record stays the single, complete declaration fact.

    owner names the control and subject the specific subject (a layer name),
    so every message and de-duplication note is attributable. source is how the
    caller wrote it (the layer's foliplus['label']), so the warning points at
    the entry point they used.
    """
    if raw is None:
        return None

    reject = make_rejector(owner, subject, kind=DeclarationKey.LABEL, source=source)

    raw = require_mapping(raw, reject)
    if raw is None:
        return None

    # key=repr keeps a mixed-type payload ({1: ..., "field": ...}) from raising
    # inside sorted: a malformed declaration warns, it never takes the page
    # down.
    for key in sorted((key for key in raw if key not in LabelKey.words()), key=repr):
        message = (
            f"with unknown key {key!r}; expected only {', '.join(LabelKey.words())}"
        )
        reject(message, message)

    record: dict[str, object] = {}

    if LabelKey.FIELD in raw:
        field = raw[LabelKey.FIELD]
        if not isinstance(field, str):
            message = f"with a field {field!r}; expected a non-empty string"
            reject(message, message)
        elif not trim_declared_string(field):
            message = (
                "with an empty or whitespace-only field; expected a non-empty string"
            )
            reject(message, message)
        else:
            # One trim for the emptiness check and the stored value: the JS
            # reader receives the same string the check judged, and the shared
            # set (not host str.strip) is what both stacks trim.
            record[LabelKey.FIELD] = trim_declared_string(field)

    if LabelKey.FORMAT in raw:
        fmt = raw[LabelKey.FORMAT]
        if not isinstance(fmt, str) or fmt not in NUMBER_FORMATS:
            message = (
                f"with a format {fmt!r}; expected one of {', '.join(NUMBER_FORMATS)}"
            )
            reject(message, message)
        else:
            record[LabelKey.FORMAT] = fmt

    if LabelKey.COLOR in raw:
        color = raw[LabelKey.COLOR]
        if color is None:
            message = f"with a color {color!r}; expected a CSS hex (#rgb or #rrggbb)"
            reject(message, message)
        else:
            normalized_color = _declared_hex(color, reject)
            if normalized_color is not None:
                record[LabelKey.COLOR] = normalized_color

    if LabelKey.SIZE in raw:
        size = raw[LabelKey.SIZE]
        if isinstance(size, bool) or not isinstance(size, numbers.Real):
            message = (
                f"with a size {size!r}; expected a number from "
                f"{LABEL_SIZE_MIN} to {LABEL_SIZE_MAX}"
            )
            reject(message, message)
        else:
            value = float(size)
            if not math.isfinite(value):
                message = (
                    f"with a size {value}; expected a number from "
                    f"{LABEL_SIZE_MIN} to {LABEL_SIZE_MAX}"
                )
                reject(message, message)
            else:
                clamped = min(LABEL_SIZE_MAX, max(LABEL_SIZE_MIN, value))
                if clamped != value:
                    # A clamped size is kept, not ignored, so the verdict after
                    # the em dash is the family's own: same note and same
                    # sentence shape as every other rejection, one home.
                    warn_declaration(
                        owner,
                        subject,
                        kind=DeclarationKey.LABEL,
                        reason=f"size:{value}",
                        message=(
                            f"with a size {value}; expected "
                            f"{LABEL_SIZE_MIN} to {LABEL_SIZE_MAX}"
                        ),
                        target=source,
                        outcome=f"clamped to {clamped:g}",
                    )
                whole = int(clamped)
                record[LabelKey.SIZE] = whole if clamped == whole else clamped

    if LabelKey.IS_COLLISION_AVOIDED in raw:
        if not isinstance(raw[LabelKey.IS_COLLISION_AVOIDED], bool):
            message = (
                f"with a is_collision_avoided {raw[LabelKey.IS_COLLISION_AVOIDED]!r}; "
                "expected a bool"
            )
            reject(message, message)
        else:
            record[LabelKey.IS_COLLISION_AVOIDED] = raw[LabelKey.IS_COLLISION_AVOIDED]

    if LabelKey.IS_SHOWN in raw:
        if not isinstance(raw[LabelKey.IS_SHOWN], bool):
            message = f"with a is_shown {raw[LabelKey.IS_SHOWN]!r}; expected a bool"
            reject(message, message)
        else:
            record[LabelKey.IS_SHOWN] = raw[LabelKey.IS_SHOWN]
    if LabelKey.IS_SHOWN not in record and LabelKey.FIELD in record:
        # A declared field turns the labels on; an explicit is_shown:false
        # remains the escape hatch (name the field for the panel, keep the map
        # clean). An invalid is_shown is ignored like an absent one, so the
        # field rule still applies rather than leaving the labels silently off.
        record[LabelKey.IS_SHOWN] = True

    return record or None
