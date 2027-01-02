// core/layer/command/dimensionRegistry — the one dimension registry: what dimensions exist and which intent keys they own.
//
// Before this table the same facts lived in four places: intent.ts (INTENT /
// LIVE / STYLE_KEYS / LayerOverride), persistence.ts (PARSE_OVERRIDE plus its
// helper parsers), ui/style/dimTable.ts (STYLE_DIM_TABLE) and ui/style/
// registry.ts (the per-dimension descriptors). Adding a dimension meant editing
// all four. Now this table is the single data source; the projections it feeds
// (LIVE / STYLE_KEYS / PARSE_OVERRIDE / OVERRIDE_VALUES) live control-side,
// where their only consumers are, so the shared runtime pays for the data once
// and not for the behavior every control does not use. Persisted shapes and
// RECORD_VERSION do not change: only where the declarations live.
//
// Scope rule: this file owns declarative data only. Panel rows, gates, writes
// and disk parsers still belong to the control-side LayerDimension descriptor;
// the registry supplies the key, intent keys and typed-presence rule each one
// must use, so the two cannot disagree on what a dimension is.
import { DIM } from "../const.js";
import { INTENT, type IntentKey } from "../intent.js";
import type { StylePatchDomain } from "../query/type.js";
import type { LayerCapabilities } from "../runtime/type.js";

/** Typed-presence rule tag for one intent key. The predicate itself lives
 *  control-side; the tag is data so the shared runtime does not carry the
 *  closures for keys only the panel reads. */
const LIVE_RULE = {
  ANY: "any",
  BOOLEAN: "boolean",
  STRING: "string",
  NUMBER: "number",
  FINITE_NUMBER: "finiteNumber",
  ARRAY: "array",
  VALUE_CONFIG: "valueConfig",
  STYLE_MODE: "styleMode",
  ICON: "icon",
  HEX7: "hex7",
  PERCENT: "percent",
} as const;
type LiveRule = (typeof LIVE_RULE)[keyof typeof LIVE_RULE];

/** One intent key owned by a dimension. A key with provenance also owns a
 *  persisted override slot and a control-side disk parser. */
interface IntentSpec {
  /** The INTENT word this key is spelled with. */
  key: IntentKey;
  /** True when a user write on this key stamps provenance (LayerOverride). */
  provenance: boolean;
  /** Typed-presence rule: is the stored value the type the key promises? */
  live: LiveRule;
}

/** The read seam for a dimension: the module under resolve/dimension and
 *  the function that resolves a dimension value from the OrderDoc/View. This
 *  table models read seams only: control-side provider/write/style seams
 *  (e.g. borderPatchFromProvider, labelPatchFromProvider) are not declared here;
 *  they are registered in PROVIDER_ALLOWLIST in
 *  test/js/guard/dimension-registry.test.ts instead. The guard locks the pair
 *  against the modules on disk, so a module cannot appear twice and a renamed
 *  function cannot leave a stale entry. */
type DimensionRead =
  | { module: string; functionName: string }
  | {
      /** No effective read owner yet: the reason is the burn-down entry the
       *  guard pins, never a permanent allowlist. */
      module: null;
      reason: string;
    };

/** A dimension's declarative facts: its key, the intent specs it owns, and
 *  the one read. The field is mandatory: a dimension without a value owner
 *  records the reason instead of omitting the field, so the guard can pin the
 *  exact burn-down set.
 *  `isVisible` and `name` are non-dimension entries: they are not `DIM` members,
 *  they gate no capability, and they are not in `capabilities.dimensions`; they sit
 *  here only because they own intent keys like a dimension does. */
interface DimensionSpec {
  key: (typeof DIM)[keyof typeof DIM] | "isVisible" | "name";
  intent: readonly IntentSpec[];
  read: DimensionRead;
  /** The LayerCapabilities slot this dimension gates, or null for a
   *  non-dimension entry (isVisible/name). This is the single dim -> capability
   *  mapping: the style panel's PANEL_FACT derives its slot from it. */
  capability: keyof LayerCapabilities | null;
  /** The dimension projects a style-snapshot slice: the control-side reader
   *  table is keyed by exactly these entries, so registering the flag and
   *  implementing the reader are one compile-time step. */
  snapshot?: true;
  /** The LayerStylePatch domain key this dimension serves on the public
   *  `LayerApi.setStyle` surface. Absent = the dimension is panel-internal
   *  only. The public patch type and this table are pinned to each other by
   *  test/js/guard/dimension-registry, so a new public domain cannot exist on
   *  one face alone. */
  publicPatch?: StylePatchDomain;
}

const DIMENSION_REGISTRY = [
  {
    key: "isVisible",
    capability: null,
    intent: [{ key: INTENT.IS_VISIBLE, provenance: true, live: LIVE_RULE.BOOLEAN }],
    read: { module: "visibility", functionName: "visibilityOf" },
  },
  {
    key: DIM.FILL,
    capability: "fill",
    snapshot: true,
    read: { module: "fill", functionName: "fillOf" },
    intent: [
      { key: INTENT.FILL_COLOR, provenance: true, live: LIVE_RULE.STRING },
      { key: INTENT.FILL_OPACITY, provenance: true, live: LIVE_RULE.NUMBER },
      { key: INTENT.FILL_VALUE, provenance: true, live: LIVE_RULE.VALUE_CONFIG },
      { key: INTENT.FILL_MODE, provenance: true, live: LIVE_RULE.STYLE_MODE },
    ],
  },
  {
    key: DIM.BORDER,
    capability: "stroke",
    snapshot: true,
    publicPatch: DIM.BORDER,
    read: { module: "border", functionName: "borderOf" },
    intent: [
      { key: INTENT.BORDER_COLOR, provenance: true, live: LIVE_RULE.STRING },
      { key: INTENT.BORDER_WEIGHT, provenance: true, live: LIVE_RULE.NUMBER },
      {
        key: INTENT.BORDER_VALUE,
        provenance: true,
        live: LIVE_RULE.VALUE_CONFIG,
      },
      {
        key: INTENT.BORDER_STYLE_MODE,
        provenance: true,
        live: LIVE_RULE.STYLE_MODE,
      },
    ],
  },
  {
    key: DIM.OPACITY,
    capability: "opacity",
    snapshot: true,
    read: { module: "opacity", functionName: "opacityOf" },
    intent: [{ key: INTENT.OPACITY, provenance: true, live: LIVE_RULE.NUMBER }],
  },
  {
    key: DIM.ZOOM_RANGE,
    capability: "zoomRange",
    snapshot: true,
    read: { module: "zoomRange", functionName: "zoomRangeOf" },
    intent: [{ key: INTENT.ZOOM_RANGE, provenance: true, live: LIVE_RULE.ARRAY }],
  },
  {
    key: DIM.SIZE,
    capability: "size",
    snapshot: true,
    read: { module: "size", functionName: "sizeOf" },
    intent: [{ key: INTENT.SIZE, provenance: true, live: LIVE_RULE.FINITE_NUMBER }],
  },
  {
    key: DIM.ICON,
    capability: "icon",
    snapshot: true,
    read: { module: "icon", functionName: "glyphColorOf" },
    intent: [{ key: INTENT.ICON, provenance: true, live: LIVE_RULE.ICON }],
  },
  {
    key: DIM.ICON_COLOR,
    capability: "iconColor",
    snapshot: true,
    read: { module: "iconColor", functionName: "iconColorOf" },
    intent: [
      { key: INTENT.ICON_COLOR, provenance: true, live: LIVE_RULE.HEX7 },
      {
        key: INTENT.ICON_COLOR_OPACITY,
        provenance: true,
        live: LIVE_RULE.PERCENT,
      },
    ],
  },
  {
    key: DIM.MARKER_COLOR,
    capability: "markerColor",
    snapshot: true,
    read: { module: "markerColor", functionName: "markerColorOf" },
    intent: [
      { key: INTENT.MARKER_COLOR, provenance: true, live: LIVE_RULE.HEX7 },
      {
        key: INTENT.MARKER_COLOR_OPACITY,
        provenance: true,
        live: LIVE_RULE.PERCENT,
      },
    ],
  },
  {
    key: DIM.LABEL,
    capability: "label",
    publicPatch: DIM.LABEL,
    intent: [{ key: INTENT.LABEL, provenance: false, live: LIVE_RULE.ANY }],
    read: { module: "label", functionName: "labelOf" },
  },
  {
    key: "name",
    capability: null,
    read: { module: null, reason: "name is a doc-to-author value, not a panel read" },
    intent: [{ key: INTENT.NAME, provenance: false, live: LIVE_RULE.STRING }],
  },
] as const satisfies readonly DimensionSpec[];

/** Intent key -> the one dimension that owns it. Derived from the table, so a
 *  key cannot be claimed twice and a consumer routes through the owner instead
 *  of re-spelling the pair. */
const INTENT_DIMENSION: ReadonlyMap<IntentKey, DimensionSpec["key"]> = new Map(
  DIMENSION_REGISTRY.flatMap(dimension =>
    dimension.intent.map(spec => [spec.key, dimension.key] as const),
  ),
);

/** The dimension owning an intent key, or undefined for a foreign key. */
const dimensionOfIntentKey = (key: IntentKey): DimensionSpec["key"] | undefined =>
  INTENT_DIMENSION.get(key);

/** LayerStylePatch domain key -> the dimension that owns it. The public style
 *  write surface is exactly this projection: a domain that is not here is not
 *  writable through LayerApi.setStyle, and a dimension that declares no
 *  `publicPatch` stays panel-internal. */
const publicPatchOf = (dimension: DimensionSpec): StylePatchDomain | undefined =>
  Object.hasOwn(dimension, "publicPatch") ? dimension.publicPatch : undefined;
const PUBLIC_STYLE_PATCH: ReadonlyMap<StylePatchDomain, DimensionSpec["key"]> = new Map(
  DIMENSION_REGISTRY.flatMap(dimension => {
    const publicPatch = publicPatchOf(dimension);
    return publicPatch === undefined ? [] : [[publicPatch, dimension.key] as const];
  }),
);

export { DIMENSION_REGISTRY, PUBLIC_STYLE_PATCH, dimensionOfIntentKey, LIVE_RULE };
export type { IntentSpec, LiveRule };
