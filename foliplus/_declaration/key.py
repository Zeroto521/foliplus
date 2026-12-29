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

# ── Label-record vocabulary ────────────────────────────────────────────────
# The author-facing words of one normalized label record (CONF data[].label).
# FIELD_KEY / COLOR_KEY are the SHELL_KEYS words (the shell and the label share
# "field" / "color"); the rest are label-only. The JS reader lists the same
# words in control/LayerControl/label/index.ts (readDeclaredLabel);
# test/js/guard/twin-literal-sync.test.ts pins the twins.

#: The label-record number-format key.
FORMAT_KEY = "format"
#: The label-record font-size key.
SIZE_KEY = "size"
#: The label-record visible key (the ``is_`` prefix keeps it unambiguous
#: against the flat surfaces' ``label_*`` keys).
IS_SHOWN_KEY = "is_shown"
#: The label-record overlap-avoidance key.
IS_COLLISION_AVOIDED_KEY = "is_collision_avoided"
#: The label-record keys, in the JS reader's KNOWN order.
LABEL_KEYS = (
    FIELD_KEY,
    FORMAT_KEY,
    COLOR_KEY,
    SIZE_KEY,
    IS_COLLISION_AVOIDED_KEY,
    IS_SHOWN_KEY,
)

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

# ── Filter AST vocabulary ──────────────────────────────────────────────────
# The runtime filter AST atom keys (CONF ``filter``). KIND_KEY is the
# SHELL_KEYS word; the rest are the atom shape both stacks read. The JS reader
# lists the same words in control/LayerControl/declared/filter.ts; the AST is
# the shared persisted form, so one spelling is the contract.

#: The filter atom's low endpoint key.
MIN_KEY = "min"
#: The filter atom's high endpoint key.
MAX_KEY = "max"
#: The enum atom's value-list key.
VALUES_KEY = "values"
#: The range atom's operator key.
OP_KEY = "op"
#: The range atom's endpoint-pair key.
RANGE_KEY = "range"

# ── Face sub-key vocabulary ────────────────────────────────────────────────
# The canonical camelCase face sub-keys (the normalized face record uses the
# camelCase spelling; the accepted-spelling tuples keep the snake form for the
# raw author dict). COLOR_KEY is the SHELL_KEYS word.
GLYPH_KEY = "glyph"
COLOR_OPACITY_KEY = "colorOpacity"

# ── LayerControl CONF vocabulary ───────────────────────────────────────────
# The CONF payload keys LayerControl emits and the JS panel reads. The
# declaration keys above (LABEL_KEY / FOLDER_KEY / FILTER_KEY / ZOOM_RANGE_KEY)
# are reused; the row / fill-author keys are LayerControl-only, so they live
# here as the one vocabulary the _collect / _fill_author / _spec modules share.

#: The CONF data-row list key.
DATA_KEY = "data"
#: The CONF row's layer-name key.
NAME_KEY = "name"
#: The CONF row's folium-id key.
ID_KEY = "id"
#: The CONF row's role key (base / overlay).
ROLE_KEY = "role"
#: The CONF row's fill-author payload key.
FILL_AUTHOR_KEY = "fill_author"

# ── Fill-author payload vocabulary ─────────────────────────────────────────
# The fill-author payload keys _fill_author emits into CONF data[].fill_author.
# KIND_KEY / METHOD_KEY are the SHELL_KEYS words; the rest are fill-author-only.
# The JS reader lists the same words in
# control/LayerControl/declared/fill.ts; test/js/guard/twin-literal-sync.test.ts
# pins the twins.

#: The fill-author scale column key.
SCALE_COLUMN_KEY = "column"
#: The fill-author scale vmin key.
VALUE_MIN_KEY = "vmin"
#: The fill-author scale vmax key.
VALUE_MAX_KEY = "vmax"
#: The fill-author scale levels key.
LEVELS_KEY = "levels"
#: The fill-author scale breaks key.
BREAKS_KEY = "breaks"
#: The fill-author scale ordered flag key.
IS_ORDERED_KEY = "is_ordered"
#: The fill-author per-feature flag key.
PER_FEATURE_KEY = "per_feature"
#: The fill-author distinct-count key.
DISTINCT_KEY = "distinct"
#: The fill-author stops key.
STOPS_KEY = "stops"
#: The fill-author capped flag key.
IS_CAPPED_KEY = "is_capped"
#: The fill-author scale sub-key.
SCALE_KEY = "scale"

# ── Folder / role defaults vocabulary ──────────────────────────────────────
# The folder and role defaults CONF keys (author-folder defaults per role).
# NAME_KEY is the LayerControl row key; the folder-default name is the role
# name, so it shares the word.
IS_FOLDED_KEY = "is_folded"
