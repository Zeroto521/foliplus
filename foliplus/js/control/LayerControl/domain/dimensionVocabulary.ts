// control/LayerControl/domain/dimensionVocabulary — the projections of the core dimension table that the panel and persistence actually consume.
//
// The table itself lives in core (one data source, shipped once in the shared
// runtime); LIVE / STYLE_KEYS / PARSE_OVERRIDE / OVERRIDE_VALUES and the disk
// parsers live here because every consumer is a LayerControl module. Keeping
// the closures out of core is what stops a panel-only vocabulary from growing
// the bundle every other control pays for.
import {
  BORDER_WEIGHT,
  DIMENSION_REGISTRY,
  ICON_KIND,
  type IntentKey,
  type IntentSpec,
  LIVE_RULE,
  type LabelConfig,
  type LayerOverride,
  type LiveRule,
  SIZE,
  STYLE_MODE,
  type StyleMode,
  type ValueConfig,
  isIconIntent,
  isValueConfig,
} from "#core/layer/index.js";
import {
  divIconClassNameOf,
  isAllowedIconUrl,
  isGlyphSyntax,
} from "#core/leaflet/index.js";
import { VALUE_KIND, isCategoryKind, isFiniteNumber } from "#core/value/index.js";
import { isHexColor, normalizeHexColor } from "#platform/color.js";
import { asObject } from "#platform/object.js";
import { isString } from "#platform/string.js";

const isUnitInterval = (value: unknown): value is number =>
  isFiniteNumber(value) && value >= 0 && value <= 1;

const isStyleMode = (value: unknown): value is StyleMode =>
  value === STYLE_MODE.SOLID ||
  value === STYLE_MODE.VALUE ||
  value === STYLE_MODE.ORIGINAL;

const isPercent = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100;

const parseZoomRange = (raw: unknown): [number, number] | null => {
  if (!Array.isArray(raw) || raw.length !== 2) return null;
  const [min, max] = raw as [unknown, unknown];
  return isFiniteNumber(min) && isFiniteNumber(max) && min <= max ? [min, max] : null;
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
  isFiniteNumber(value) && value >= BORDER_WEIGHT.MIN && value <= BORDER_WEIGHT.MAX;

/** A stored size: rounded first (the field steps by one), then confined to the
 *  shared bounds; outside them the value is dropped rather than clamped. */
const parseSize = (raw: unknown): number | null => {
  if (!isFiniteNumber(raw)) return null;
  const rounded = Math.round(raw);
  return rounded >= SIZE.MIN && rounded <= SIZE.MAX ? rounded : null;
};

const parseHex = (raw: unknown): string | null =>
  isHexColor(raw) ? normalizeHexColor(raw) : null;

const parseFillMode = (data: Record<string, unknown>): unknown | null => {
  const mode = data.fillStyleMode;
  return isStyleMode(mode) ? mode : null;
};

const parseBorderMode = (data: Record<string, unknown>): unknown | null => {
  const mode = data.borderStyleMode;
  return Object.values(STYLE_MODE).includes(mode as StyleMode) ? mode : null;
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
const parseLabel = (raw: unknown): LabelConfig | null => {
  const config = asObject(raw);
  if (!config) return null;
  const out = { ...config };
  if (isString(out.color)) out.color = normalizeHexColor(out.color);
  return out as unknown as LabelConfig;
};

/** Every intent spec the table declares, in table order. */
const INTENT_SPECS: readonly IntentSpec[] = DIMENSION_REGISTRY.flatMap(
  (dimension): IntentSpec[] => [...dimension.intent],
);

/** The override keys one dimension owns, derived from the core table: only
 *  provenance-marked intents are LayerIntentStore keys. A descriptor never
 *  hand-copies them (registerDimension reads this); content dimensions such
 *  as label/name have no provenance intents and therefore no override slots.
 *  The keys keep the dimension's declared intent order, and that order is
 *  part of the projection contract (guards compare key by key).
 *  An unknown key returns [] rather than throwing (runtime extensions may
 *  probe first), so a misspelled DIM key is silent: call sites stay literal. */
const intentKeysOf = (dimKey: string): readonly IntentKey[] =>
  (DIMENSION_REGISTRY.find(dimension => dimension.key === dimKey)?.intent ?? [])
    .filter(intent => intent.provenance)
    .map(intent => intent.key);

/** Typed-presence predicate per rule tag; one closure per rule, not per key. */
const LIVE_BY: Record<LiveRule, (value: unknown) => boolean> = {
  [LIVE_RULE.ANY]: value => value != null,
  [LIVE_RULE.BOOLEAN]: value => typeof value === "boolean",
  [LIVE_RULE.STRING]: isString,
  [LIVE_RULE.NUMBER]: value => typeof value === "number",
  [LIVE_RULE.FINITE_NUMBER]: isFiniteNumber,
  [LIVE_RULE.ARRAY]: value => Array.isArray(value),
  [LIVE_RULE.VALUE_CONFIG]: isValueConfig,
  [LIVE_RULE.STYLE_MODE]: isStyleMode,
  [LIVE_RULE.ICON]: isIconIntent,
  [LIVE_RULE.HEX7]: value => isHexColor(value) && value.length === 7,
  [LIVE_RULE.PERCENT]: isPercent,
};

/** Typed-presence rules, derived: one entry per INTENT key. */
const LIVE: Record<IntentKey, (value: unknown) => boolean> = Object.fromEntries(
  INTENT_SPECS.map(({ key, live }) => [key, LIVE_BY[live]]),
) as Record<IntentKey, (value: unknown) => boolean>;

/** Disk parsers, one per provenance key. */
const PARSERS: Record<
  LayerOverride,
  (data: Record<string, unknown>) => unknown | null
> = {
  isVisible: data => (typeof data.isVisible === "boolean" ? data.isVisible : null),
  fillColor: data => parseHex(data.fillColor),
  fillOpacity: data => (isUnitInterval(data.fillOpacity) ? data.fillOpacity : null),
  fillValue: data => parseFillValue(data.fillValue),
  fillStyleMode: parseFillMode,
  borderColor: data => parseHex(data.borderColor),
  borderWeight: data => (isBorderWeight(data.borderWeight) ? data.borderWeight : null),
  borderValue: data => parseFillValue(data.borderValue),
  borderStyleMode: parseBorderMode,
  opacity: data => (isUnitInterval(data.opacity) ? data.opacity : null),
  zoomRange: data => parseZoomRange(data.zoomRange),
  size: data => parseSize(data.size),
  icon: parseIcon,
  iconColor: data => parseHex(data.iconColor),
  iconColorOpacity: data =>
    isPercent(data.iconColorOpacity) ? data.iconColorOpacity : null,
  markerColor: data => parseHex(data.markerColor),
  markerColorOpacity: data =>
    isPercent(data.markerColorOpacity) ? data.markerColorOpacity : null,
};

/** Disk parsers, derived: one per provenance key. */
const PARSE_OVERRIDE = Object.fromEntries(
  INTENT_SPECS.filter(spec => spec.provenance).map(spec => [
    spec.key,
    PARSERS[spec.key as LayerOverride],
  ]),
) as Record<LayerOverride, (data: Record<string, unknown>) => unknown | null>;

const OVERRIDE_VALUES = Object.keys(PARSE_OVERRIDE) as LayerOverride[];

/** Provenance-tracked style keys, derived: LayerOverride key -> INTENT word. */
const STYLE_KEYS = Object.fromEntries(OVERRIDE_VALUES.map(key => [key, key])) as Record<
  LayerOverride,
  IntentKey
>;

export { LIVE, OVERRIDE_VALUES, PARSE_OVERRIDE, STYLE_KEYS, intentKeysOf, parseLabel };
