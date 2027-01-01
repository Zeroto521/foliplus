// platform/format — Number, date and coordinate formatting for components.
// Number, date and coordinate formatting for foliplus components.
// Imported statically by components at build time.
import { intlLocale } from "./locale.js";
import type { NumberStyle } from "#foliplus/config-schema.js";

/** Label number-format presets shared by label and delegated style panels.
 *  Named rather than raw string literals so locale keys and dropdown options
 *  stay aligned with `NumberStyle`. */
const NUMBER_FORMAT = {
  AUTO: "auto",
  INT: "int",
  COMMA: "comma",
  PERCENT: "percent",
} as const satisfies Record<"AUTO" | "INT" | "COMMA" | "PERCENT", NumberStyle>;

/** Shared border-weight bounds for hexagon outlines. Owned by platform because
 *  both the panel form builder (ui/form) and the persisted-record parser
 *  (core/layer dimension registry) read them, and ui may not import core. */
const BORDER_WEIGHT = {
  MIN: 0,
  MAX: 10,
  STEP: 0.5,
  DEFAULT: 1,
} as const;

/**
 * Format a number for display.
 * @param value Value to format
 * @param style 'auto' (compact: en 1.2K, zh 1.2万 — locale-native units),
 *              'comma' (thousands separator: 6,000),
 *              'int' (plain integer, no grouping: 6000),
 *              'percent' (fraction × 100: 0.35 → 35% — for 0..1 values)
 * @param locale Locale code for 'auto'/'int', defaults to 'en'. Never
 *               consulted by 'comma', which always groups en-style.
 * @param fractionDigits Fixed fraction digits, 'comma' only (default 1). Min
 *               and max are pinned together, so decimals stay fixed rather
 *               than trailing-digit-trimmed (1.0, not 1; 2.50, not 2.5). Pass
 *               0 for whole numbers to drop the ".0". For 'percent' it caps
 *               the decimals instead (max-only, trailing digits trim).
 */
/** Formatters are immutable and expensive to construct (tens of µs each);
 *  label paths call this once per feature, so a fresh instance per call would
 *  dominate the formatting. Keyed by the complete constructor input. */
const formatters = new Map<string, Intl.NumberFormat>();
const numberFormat = (
  locale: string,
  options: Intl.NumberFormatOptions,
): Intl.NumberFormat => {
  const key = `${locale}|${JSON.stringify(options)}`;
  let nf = formatters.get(key);
  if (!nf) {
    nf = new Intl.NumberFormat(locale, options);
    formatters.set(key, nf);
  }
  return nf;
};

const formatNumber = (
  value: number,
  style: NumberStyle = NUMBER_FORMAT.AUTO,
  locale: string = "en",
  fractionDigits: number = 1,
): string => {
  // 'comma' is language-agnostic: always en grouping, fixed fraction digits.
  if (style === NUMBER_FORMAT.COMMA) {
    return numberFormat("en", {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(value);
  }

  const absVal = Math.abs(value);

  const fmt = (maxFrac: number) =>
    numberFormat(locale, {
      notation: style === NUMBER_FORMAT.AUTO && absVal >= 1000 ? "compact" : "standard",
      compactDisplay: "short",
      maximumFractionDigits: maxFrac,
    });

  // int: plain integer, no grouping separator (6000) — distinct from comma's
  // thousands separator (6,000). Both are locale-agnostic.
  if (style === NUMBER_FORMAT.INT) {
    return numberFormat(locale, {
      maximumFractionDigits: 0,
      useGrouping: false,
    }).format(value);
  }

  // percent: fraction × 100 with % suffix (0.35 → 35%) — meant for 0..1
  // fractional values such as a share/ratio column. Locale-grouped like any
  // other standard-notation format. `fractionDigits` caps the decimals
  // (max-only: trailing zeros trim, 0.3333 → 33.3% at 1, → 33% at 0).
  if (style === NUMBER_FORMAT.PERCENT) {
    return numberFormat(locale, {
      style: "percent",
      maximumFractionDigits: fractionDigits,
    }).format(value);
  }

  // auto: compact notation for large values, with fractional digits trimmed
  // once the integer part reaches 3 digits. Compact notation already renders
  // below its unit boundary without a grouping separator — zh < 10000 has no
  // ten-thousand unit, so 6000 comes out as "6000", not "6,000", which is exactly right
  // for zh/ja 4-digit grouping. No special fallback is needed.
  const nf = fmt(1);
  const intStr = nf
    .formatToParts(value)
    .filter(p => p.type === "integer")
    .map(p => p.value)
    .join("");
  return intStr.length >= 3 ? fmt(0).format(value) : nf.format(value);
};

/** Coordinate precision shared by every location readout. Kept here rather
 *  than duplicated in each component: an uncoordinated change to either side
 *  makes the same point display differently in two places. */
const LAT_LNG_PRECISION = 6;

/** A number as it reads inside a map label.
 *
 *  A label states a count or an id, so an explicit style pins the fraction
 *  digits to 0 — 'comma' otherwise inherits the one-decimal default and turns
 *  6000 into "6,000.0" on the map. `auto` already trims its own decimals.
 *
 *  Shared by the canvas hex labels (HeatmapControl) and the DOM label
 *  labels (LayerControl): the same feature must not read two ways depending on
 *  which control drew it. */
const formatLabelNumber = (
  value: number,
  style: NumberStyle = NUMBER_FORMAT.AUTO,
  locale: string = "en",
): string =>
  style === NUMBER_FORMAT.AUTO
    ? formatNumber(value, style, locale)
    : formatNumber(value, style, locale, 0);

/** One coordinate for a location readout: fixed decimals, en grouping,
 *  language-agnostic — the operator reads the number itself, not the locale. */
const formatCoord = (n: number, digits = LAT_LNG_PRECISION): string =>
  formatNumber(n, NUMBER_FORMAT.COMMA, "en", digits);

/** An lng/lat pair as the readout string, longitude leading. */
const formatLatLng = (lng: number, lat: number, digits = LAT_LNG_PRECISION): string =>
  `${formatCoord(lng, digits)}, ${formatCoord(lat, digits)}`;

/** Format a timestamp for display in the browser's local timezone.
 *
 * Accepts an epoch-ms number or any value `new Date()` can parse. Invalid
 * input returns "" so the caller can omit the row instead of showing an
 * "Invalid Date" literal.
 *
 * `locale` is a project locale code, not a BCP-47 tag — the tag mapping for
 * `Date.prototype.toLocaleString` lives in `intlLocale`.
 */
const formatTimestamp = (value: number | string, locale: string = "en"): string => {
  const date = new Date(typeof value === "number" ? value : Date.parse(value));
  if (Number.isNaN(date.getTime())) return "";
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return date.toLocaleString(intlLocale(locale), {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  });
};

/**
 * Append a unit to a UI label: withUnit("Border width", "pixels") →
 * "Border width (pixels)". The parenthesis is always the half-width form,
 * en and zh alike, so a Chinese label reads "border width (像素)".
 * The unit is a locale word (unit_px / unit_pct), never a hardcoded suffix;
 * the caller passes the already-localised label and unit, this helper only
 * joins them.
 */
const withUnit = (label: string, unit: string): string => `${label} (${unit})`;

export {
  BORDER_WEIGHT,
  NUMBER_FORMAT,
  withUnit,
  formatNumber,
  formatTimestamp,
  formatCoord,
  formatLabelNumber,
  formatLatLng,
};
