"""Constructor-argument aliases shared by more than one control.

A control's ``__init__`` signature *is* its CONFIG schema (see
:mod:`foliplus._config_schema.derive`): the annotation of a parameter decides
the generated TS type. When two controls declare the same argument facts - the
TS tag, the named alias, the shape descriptor and the CONFIG key - the facts
are declared once here and both signatures use the alias, so the two control
contracts cannot drift. The note is part of the alias: one shared argument has
one text.

A rule used by a single control stays inline at that parameter instead of
moving here (the same split ``foliplus/_typing.py`` documents for bounds).
"""

from __future__ import annotations

from typing import Annotated, Any

from .spec import FieldSpec

#: The declared visibility window over the map zoom levels (HeatmapControl,
#: MeasureControl). Each control normalizes the JSON ``{min, max}`` itself.
ZOOM_RANGE_ARG = Annotated[
    dict[str, Any] | None,
    FieldSpec(
        ts="ZoomRange",
        name="ZoomRange",
        shape={"min": "number", "max": "number"},
        config_key="zoom_range",
        note=(
            "Declared zoom range: the control is visible only while the map's "
            "zoom is inside it; a malformed or unreachable range is treated as "
            "undeclared."
        ),
    ),
]

#: The declared LayerControl folder the control's layer joins (HeatmapControl,
#: MeasureControl).
FOLDER_ARG = Annotated[
    str | None,
    FieldSpec(
        ts="string",
        note=(
            "Declared folder name the control's layer joins in the LayerControl "
            "panel: the layer registers with this folder assignment, so a new "
            "page (no persisted layout) already places it inside the folder. "
            "A user drag to another folder wins over this declaration."
        ),
    ),
]
