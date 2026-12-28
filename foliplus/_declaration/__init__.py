"""Normalization for the caller-facing declarations.

Every caller-facing payload that reaches Python is a *declaration* rather than
a value the runtime computes: the zoom range, the filter, the folder, and the
per-layer label block. The verdict rule
is shared: a malformed declaration is reported once and then treated exactly
like "not declared", never as a reason to hide data or take the page down.

Each declaration family lives in its own module (key, warning, reader,
zoom_range, filter, paint/fill, folder, label, marker, opacity, face); this
package re-exports the whole public surface, so foliplus._declaration.<name>
keeps working for every consumer.
"""

from __future__ import annotations

from .face import normalize_face_keys, normalize_icon_face, normalize_marker_face
from .fill import normalize_fill
from .filter import (
    DeclaredFilterKind,
    enum_atom,
    json_number,
    normalize_control_filter,
    normalize_layer_filter,
    range_atom,
)
from .folder import normalize_folder
from .key import (
    BORDER_KEY,
    FILL_KEY,
    FILTER_KEY,
    FOLDER_KEY,
    FOLDER_NAME_MAX,
    ICON_KEY,
    ICON_SIZE_KEY,
    LABEL_KEY,
    MARKER_COLOR_KEY,
    MARKER_KEY,
    MEASURE_TYPE_FIELD,
    OPACITY_KEY,
    ZOOM_RANGE_KEY,
)
from .label import NUMBER_FORMATS, NumberFormat, normalize_label
from .marker import normalize_icon_size, normalize_marker_color
from .opacity import normalize_color_opacity, normalize_opacity
from .paint import (
    _HEX_COLOR_RE,
    _declared_hex,
    _declared_opacity,
    _declared_weight,
    normalize_border,
)
from .warning import (
    LOG_FILTER_CAP,
    PACKAGE_DIR,
    caller_stacklevel,
    expected_one_of,
    foliplus_reports,
    is_plumbing,
    refused_captions,
    reject_section,
    should_report,
    warn_filter,
    warn_foliplus,
)
from .zoom_range import normalize_zoom_range, zoom_level

__all__ = [
    "BORDER_KEY",
    "FILL_KEY",
    "FILTER_KEY",
    "FOLDER_KEY",
    "FOLDER_NAME_MAX",
    "ICON_KEY",
    "ICON_SIZE_KEY",
    "LABEL_KEY",
    "LOG_FILTER_CAP",
    "MARKER_COLOR_KEY",
    "MARKER_KEY",
    "MEASURE_TYPE_FIELD",
    "NUMBER_FORMATS",
    "OPACITY_KEY",
    "PACKAGE_DIR",
    "ZOOM_RANGE_KEY",
    "DeclaredFilterKind",
    "NumberFormat",
    "caller_stacklevel",
    "enum_atom",
    "foliplus_reports",
    "is_plumbing",
    "json_number",
    "normalize_border",
    "normalize_color_opacity",
    "normalize_face_keys",
    "normalize_fill",
    "normalize_folder",
    "normalize_icon_face",
    "normalize_icon_size",
    "normalize_label",
    "normalize_layer_filter",
    "normalize_marker_color",
    "normalize_marker_face",
    "normalize_opacity",
    "normalize_control_filter",
    "normalize_zoom_range",
    "range_atom",
    "refused_captions",
    "reject_section",
    "should_report",
    "warn_filter",
    "expected_one_of",
    "warn_foliplus",
    "zoom_level",
]
