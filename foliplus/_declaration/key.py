"""The declaration-key vocabulary shared by every module in this package."""

from __future__ import annotations

#: The declaration key that asks for a visibility window over map zoom levels.
ZOOM_RANGE_KEY = "zoom_range"
#: The field the measurement-type filter is bound to. Mirrors
#: CONST.FILTER.FIELD in foliplus/js/control/MeasureControl/const.ts: the list form
#: emits it so CONF carries a complete AST atom.
MEASURE_TYPE_FIELD = "type"
#: The declaration key that asks for a layer folder.
FOLDER_KEY = "folder"
#: The longest folder name a declaration may carry, in Unicode code points.
#: A folder name is a short label read on a list row, not a data field: past
#: this the row's ellipsis hides everything and the value is far likelier a
#: pasted value than a name. Mirrors FOLDER_NAME_MAX in the JS reader
#: (LayerRegistry), so Python and JS cannot disagree about which names
#: reach the panel. Measured after normalizing, so whitespace padding cannot
#: disguise a long name and a padded name is judged by what the author sees.
FOLDER_NAME_MAX = 64
#: The per-layer fill declaration key.
FILL_KEY = "fill"
#: The per-layer label declaration key.
LABEL_KEY = "label"
#: The per-layer filter declaration key.
FILTER_KEY = "filter"
#: The per-layer border declaration key: the author declares a
#: border mode default (follow_fill) on the layer, read by the JS panel as a
#: read-time default under the user's stored choice.
BORDER_KEY = "border"
#: The per-layer marker chassis-color declaration key: the author names one
#: of the runtime's marker chassis presets (markerColorPreset.ts) as a
#: read-time default. folium's named Icon colors are a DIFFERENT palette
#: (different hex values), so this chassis vocabulary is not expressible via
#: folium kwargs - that is why it is a foliplus declaration.
MARKER_COLOR_KEY = "marker_color"

#: The per-layer marker icon pixel-size declaration key: a whole-number pixel
#: size for the marker icon. folium's Icon carries a fixed pixel size and
#: exposes no scaling channel, so this too is a foliplus-only declaration.
ICON_SIZE_KEY = "icon_size"
#: The per-layer whole-layer opacity declaration key: a 0-1 number (Leaflet's
#: opacity unit) the panel's opacity slider starts at and Reset returns to.
#: folium's ``opacity=`` kwarg is the author's DRAW value; this declaration is
#: the panel's read-time default, so the two channels never fight.
OPACITY_KEY = "opacity"
#: The per-layer icon face declaration key: the icon paint face's
#: sub-dimensions (glyph, color, colorOpacity) ride one nested mapping, the same
#: shape fill/border use. folium camelizes the nested keys of newer versions and
#: keeps the author's spelling on older ones (0.15.x), so an in-face key may
#: arrive in either spelling; the face reader accepts both and normalizes to
#: camelCase.
ICON_KEY = "icon"
#: The per-layer marker face declaration key: the marker paint face's
#: sub-dimension (colorOpacity) rides one nested mapping. The chassis COLOR is
#: the top-level marker_color declaration, not a face sub-key.
MARKER_KEY = "marker"

# ── Mode-shell vocabulary ─────────────────────────────────────────────────
# fill and border share one shell shape (reader.ModeShell): a mode switch, a
# flat value form and per-mode paint extras. These are the author-facing words
# of that shape. The JS readers list the same words in
# control/LayerControl/declared/{parse,fill}.ts; test/js/guard/twin-literal-sync.test.ts
# pins the twins.

#: The mode-shell keys, in the JS border reader's KNOWN_KEYS order: the mode
#: switch, the flat value form, the value-mode schema keys, the solid color
#: and the border weight. One tuple is the source; the names below alias it so
#: no reader spells a shell key by hand.
SHELL_KEYS = (
    "mode",
    "field",
    "method",
    "classes",
    "scheme",
    "kind",
    "color",
    "weight",
)
(
    MODE_KEY,
    FIELD_KEY,
    METHOD_KEY,
    CLASSES_KEY,
    SCHEME_KEY,
    KIND_KEY,
    COLOR_KEY,
    WEIGHT_KEY,
) = SHELL_KEYS

#: The mode words a shell may name: fill takes solid/value/original, border
#: additionally takes follow_fill (its paint follows the fill's).
MODE_VALUE = "value"
MODE_SOLID = "solid"
MODE_ORIGINAL = "original"
MODE_FOLLOW_FILL = "follow_fill"

#: The value-mode schema keys, in the JS reader's order.
VALUE_KEYS = (FIELD_KEY, METHOD_KEY, CLASSES_KEY, SCHEME_KEY, KIND_KEY)
#: The fill shell's modes and its paint extras (color + opacity).
FILL_MODES = (MODE_SOLID, MODE_VALUE, MODE_ORIGINAL)
FILL_EXTRA_KEYS = (COLOR_KEY, OPACITY_KEY)
#: The border shell's modes and its paint extras (color + stroke width).
BORDER_MODES = (MODE_FOLLOW_FILL, MODE_VALUE, MODE_SOLID, MODE_ORIGINAL)
BORDER_EXTRA_KEYS = (COLOR_KEY, WEIGHT_KEY)
