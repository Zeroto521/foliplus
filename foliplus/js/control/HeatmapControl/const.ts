// control/HeatmapControl/const — HeatmapControl constants consumed via named exports
// HeatmapControl constants — independent named exports, consumed via
// ``import * as CONST`` so callers keep the ``CONST.X`` access pattern.
// Only pure static constants live here; CONFIG-derived values are accessed
// via ``CONFIG.*`` directly in the consuming code.
import { identityOf } from "#core/lifecycle/index.js";
import { scopedStorageKey } from "#platform/storage.js";
import { DEFAULT_LABEL_COLOR, LABEL_SIZE } from "#ui/index.js";

const TIMING = {
  ZOOM_DEBOUNCE: 200,
  LAYER_SCAN_DEBOUNCE: 200,
  SCHEME_DROPDOWN_BLUR_DELAY: 150,
};

const H3 = {
  RES_MAP: [
    [2, 0],
    [3, 1],
    [4, 1],
    [5, 2],
    [6, 3],
    [7, 4],
    [8, 4],
    [9, 5],
    [10, 6],
    [11, 6],
    [12, 7],
    [13, 7],
    [14, 8],
    [15, 9],
    [16, 9],
    [17, 10],
    [18, 11],
    [19, 11],
    [20, 12],
  ],
  RES_FALLBACK: 12,
};

/** This component's identity tokens. They are independent facts that happen to
 *  share a stem: the namespace is the capability authority, the id prefix names
 *  external artifacts and the storage suffix scopes the persisted record. They
 *  are declared together and read, never derived from one another. */
const IDENTITY = identityOf("heatmap");

const AGG = {
  DEFAULT: CONFIG.agg,
  COUNT: "count",
  SUM: "sum",
  AVG: "avg",
  MIN: "min",
  MAX: "max",
};

/** Render clipping scope: "all" draws every hexagon (export capture un-clips the
 *  visible bounds); "bounds" clips to the current map view (normal paint). */
const RENDER_SCOPE = {
  ALL: "all",
  BOUNDS: "bounds",
} as const;

/** Values of {@link RENDER_SCOPE}. */
type RenderScope = (typeof RENDER_SCOPE)[keyof typeof RENDER_SCOPE];

/** Hex-label typography — shared bounds from ui/form.js so the layer
 *  style drawer never redeclares 6/32/11. */
const LABEL = {
  ...LABEL_SIZE,
  COLOR_DEFAULT: DEFAULT_LABEL_COLOR,
};

const CLASSES = {
  // foliplus-hidden, -form-inline and -section-divider are the shared panel
  // vocabulary (ui/className/panel); foliplus-is-collapsed/-expanded/-active
  // are the shared panel state vocabulary. They are not component classes.
  PLACEHOLDER_OPTION: "foliplus-heatmap-placeholder-opt",
  SCHEME_DROPDOWN_ITEM: "foliplus-heatmap-scheme-dropdown-item",
  SECTION_BLOCK: "foliplus-heatmap-section-block",
  SECTION_BLOCK_LAST: "foliplus-heatmap-section-block-last",
  CONFIG_BODY: "foliplus-heatmap-config-body",
  EXTRA_BODY: "foliplus-heatmap-extra-body",
  FIELD: "foliplus-heatmap-field",
  SCHEME_BAR: "foliplus-heatmap-scheme-bar",
  SCHEME_BAR_OPEN: "foliplus-heatmap-scheme-bar-open",
  SCHEME_BAR_INNER: "foliplus-heatmap-scheme-bar-inner",
  SCHEME_BAR_BLOCK: "foliplus-heatmap-scheme-bar-block",
  SCHEME_DROPDOWN: "foliplus-heatmap-scheme-dropdown",
  SCHEME_DROPDOWN_BAR: "foliplus-heatmap-scheme-dropdown-bar",
  BTN_ROW: "foliplus-heatmap-btn-row",
  BTN_CLEAR: "foliplus-heatmap-btn-clear",
  CLASSES_SELECT: "foliplus-heatmap-class-select",
  CLASSES_PLACEHOLDER: "foliplus-heatmap-placeholder",
  HEATMAP_CTRL: "foliplus-heatmap-ctrl",
  METHOD: "foliplus-heatmap-method",
  CLASSES_COUNT: "foliplus-heatmap-classes-count",
  FILL_BG: "foliplus-heatmap-fill-bg",
  FILL_CENTER: "foliplus-heatmap-fill-center",
  FILL_SECONDARY: "foliplus-heatmap-fill-secondary",
};

const SEL = {
  SCHEME_DROPDOWN_ITEM: ".foliplus-heatmap-scheme-dropdown-item",
  SCHEME_DROPDOWN_BAR: ".foliplus-heatmap-scheme-dropdown-bar",
  SCHEME_BAR: ".foliplus-heatmap-scheme-bar",
  SCHEME_BAR_INNER: ".foliplus-heatmap-scheme-bar-inner",
};

/** Persistent storage key for heatmap configuration + the record shape's
 * version stamp (positive integer, incremented only when the record shape
 * changes; the reader accepts only the current version and discards an older
 * or pre-envelope record — no migration). */
const STORAGE = { KEY: scopedStorageKey(map, IDENTITY.storageSuffix) };
const RECORD_VERSION = 3;

const DATA_ATTR = {
  LAYER: "data-heatmap-layer",
  EXTRA_BODY: "data-heatmap-extra-body",
  AGG: "data-heatmap-agg",
  FIELD: "data-heatmap-field",
  FIELD_SELECT: "data-heatmap-field-select",
  METHOD: "data-heatmap-method",
  CLASS_COUNT: "data-heatmap-class-count",
  RAMP_ROWS: "data-heatmap-ramp-rows",
  SCHEME_CTRL: "data-heatmap-scheme-ctrl",
  SCHEME_HIDDEN: "data-heatmap-scheme-hidden",
  BTN_CLEAR: "data-heatmap-btn-clear",
};

export {
  AGG,
  CLASSES,
  DATA_ATTR,
  H3,
  IDENTITY,
  LABEL,
  RENDER_SCOPE,
  SEL,
  STORAGE,
  RECORD_VERSION,
  TIMING,
};
export type { RenderScope };
