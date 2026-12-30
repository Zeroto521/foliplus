from __future__ import annotations

from typing import Annotated, Any, Literal

from foliplus._config_schema import FOLDER_ARG, ZOOM_RANGE_ARG, FieldSpec, ShapeTag
from foliplus._declaration import (
    MEASURE_TYPE_FIELD,
    normalize_control_filter,
    normalize_folder,
    normalize_zoom_range,
)
from foliplus._typing import ControlPosition
from foliplus._validate import validate
from foliplus.BaseControl import PANEL_OPEN_DEFAULT, BaseControl
from foliplus.locale import LocaleConfig

ExportDataFormat = Literal["geojson", "csv"]


class MeasureControl(BaseControl):
    """
    Measure distances, areas, and circles; place geocoded markers; then edit by
    dragging nodes.

    The modes:

    +-------------+-----------------------------------------------------------+---------------------------------------------------------------------------------------+
    | Mode        | Finish gesture                                            | Behavior                                                                              |
    +=============+===========================================================+=======================================================================================+
    | 📍 Locate   | Click the toolbar button                                  | Shows coordinates and a reverse-geocoded address; click the popup or the × to delete. |
    +-------------+-----------------------------------------------------------+---------------------------------------------------------------------------------------+
    | 📏 Distance | Double-click / right-click / click the last node          | Click to draw a polyline; segment and total distances update in real-time.            |
    +-------------+-----------------------------------------------------------+---------------------------------------------------------------------------------------+
    | 🔲 Area     | Double-click / right-click / click the first or last node | Click to draw a polygon; the enclosed area and each side’s length are labeled.        |
    +-------------+-----------------------------------------------------------+---------------------------------------------------------------------------------------+
    | ⭕ Circle   | Second click confirms                                     | First click sets the center; move the mouse to set the radius.                        |
    +-------------+-----------------------------------------------------------+---------------------------------------------------------------------------------------+

    .. rubric:: Editing

    The pencil toolbar button toggles edit mode:

    +---------------------------------------------------+----------------------------------------------------------------------------------+
    | Situation                                         | Behavior                                                                         |
    +===================================================+==================================================================================+
    | Click a measurement outside edit mode             | Does not reveal its × delete handles.                                            |
    +---------------------------------------------------+----------------------------------------------------------------------------------+
    | Enter edit mode while a drawing mode is active    | The drawing mode exits — edit mode and the drawing modes are mutually exclusive. |
    +---------------------------------------------------+----------------------------------------------------------------------------------+
    | Click a measurement while another shows × handles | The previous one closes; only one measurement shows handles at a time.           |
    +---------------------------------------------------+----------------------------------------------------------------------------------+

    Shortcuts
    ---------

    +--------+------------------------------------------------------+
    | Key    | Action                                               |
    +========+======================================================+
    | Escape | Exit the current measurement mode, or exit edit mode |
    +--------+------------------------------------------------------+

    Parameters
    ----------
    position : str, default "bottomright"
        One of "topleft", "topright", "bottomleft", "bottomright".

    is_bearing_shown : bool, default True
        Whether to show the bearing (azimuth, 0°–360° clockwise from north) alongside
        the distance in segment labels, e.g. ``45° | 1.2 km``. Only applies to distance
        mode; area and circle modes always show plain distance.

    is_label_shown : bool, default True
        Whether to show the measurement labels. Hidden labels stay registered
        (collision and placement state is untouched) — switching back on
        restores them on their anchors. Overridable at runtime from the layer
        style drawer.

    is_label_collision_avoided : bool, default True
        Whether to run the label collision detector. When enabled, a label is
        hidden only when two chips **intersect on the y-axis AND** overlap at
        least 75% of the narrower chip's width on the x-axis, so chips that
        share a screen column but are stacked vertically (e.g. labels on two
        near-vertical polygon edges at very different y) stay visible and a
        light edge graze is left alone. Hiding sweeps labels from strongest
        to weakest — centroid and radius, then the distance mode's final
        total, then plain segments; a tie goes to the wider chip — so the
        most important label always keeps its anchor. When disabled, every
        label stays visible on its anchor regardless of overlap. Only affects
        on-screen layout, never exports (CSV / GeoJSON always read persisted
        measurements).

    is_live_coords_shown : bool, default True
        Whether to show a live longitude/latitude readout. While any drawing mode
        is active — and again while edit mode is on — a small chip trails the cursor
        for the whole time, including before the first click, so the coordinate about
        to be placed or dragged is visible instead of only the ones already placed.
        It hangs due south of the pointer, the same way the area label sits south of
        the centroid dot, and is flipped above the pointer near the bottom edge of
        the map. It disappears as soon as the measurement is finalized: a finished
        measurement is described by its shape and segment labels, not by a coordinate
        under the pointer. No coordinate-system conversion is applied — the chip
        reports the map's own coordinates as they are, so it stays put under the
        cursor on GCJ02 / BD09 tile sets.

    filter : list[str], optional
        Starting filter on the measurement types. See Notes for the
        declaration shape and the runtime's handling of unknown names.

    filename : str, default "measurements"
        Base filename for exported files (without extension). The format extension is
        appended automatically: ``measurements.geojson`` or ``measurements.csv``.

    export_format : str, default "geojson"
        Default export format. One of ``"geojson"`` or ``"csv"``.

        - ``"geojson"`` produces a ``FeatureCollection`` where each feature's
          ``properties`` carries the measurement ``id``, type name, and type-specific
          fields (``address``, ``totalDistance``, ``area``, ``radius``, ``center``).
        - ``"csv"`` produces one row per measurement with an ``id`` column and a
          ``wkt`` column holding the Well-Known-Text geometry.

    is_collapsed_on_outside : bool, default True
        Whether a press outside the panel collapses it.

    folder : str, optional
        Name of the LayerControl folder this control's measurement layer joins.
        The declaration is a registration-time assignment, so a new page with
        no persisted layout already places the layer inside the folder. A user
        drag to another folder (persisted) wins over this declaration.

    zoom_range : dict, optional
        Visibility window over the map's zoom levels: a mapping with ``min``
        and ``max`` (both required integers, ``min <= max``) that keeps the
        control visible only while the map's zoom is inside the range. Outside
        the range the whole toolbar is hidden; it comes back on the next zoom
        that is inside. A malformed declaration, or one that cannot meet the
        map's own zoom range, warns once and is treated as undeclared (the
        toolbar stays visible). Measurements are never hidden or deleted by
        this declaration — it gates the toolbar, not the data.

    is_panel_open : bool, default False
        Initial open state of the panel, when the control has one. A stored
        user choice wins over it (intent > declared > author).

    locale : str or LocaleConfig, optional
        Language code ("en", "zh") or a LocaleConfig instance.
        Defaults to auto-detection, falling back to English.

    Examples
    --------
    >>> import folium
    >>> from foliplus import MeasureControl
    >>> m = folium.Map()
    >>> MeasureControl().add_to(m)

    With a declared starting filter on the measurement types:

    >>> import folium
    >>> from foliplus import MeasureControl
    >>> m = folium.Map()
    >>> MeasureControl(filter=["distance", "polygon"]).add_to(m)

    Only show the toolbar while the map is between zoom levels 8 and 12:

    >>> import folium
    >>> from foliplus import MeasureControl
    >>> m = folium.Map()
    >>> MeasureControl(zoom_range={"min": 8, "max": 12}).add_to(m)

    Notes
    -----
    **Filter declaration**

    ``filter`` is a list of measurement-type names (the min/max mapping form, a
    ``min``/``max`` mapping, belongs to ``HeatmapControl``):

    +--------------+----------+----------+--------------------------------------------------+
    | Key          | Type     | Required | Meaning                                          |
    +==============+==========+==========+==================================================+
    | each element | ``str``  | yes      | A measurement-type name the panel's filter row   |
    |              |          |          | offers: ``distance``, ``polygon``, ``circle``,   |
    |              |          |          | ``marker``.                                      |
    +--------------+----------+----------+--------------------------------------------------+

    **Situation → behavior**

    +--------------------------------------------+--------------------------------------------+
    | Situation                                  | Behavior                                   |
    +============================================+============================================+
    | An unknown type name, alone or beside      | Reported once with a warning; the          |
    | the known ones                             | declaration is rejected whole and treated  |
    |                                            | as undeclared — never a partial subset.    |
    +--------------------------------------------+--------------------------------------------+
    | An empty list                              | Reported once with a warning; treated as   |
    |                                            | undeclared.                                |
    +--------------------------------------------+--------------------------------------------+
    | A mapping (the range branch)               | Reported once with a warning; treated as   |
    |                                            | undeclared — range filters belong to       |
    |                                            | ``HeatmapControl``.                        |
    +--------------------------------------------+--------------------------------------------+
    | User write (the filter row)                | Wins from then on; the declaration is a    |
    |                                            | starting condition only.                   |
    +--------------------------------------------+--------------------------------------------+
    | The filter row's Clear                     | Keeps the user's clear: the declaration    |
    |                                            | does not come back (this session or on     |
    |                                            | reload).                                   |
    +--------------------------------------------+--------------------------------------------+
    | Factory Reset (the toolbar's CLEAR mode)   | Deletes the saved record and re-seeds the  |
    |                                            | declaration (this session and on reload).  |
    +--------------------------------------------+--------------------------------------------+

    **Zoom-range declaration**

    ``zoom_range={"min": 8, "max": 12}`` takes the same shape the per-layer
    ``foliplus`` declaration uses:

    +---------+------+----------+--------------------------------------------------+
    | Key     | Type | Required | Meaning                                          |
    +=========+======+==========+==================================================+
    | ``min`` | int  | yes      | Lowest zoom at which the toolbar is visible.     |
    +---------+------+----------+--------------------------------------------------+
    | ``max`` | int  | yes      | Highest zoom at which the toolbar is visible.    |
    +---------+------+----------+--------------------------------------------------+

    Outside the range the toolbar is hidden, not disabled: an active mode is
    left alone, and measurements already on the map stay visible. A malformed
    declaration (missing key, non-int, inverted, unknown key) and a range that
    cannot intersect the map's own zoom levels both warn once and are treated
    as undeclared, so the toolbar never disappears for every map view.
    """

    @validate
    def __init__(
        self,
        *,
        position: ControlPosition = "bottomright",
        is_bearing_shown: bool = True,
        is_label_shown: bool = True,
        is_label_collision_avoided: bool = True,
        is_live_coords_shown: bool = True,
        filter: Annotated[
            list[str] | None,
            FieldSpec(
                ts=ShapeTag.OBJECT,
                note=(
                    "Declared measurement-type filter: the shared filter AST "
                    "normalized from the friendly list of type names the "
                    "argument takes; a persisted user filter wins."
                ),
            ),
        ] = None,
        filename: str = "measurements",
        export_format: ExportDataFormat = "geojson",
        is_collapsed_on_outside: bool = True,
        zoom_range: ZOOM_RANGE_ARG = None,
        folder: FOLDER_ARG = None,
        is_panel_open: bool = PANEL_OPEN_DEFAULT,
        locale: str | LocaleConfig | None = None,
    ):
        super().__init__(position=position, is_panel_open=is_panel_open, locale=locale)
        self.is_bearing_shown = is_bearing_shown
        # The author's folder declaration is normalized once, at construction, so
        # CONF carries the cleaned spelling the runtime groups on (NFC + trim +
        # internal-whitespace fold); an invalid value warns and stays None (root).
        self.folder = normalize_folder(folder, owner="MeasureControl", source="folder")
        self.is_label_shown = is_label_shown
        self.is_label_collision_avoided = is_label_collision_avoided
        self.is_live_coords_shown = is_live_coords_shown
        # The constructor argument is the friendly list; the exported attribute
        # is the AST the runtime reads. Two values, one name only on the public
        # surface: CONF must not grow a second filter dialect.
        self.filter = normalize_control_filter(
            filter, owner="MeasureControl", kind="enum", enum_field=MEASURE_TYPE_FIELD
        )
        self.filename = filename
        self.export_format = export_format
        self.is_collapsed_on_outside = is_collapsed_on_outside
        # The author writes zoom_range={"min": ..., "max": ...}; CONF carries
        # the normalized {min, max} under the shared `zoom_range` key. Invalid
        # declarations warn once and stay None (the toolbar is not hidden).
        self.zoom_range = normalize_zoom_range(
            zoom_range, owner="MeasureControl", source="zoom_range"
        )
