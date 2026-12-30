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

from typing import Annotated, TypedDict

from .spec import FieldSpec


class ZoomRange(TypedDict):
    """The declared visibility window over the map zoom levels.

    The CONFIG shape of ``zoom_range``: ``{"min": <zoom>, "max": <zoom>}``.
    Declared as a ``TypedDict`` so ``spec_from_annotation`` derives the
    ``ZoomRange`` alias name and its shape from the type alone, instead of the
    handwritten ``FieldSpec(ts="ZoomRange", name="ZoomRange", shape=...)`` the
    alias used to carry — the generated schema is byte-identical either way.
    """

    min: int
    max: int


#: The declared visibility window over the map zoom levels (HeatmapControl,
#: MeasureControl). Each control normalizes the JSON ``{min, max}`` itself.
ZOOM_RANGE_ARG = Annotated[
    ZoomRange | None,
    FieldSpec(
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
        note=(
            "Declared folder name the control's layer joins in the LayerControl "
            "panel: the layer registers with this folder assignment, so a new "
            "page (no persisted layout) already places it inside the folder. "
            "A user drag to another folder wins over this declaration."
        ),
    ),
]
