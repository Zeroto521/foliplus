// platform/color — the single home for color parse/compose/normalize primitives.
// Every consumer imports from here; a second hand-rolled hex regex is a drift
// the guard test catches (see test/js/platform/color.test.ts).
import { isString } from "./string.js";

/** Expand #rgb to #rrggbb so <input type=color> accepts Python's "#fff".
 *  Values that are not a 3-digit hex pass through unchanged. */
const normalizeHexColor = (value: string): string => {
  if (/^#[0-9a-fA-F]{3}$/.test(value)) {
    const [r, g, b] = value.slice(1);
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return value;
};

/** True when the value is a 3- or 6-digit hex string — the only shape the
 *  persisted record accepts (a corrupt entry cannot leak into the panel).
 *  KEEP IN STEP with _HEX_COLOR_RE in foliplus/_declaration/paint.py — that regex
 *  is a hand-copied twin of this one (pinned by test/js/guard/twin-literal-sync.test.ts);
 *  if one side widens the shape the other must widen too. */
const isHexColor = (value: unknown): value is string =>
  isString(value) && /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(value);

/** Normalize one paint color for reporting: a 3- or 6-digit hex becomes
 *  lower-case #rrggbb, every other spelling passes through unchanged (a named
 *  CSS color is what the map draws; re-inventing it would lie). An empty,
 *  whitespace-only or non-string value answers "" - no paint. */
const paintColorOf = (value: unknown): string => {
  if (!isString(value) || value.trim() === "") return "";
  return isHexColor(value) ? normalizeHexColor(value).toLowerCase() : value;
};

/** Parse a CSS color string into its hex + alpha-percent pair.
 *
 *  Accepts #rgb, #rrggbb, rgb(r, g, b) and rgba(r, g, b, a), in the legacy
 *  comma form or the CSS Color 4 space/slash form (rgb(255 0 0 / 50%)) with an
 *  optional percentage alpha. The browser normalizes style.color to the
 *  rgb/rgba forms with a as a 0-1 float; a missing alpha means 100 (opaque).
 *  Returns null for a value we cannot turn
 *  into a hex+alpha pair — a named color, a CSS variable, an empty string —
 *  so the caller keeps the raw string and treats it as opaque (honest: the
 *  author painted a name the derive must not re-invent). */
const parseColorAlpha = (css: string): { hex: string; alpha: number } | null => {
  const value = css.trim();
  if (value === "") return null;
  let m = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(value);
  if (m) {
    let hex = value;
    if (m[1].length === 3) {
      const [r, g, b] = m[1];
      hex = `#${r}${r}${g}${g}${b}${b}`;
    }
    return { hex: hex.toLowerCase(), alpha: 100 };
  }
  // The browser serializes style.color as rgb()/rgba(), either in the legacy
  // comma form (3 or 4 comma-separated components) or in the CSS Color 4 space
  // form with an optional "/ alpha" (the alpha may be a percentage). The two
  // shapes are matched separately: a mixed separator is invalid CSS and must
  // not be guessed into a color.
  m = /^rgba?\(([^()]*)\)$/.exec(value);
  if (m) {
    const comma =
      /^\s*([^\s,/]+)\s*,\s*([^\s,/]+)\s*,\s*([^\s,/]+)\s*(?:,\s*([^\s,/]+)\s*)?$/.exec(
        m[1],
      );
    const space =
      /^\s*([^\s,/]+)\s+([^\s,/]+)\s+([^\s,/]+)\s*(?:\/\s*([^\s,/]+)\s*)?$/.exec(m[1]);
    const match = comma ?? space;
    if (match) {
      const channels = [match[1], match[2], match[3]].map(Number);
      const alphaPart = match[4];
      const alpha =
        alphaPart === undefined
          ? 1
          : alphaPart.endsWith("%")
            ? Number(alphaPart.slice(0, -1)) / 100
            : Number(alphaPart);
      if (channels.every(Number.isFinite) && Number.isFinite(alpha)) {
        const toHex = (n: number): string =>
          Math.max(0, Math.min(255, Math.round(n)))
            .toString(16)
            .padStart(2, "0");
        return {
          hex: `#${toHex(channels[0])}${toHex(channels[1])}${toHex(channels[2])}`,
          alpha: Math.round(Math.max(0, Math.min(1, alpha)) * 100),
        };
      }
    }
  }
  return null;
};

/** Compose a hex color plus an alpha percent into one CSS color string.
 *  Alpha 100 is the hex itself (no rgba noise); below 100 it is the
 *  rgba(r, g, b, a) form, so the glyph carries one color string and the
 *  alpha rides it — the single compose point for the color+opacity pair. */
const composeColorAlpha = (hex: string, alpha: number): string => {
  const a = Math.round(alpha);
  if (a >= 100) return hex;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${a / 100})`;
};

export {
  composeColorAlpha,
  isHexColor,
  normalizeHexColor,
  paintColorOf,
  parseColorAlpha,
};
