// core/layer/command/dimensionRegistry — the one dimension registry: what dimensions exist, which intent keys they own, how each stored value is validated and parsed, and which panel role/capability slot each one reads.
//
// Before this table the same facts lived in four places: intent.ts (INTENT /
// LIVE / STYLE_KEYS / LayerOverride), persistence.ts (PARSE_OVERRIDE plus its
// helper parsers), ui/style/dimTable.ts (STYLE_DIM_TABLE) and ui/style/
// registry.ts (the per-dimension descriptors). Adding a dimension meant editing
// all four. Now this table is authoritative: LIVE, STYLE_KEYS, PARSE_OVERRIDE
// and OVERRIDE_VALUES are projections of it, and the control-side table /
// descriptors are checked against it. Persisted shapes and RECORD_VERSION do
// not change: only where the declarations live.
//
// Scope rule: this file owns declarative facts only. A panel row, gate or
// write still belongs to the control-side LayerDimension descriptor; the
// registry here supplies the key, intent keys and persistence slots it must
// use, so the two cannot disagree on what a dimension is.
import { BORDER_WEIGHT, DIM, SIZE } from "../const.js";
import {
  ICON_KIND,
  INTENT,
  type IntentKey,
  type LabelConfig,
  type LayerOverride,
  STYLE_MODE,
  type StyleMode,
  type ValueConfig,
  isIconIntent,
  isValueConfig,
} from "../intent.js";
import type { LayerCapabilities } from "../runtime/type.js";
import {
  divIconClassNameOf,
  isAllowedIconUrl,
  isGlyphSyntax,
} from "#core/leaflet/index.js";
import { VALUE_KIND, isCategoryKind } from "#core/value/index.js";
import { isHexColor, normalizeHexColor } from "#platform/color.js";

/** One intent key owned by a dimension, with the two rules that key needs. */
interface IntentSpec {
  /** The INTENT word this key is spelled with. */
  key: IntentKey;
  /** True when a user write on this key stamps provenance (LayerOverride). */
  provenance: boolean;
  /** Typed-presence rule: is the stored value the type the key promises? */
  live: (value: unknown) => boolean;
  /** Disk parser/normalizer; absent for riders that have no own disk slot. */
  parse?: (data: Record<string, unknown>) => unknown | null;
}

/** A dimension's declarative facts. Panel is null for non-panel dimensions
 *  (visibility, name) that still own intent keys / persistence. */
interface DimensionSpec {
  key: (typeof DIM)[keyof typeof DIM] | "visible" | "name";
  panel: {
    role: "layer" | "label";
    tier: "native" | "not-none";
    capSlot: keyof LayerCapabilities;
    delegatedOwned: boolean;
  } | null;
  intent: readonly IntentSpec[];
  /** Content dimensions (label) own a nested config instead of intent keys. */
  content?: { parse: (raw: unknown) => LabelConfig | null };
}

const asObject = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const isUnitInterval = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;

const isStyleMode = (value: unknown): value is StyleMode =>
  value === STYLE_MODE.SOLID ||
  value === STYLE_MODE.VALUE ||
  value === STYLE_MODE.ORIGINAL;

const isPercent = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100;

const parseZoomRange = (raw: unknown): [number, number] | null => {
  if (!Array.isArray(raw) || raw.length !== 2) return null;
  const [min, max] = raw as [unknown, unknown];
  return typeof min === "number" &&
    typeof max === "number" &&
    Number.isFinite(min) &&
    Number.isFinite(max) &&
    min <= max
    ? [min, max]
    : null;
};

/** A stored value-based fill config. kind accepts absence / numeric /
 *  category; an explicit numeric is stripped so a kindless record keeps reading
 *  as numeric, while a category keeps its kind for the apply path. */
const parseFillValue = (raw: unknown): ValueConfig | null => {
  if (!isValueConfig(raw)) return null;
  return {
    kind: isCategoryKind(raw.kind) ? VALUE_KIND.CATEGORY : undefined,
    field: raw.field,
    method: raw.method,
    scheme: raw.scheme,
    classes: raw.classes,
  } as ValueConfig;
};

const isBorderWeight = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= BORDER_WEIGHT.MIN &&
  value <= BORDER_WEIGHT.MAX;

/** A stored size: rounded first (the field steps by one), then confined to the
 *  shared bounds; outside them the value is dropped rather than clamped. */
const parseSize = (raw: unknown): number | null => {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  const rounded = Math.round(raw);
  return rounded >= SIZE.MIN && rounded <= SIZE.MAX ? rounded : null;
};

const parseHex = (raw: unknown): string | null =>
  isHexColor(raw) ? normalizeHexColor(raw) : null;

/** The ONE legacy read point for the pre-rename key; the style-mode-usage
 *  guard asserts this literal appears nowhere else in production. Exported so
 *  parseLayerState re-maps the old provenance marker through the same key. */
const LEGACY_FILL_MODE_KEY = "fillMode";
const readLegacyFillMode = (data: Record<string, unknown>): unknown =>
  data[LEGACY_FILL_MODE_KEY];

const parseFillMode = (data: Record<string, unknown>): unknown | null => {
  const mode = data.fillStyleMode ?? readLegacyFillMode(data);
  return isStyleMode(mode) ? mode : null;
};

const parseBorderMode = (data: Record<string, unknown>): unknown | null => {
  const mode = data.borderStyleMode;
  return mode === STYLE_MODE.SOLID ||
    mode === STYLE_MODE.VALUE ||
    mode === STYLE_MODE.ORIGINAL ||
    mode === STYLE_MODE.FOLLOW_FILL
    ? mode
    : null;
};

/** Icon overrides are validated per kind: a glyph is an FA6 name, a url is a
 *  whitelisted image URL, a divicon-class is a whitelisted className key. A
 *  value that fails its kind's gate drops the whole intent. */
const parseIcon = (data: Record<string, unknown>): unknown | null => {
  const icon = data.icon as { kind?: unknown; value?: unknown } | undefined;
  if (!isIconIntent(icon) || !icon) return null;
  const { kind, value } = icon;
  if (kind === ICON_KIND.GLYPH) return isGlyphSyntax(value) ? icon : null;
  if (kind === ICON_KIND.URL) return isAllowedIconUrl(value) ? icon : null;
  if (kind === ICON_KIND.DIVICON_CLASS) {
    return divIconClassNameOf(value) !== null ? icon : null;
  }
  // type-enforced: isIconIntent admits only the three kinds above; this
  // satisfies the compiler without inventing a fourth icon source.
  /* v8 ignore next */
  return null;
};

/** Tolerant label config parser: object shape + color normalization only;
 *  field-level coercion belongs to the reader that applies the config. */
const parseLabelConfig = (raw: unknown): LabelConfig | null => {
  const cfg = asObject(raw);
  if (!cfg) return null;
  const out = { ...cfg };
  if (typeof out.color === "string") out.color = normalizeHexColor(out.color);
  return out as unknown as LabelConfig;
};

const DIMENSION_REGISTRY = [
  {
    key: "visible",
    panel: null,
    intent: [
      {
        key: INTENT.VISIBLE,
        provenance: true,
        live: value => typeof value === "boolean",
        parse: data => (typeof data.visible === "boolean" ? data.visible : null),
      },
    ],
  },
  {
    key: DIM.FILL,
    panel: { role: "layer", tier: "native", capSlot: "fill", delegatedOwned: true },
    intent: [
      {
        key: INTENT.FILL_COLOR,
        provenance: true,
        live: value => typeof value === "string",
        parse: data => parseHex(data.fillColor),
      },
      {
        key: INTENT.FILL_OPACITY,
        provenance: true,
        live: value => typeof value === "number",
        parse: data => (isUnitInterval(data.fillOpacity) ? data.fillOpacity : null),
      },
      {
        key: INTENT.FILL_VALUE,
        provenance: true,
        live: isValueConfig,
        parse: data => parseFillValue(data.fillValue),
      },
      {
        key: INTENT.FILL_MODE,
        provenance: true,
        live: isStyleMode,
        parse: parseFillMode,
      },
    ],
  },
  {
    key: DIM.BORDER,
    panel: { role: "layer", tier: "native", capSlot: "stroke", delegatedOwned: true },
    intent: [
      {
        key: INTENT.BORDER_COLOR,
        provenance: true,
        live: value => typeof value === "string",
        parse: data => parseHex(data.borderColor),
      },
      {
        key: INTENT.BORDER_WEIGHT,
        provenance: true,
        live: value => typeof value === "number",
        parse: data => (isBorderWeight(data.borderWeight) ? data.borderWeight : null),
      },
      {
        key: INTENT.BORDER_VALUE,
        provenance: true,
        live: isValueConfig,
        parse: data => parseFillValue(data.borderValue),
      },
      {
        key: INTENT.BORDER_STYLE_MODE,
        provenance: true,
        live: isStyleMode,
        parse: parseBorderMode,
      },
    ],
  },
  {
    key: DIM.OPACITY,
    panel: {
      role: "layer",
      tier: "not-none",
      capSlot: "opacity",
      delegatedOwned: false,
    },
    intent: [
      {
        key: INTENT.OPACITY,
        provenance: true,
        live: value => typeof value === "number",
        parse: data => (isUnitInterval(data.opacity) ? data.opacity : null),
      },
    ],
  },
  {
    key: DIM.ZOOM_RANGE,
    panel: {
      role: "layer",
      tier: "not-none",
      capSlot: "zoomRange",
      delegatedOwned: false,
    },
    intent: [
      {
        key: INTENT.ZOOM_RANGE,
        provenance: true,
        live: value => Array.isArray(value),
        parse: data => parseZoomRange(data.zoomRange),
      },
    ],
  },
  {
    key: DIM.SIZE,
    panel: { role: "layer", tier: "native", capSlot: "size", delegatedOwned: true },
    intent: [
      {
        key: INTENT.SIZE,
        provenance: true,
        live: value => typeof value === "number" && Number.isFinite(value),
        parse: data => parseSize(data.size),
      },
    ],
  },
  {
    key: DIM.ICON,
    panel: { role: "layer", tier: "native", capSlot: "icon", delegatedOwned: true },
    intent: [
      { key: INTENT.ICON, provenance: true, live: isIconIntent, parse: parseIcon },
    ],
  },
  {
    key: DIM.ICON_COLOR,
    panel: {
      role: "layer",
      tier: "native",
      capSlot: "iconColor",
      delegatedOwned: true,
    },
    intent: [
      {
        key: INTENT.ICON_COLOR,
        provenance: true,
        live: value => isHexColor(value) && value.length === 7,
        parse: data => parseHex(data.iconColor),
      },
      {
        key: INTENT.ICON_COLOR_OPACITY,
        provenance: true,
        live: isPercent,
        parse: data =>
          isPercent(data.iconColorOpacity) ? data.iconColorOpacity : null,
      },
    ],
  },
  {
    key: DIM.MARKER_COLOR,
    panel: {
      role: "layer",
      tier: "native",
      capSlot: "markerColor",
      delegatedOwned: true,
    },
    intent: [
      {
        key: INTENT.MARKER_COLOR,
        provenance: true,
        live: value => isHexColor(value) && value.length === 7,
        parse: data => parseHex(data.markerColor),
      },
      {
        key: INTENT.MARKER_COLOR_OPACITY,
        provenance: true,
        live: isPercent,
        parse: data =>
          isPercent(data.markerColorOpacity) ? data.markerColorOpacity : null,
      },
    ],
  },
  {
    key: DIM.LABEL,
    panel: {
      role: "label",
      tier: "not-none",
      capSlot: "label",
      delegatedOwned: false,
    },
    intent: [{ key: INTENT.LABEL, provenance: false, live: value => value != null }],
    content: { parse: parseLabelConfig },
  },
  {
    key: "name",
    panel: null,
    intent: [
      {
        key: INTENT.NAME,
        provenance: false,
        live: value => typeof value === "string",
      },
    ],
  },
] as const satisfies readonly DimensionSpec[];

/** Every intent spec the table declares, in table order. */
const INTENT_SPECS: readonly IntentSpec[] = DIMENSION_REGISTRY.flatMap(
  (dimension): IntentSpec[] => [...dimension.intent],
);

/** Typed-presence rules, derived: one entry per INTENT key. */
const LIVE: Record<IntentKey, (value: unknown) => boolean> = Object.fromEntries(
  INTENT_SPECS.map(spec => [spec.key, spec.live]),
) as Record<IntentKey, (value: unknown) => boolean>;

/** Provenance-tracked style keys, derived: LayerOverride key -> INTENT word. */
const STYLE_KEYS: Record<LayerOverride, IntentKey> = Object.fromEntries(
  INTENT_SPECS.filter(spec => spec.provenance).map(spec => [spec.key, spec.key]),
) as Record<LayerOverride, IntentKey>;

/** Disk parsers, derived: one per provenance key. */
const PARSE_OVERRIDE: Record<
  LayerOverride,
  (data: Record<string, unknown>) => unknown | null
> = Object.fromEntries(
  INTENT_SPECS.filter(spec => spec.provenance && spec.parse).map(spec => [
    spec.key,
    spec.parse,
  ]),
) as Record<LayerOverride, (data: Record<string, unknown>) => unknown | null>;

const OVERRIDE_VALUES = Object.keys(PARSE_OVERRIDE) as LayerOverride[];

export {
  LEGACY_FILL_MODE_KEY,
  LIVE,
  OVERRIDE_VALUES,
  PARSE_OVERRIDE,
  STYLE_KEYS,
  parseLabelConfig,
};
