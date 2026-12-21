// control/MeasureControl/const — timing, label-anchor, pane and CSS-class constants shared by every measure mode and its UI.
import type { ExportDataFormat } from "./type.js";
import { DEL_ICON_SELECTOR } from "#core/leaflet/index.js";
import { scopedStorageKey } from "#platform/storage.js";

/** Timing / delay constants. */
const TIMING = {
  CLICK_COOLDOWN: 300,
  FINALIZE_DELAY: 50,
};

/** Label markers. */
const LABEL = {
  DEFAULT_ANCHOR: [0, -10],
  RADIUS_ANCHOR: [0, 0],
  MID_ANCHOR: [0, 0],
  // The centroid label shares the same latlng as the center dot. The dot is
  // a CircleMarker (SVG path) in foliplus-measure-node, so it paints above
  // graph geometry by pane z-index. The label's pane is foliplus-measure-label
  // (z = graph + 2), so it always paints above the dot by pane ordering.
  // The [0, -10] anchor lifts the chip above the dot's centered position.
  // Within the label pane it also needs a zIndexOffset (CENTROID_Z_OFFSET)
  // so it stays above segment labels — sortLayers re-sorts by Y on zoom,
  // which can push a lower-Y segment label over the area label.
  CENTROID_ANCHOR: [0, -10],
  // Modest offset (above max viewport Y ≈ 900, below del icon 11000) that
  // keeps the area label above segment labels within the label pane after
  // sortLayers re-sorts by Y on zoom, without reaching other panes.
  CENTROID_Z_OFFSET: 2000,
  SIZE: [0, 0],
  CLASS: "foliplus-measure-label",
  CLASS_RADIUS: "foliplus-measure-label-radius",
  CLASS_MID: "foliplus-measure-label-mid",
};

/** Cursor-following readout. The chip is anchored to the pointer exactly like
 *  the area label is anchored to the centroid dot — centered horizontally, its
 *  top edge `ANCHOR_GAP` px below the anchor, due south. The shared placement
 *  kernel re-anchors it above the cursor when there is no room below. */
const READOUT = {
  ANCHOR_GAP: 10,
  CLASS_PREFIX: "foliplus-measure-readout",
};

/** Label collision priority — the lowest values are hidden first when labels
 *  overlap heavily. Segment labels are the most numerous (a dense polygon
 *  stacks dozens of them), so they give way to the unique centroid / radius
 *  value first. */
const LABEL_PRIORITY_BY_ROLE = {
  SEGMENT: 60,
  /** The distance mode's final label also carries the cumulative total. */
  TOTAL: 70,
  CENTROID: 80,
  RADIUS: 80,
};

/** Formatting. */
const UNIT_FORMAT = {
  KM_THRESHOLD: 1000,
  // Area gets one extra digit: the unit conversion squares, so error grows
  // faster and a 2nd digit carries real information.
  // 0 decimals for the small-unit branches: they cap below the threshold, so a
  // fractional digit would read as false precision.
  SMALL_DECIMALS: 0,
  KM_DECIMALS: 1,
  KM2_DECIMALS: 2,
};

/** This component's identity tokens. They are independent facts that happen to
 *  share a stem: the namespace is the capability authority, the id prefix names
 *  external artifacts and the storage suffix scopes the persisted record. They
 *  are declared together and read, never derived from one another. */
const IDENTITY = {
  namespace: "foliplus.measure",
  idPrefix: "foliplus_measure",
  storageSuffix: "measure",
} as const;

const ID = IDENTITY.idPrefix;

/** CSS class names. */
const CLASSES = {
  /** The measure control shell class. */
  CTRL: "foliplus-measure-ctrl",
  // Three path states shared by lines, circles, and polygons. The base and
  // each variant are single tokens; consumers join them via `pathClass()`
  // (util.ts) so the owner scan sees every token declared here.
  PATH_BASE: "foliplus-measure-path",
  PATH_SOLID: "foliplus-measure-path-solid",
  PATH_DASHED: "foliplus-measure-path-dashed",
  PATH_PREVIEW: "foliplus-measure-path-preview",
  // Fill modifier for area shapes (circle/polygon).
  SHAPE_FILL: "foliplus-measure-shape-fill", // `foliplus-measure-node` stays as the semantic hook (node pane styling,
  // test selectors).
  NODE: "foliplus-measure-node",
  // ExportControl's SKIP_EXPORT selector drops anything carrying this class from
  // the exported image.  Stamped on preview layers only — the preview is a
  // drawing aid, not content.
  SKIP_EXPORT: "foliplus-skip-export",
  RIPPLE: "foliplus-measure-ripple",
  DASH_SWEEP: "foliplus-measure-dash-sweep",
  MEASURING: "foliplus-measuring",
  EDITING: "foliplus-measure-editing",
};
/** IDs and pane names. Hyphenated + foliplus-namespaced like label/canvas. */
const PANES = {
  GRAPH: "foliplus-measure-graph",
  NODE: CLASSES.NODE,
  LABEL: LABEL.CLASS,
};

/** Style property names. */
const STYLE = { SWEEP_LENGTH: "--foliplus-sweep-length" };

/** DOM selectors. */
const SEL = {
  LABEL: ".foliplus-measure-label",
  DEL_ICON: DEL_ICON_SELECTOR,
  TOOL_BTN: ".foliplus-tool-btn[data-mode]",
};

/** The storage-key suffix for this component's persistent record. */
const STORAGE_SUFFIX = IDENTITY.storageSuffix;

/** Persistent storage key + the record shape's version stamp (positive
 * integer, incremented only when the record shape changes; readers accept
 * older/unknown values and never migrate). */
const STORAGE = { KEY: scopedStorageKey(map, STORAGE_SUFFIX) };
const RECORD_VERSION = 1;

/** Filter capability: the one filterable field (the measurement type), and the
 *  key prefix/version of its own record. The record is separate from the
 *  measurements list so that list's shape (and version) stays unchanged. */
const FILTER = {
  FIELD: "type",
  RECORD_VERSION: 1,
};

/** Export formats. */
const EXPORT_FORMAT = {
  GEOJSON: "geojson",
  CSV: "csv",
} as const;

/** Default format for `CONFIG.export_format` — used when the value is missing
 * or unknown. Python's `MeasureControl` rejects anything outside
 * `EXPORT_FORMAT`, so this only guards misconfiguration. */
const DEFAULT_EXPORT_FORMAT: ExportDataFormat = EXPORT_FORMAT.GEOJSON;

/** Standard GeoJSON type names (RFC 7946). */
const GEOJSON = {
  FEATURE: "Feature",
  FEATURE_COLLECTION: "FeatureCollection",
  POINT: "Point",
  LINE_STRING: "LineString",
  POLYGON: "Polygon",
} as const;

/** Mode names. */
const MEASURE_MODE = {
  MARKER: "marker",
  DISTANCE: "distance",
  POLYGON: "polygon",
  CIRCLE: "circle",
  EDIT: "edit",
  CLEAR: "clear",
};

export {
  TIMING,
  LABEL,
  IDENTITY,
  READOUT,
  LABEL_PRIORITY_BY_ROLE,
  UNIT_FORMAT,
  ID,
  PANES,
  CLASSES,
  STYLE,
  SEL,
  STORAGE,
  RECORD_VERSION,
  FILTER,
  EXPORT_FORMAT,
  DEFAULT_EXPORT_FORMAT,
  GEOJSON,
  MEASURE_MODE,
};
