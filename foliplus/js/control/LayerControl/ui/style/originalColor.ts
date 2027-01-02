// control/LayerControl/ui/style/originalColor — original author color reading for layers
// The author's original colors as one order and one CSS gradient.
//
// The read-only "Original colors" mode states what the layer's author painted.
// Two problems live here, and neither is a styling knob:
//
//   Order. A paired branca scale ships its colors in domain order (a stepped
//   scale's own blocks, or samples of a continuous ramp), so those are used
//   exactly as shipped. A categorical layer (no scale, `legend=False`) ships
//   its distinct colors in feature-discovery order, which is arbitrary: the
//   same layer painted a different confetti order on every render. Those are
//   sorted hue → lightness, so the gradient is a stable function of the color
//   set rather than of the feature order. A continuous fallback mode (a
//   legend=False numeric layer, `{"kind": "continuous", "isOrdered": false}`)
//   is discovery-ordered too, but the intent is a sequential ramp, so those
//   are sorted lightness → hue instead: a sequential palette is
//   lightness-monotonic, and pure hue would leave a hue-wrapping palette
//   (plasma) broken.
//
//   Shape. Sixty-four `flex: none` blocks in a row were both the overflow and
//   the "no order" complaint; one `linear-gradient` cannot overflow and reads
//   as a ramp. A stepped scale keeps its bands by pinning each color between
//   two positions, so a class boundary stays a hard edge.
//
// Colors are kept verbatim — an explore layer's `missing_kwds` can put a CSS
// keyword such as `lightgrey` among hex stops, and rewriting it to a hex we
// guessed would paint something the author did not declare.
import { FILL_SCALE_KIND } from "#core/layer/index.js";
import type { LayerData } from "#foliplus/config-schema.js";
import { parseColorAlpha } from "#platform/color.js";

/** How many stops the bar keeps at most. A control-width bar cannot resolve
 *  more, and a 64-stop style attribute is a kilobyte of inline CSS for the
 *  same pixels. */
const MAX_STOPS = 12;

/** The slice of an author scale the bar's shape depends on. Derived from the
 *  generated author record instead of restating its shape by hand; that record
 *  is the one that carries the discovery-order `isOrdered` flag. */
type OriginalScale = NonNullable<
  NonNullable<LayerData[number]["fillAuthor"]>["scale"]
> | null;

type Rgb = [number, number, number];

/** `#rgb` / `#rgba` / `#rrggbb` / `#rrggbbaa` and `rgb()` / `rgba()`.
 *  A CSS keyword, a named color or an unknown function is not parsed: it is
 *  still a real color, only one this module cannot rank by hue. */
const toRgb = (color: string): Rgb | null => {
  // The common shapes (#rgb / #rrggbb and comma rgb() / rgba()) are
  // platform/color's parseColorAlpha — its header forbids a second copy.
  // Trade-off: that parser rounds an rgb() channel to its nearest hex pair
  // (Math.round) where the old hand-rolled parse kept the float. Only a
  // non-integer rgb() can see it, and only through this ranking key — the
  // hue/lightness order is not a paint, so the rounded key is unobservable.
  const common = parseColorAlpha(color);
  if (common !== null) {
    const hex = common.hex;
    return [
      parseInt(hex.slice(1, 3), 16),
      parseInt(hex.slice(3, 5), 16),
      parseInt(hex.slice(5, 7), 16),
    ];
  }
  // Only the extended shapes that parser rejects reach below: #rgba /
  // #rrggbbaa and percentage channels (parseColorAlpha does read the
  // space/slash rgb() forms and a percentage alpha; a percentage CHANNEL is
  // not a number, so it still falls through).
  const value = color.trim().toLowerCase();
  if (value.startsWith("#")) {
    const raw = value.slice(1);
    if (!/^[0-9a-f]+$/.test(raw) || ![4, 8].includes(raw.length)) {
      return null;
    }
    // Short forms repeat each digit (rgb), long forms pair them up; the
    // length check above guarantees an even split and a full set of pairs.
    const chunks =
      raw.length === 4
        ? [...raw].map(ch => ch + ch)
        : Array.from({ length: raw.length / 2 }, (_, at) =>
            raw.slice(at * 2, at * 2 + 2),
          );
    return chunks.slice(0, 3).map(chunk => parseInt(chunk, 16)) as Rgb;
  }
  const call = /^rgba?\(([^)]*)\)$/.exec(value);
  if (!call) return null;
  const parts = call[1].split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const channels = parts.slice(0, 3).map(part => {
    const number = Number.parseFloat(part);
    return part.endsWith("%") ? (number * 255) / 100 : number;
  });
  if (channels.some(channel => !Number.isFinite(channel))) return null;
  return channels.map(channel => Math.max(0, Math.min(255, channel))) as Rgb;
};

/** Hue (degrees) and lightness (0..1) — the two axes the categorical order
 *  uses. Saturation is deliberately not an axis: a gray has no hue to speak
 *  of, and ranking it by saturation would scatter it through the ramp. */
const toHueLightness = ([r, g, b]: Rgb): { hue: number; lightness: number } => {
  const red = r / 255;
  const green = g / 255;
  const blue = b / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const lightness = (max + min) / 2;
  const delta = max - min;
  if (delta === 0) return { hue: 0, lightness };
  const raw =
    max === red
      ? ((green - blue) / delta) % 6
      : max === green
        ? (blue - red) / delta + 2
        : (red - green) / delta + 4;
  return { hue: (raw * 60 + 360) % 360, lightness };
};

/** Drop repeats but keep the first position of each color: a continuous scale
 *  sampled twice at the same value, or a categorical set that repeats a
 *  color, must not paint the same stop twice. */
const dedupe = (colors: readonly string[]): string[] => {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const color of colors) {
    const text = color.trim();
    if (text === "" || seen.has(text)) continue;
    seen.add(text);
    unique.push(text);
  }
  return unique;
};

/** Hue → lightness, then the color string itself: a total order, so two
 *  renders of the same set cannot disagree. A color that does not parse (a
 *  CSS keyword) ranks after every parsed one, by name. */
const categorical = (colors: readonly string[]): string[] => {
  const rank = (color: string): [number, number, string] => {
    const rgb = toRgb(color);
    if (rgb === null) return [Number.POSITIVE_INFINITY, 0, color];
    const { hue, lightness } = toHueLightness(rgb);
    return [hue, lightness, color];
  };
  return [...colors].sort((a, b) => {
    const left = rank(a);
    const right = rank(b);
    if (left[0] !== right[0]) return left[0] - right[0];
    if (left[1] !== right[1]) return left[1] - right[1];
    return left[2] < right[2] ? -1 : left[2] > right[2] ? 1 : 0;
  });
};

/** Lightness → hue, then the color string: the continuous fallback mode's
 *  order. A sequential/continuous palette (viridis, plasma, a YlOrRd ramp) is
 *  lightness-monotonic, so ranking a discovery-order strip by lightness keeps
 *  it one contiguous ramp; hue is only the tie-break, because a hue-wrapping
 *  palette must not be re-broken by pure hue. A color that does not parse (a
 *  CSS keyword) ranks after every parsed one, by name. */
const byLightness = (colors: readonly string[]): string[] => {
  const rank = (color: string): [number, number, string] => {
    const rgb = toRgb(color);
    if (rgb === null) return [Number.POSITIVE_INFINITY, 0, color];
    const { hue, lightness } = toHueLightness(rgb);
    return [lightness, hue, color];
  };
  return [...colors].sort((a, b) => {
    const left = rank(a);
    const right = rank(b);
    if (left[0] !== right[0]) return left[0] - right[0];
    if (left[1] !== right[1]) return left[1] - right[1];
    return left[2] < right[2] ? -1 : left[2] > right[2] ? 1 : 0;
  });
};

/** Evenly spaced picks, both ends included and never the same index twice. */
const sample = (colors: readonly string[], limit: number): string[] => {
  if (colors.length <= limit) return [...colors];
  const last = colors.length - 1;
  return Array.from({ length: limit }, (_, index) => {
    return colors[Math.round((index * last) / (limit - 1))];
  });
};

const percent = (value: number): string => `${value.toFixed(2)}%`;

/** Hard bands: each color owns an equal slice of the bar. */
const bands = (colors: readonly string[]): string => {
  const step = 100 / colors.length;
  const stops = colors.map((color, index) => {
    return `${color} ${percent(index * step)} ${percent((index + 1) * step)}`;
  });
  return `linear-gradient(90deg, ${stops.join(", ")})`;
};

/** Smooth ramp: colors at even positions, both ends pinned. */
const ramp = (colors: readonly string[]): string => {
  const last = colors.length - 1;
  const stops = colors.map((color, index) => {
    return `${color} ${percent((index / last) * 100)}`;
  });
  return `linear-gradient(90deg, ${stops.join(", ")})`;
};

/** The bar's `background` value for an author record.
 *
 *  With a scale: the author's own order, shaped by its kind (a stepped scale
 *  keeps its bands, a continuous one stays smooth) — except a
 *  `{"kind": "continuous", "isOrdered": false}` fallback mode, whose stops are
 *  discovery order and are ranked lightness → hue before ramping. Without a
 *  scale: the colors ranked hue → lightness and sampled down, so a 64-color
 *  categorical layer paints one ordered gradient instead of a confetti strip.
 *  Fewer than two colors cannot make a gradient, so that case paints the
 *  single color. */
const originalGradient = (stops: readonly string[], scale?: OriginalScale): string => {
  const colors = dedupe(stops);
  if (colors.length === 0) return "";
  if (colors.length === 1) return colors[0];
  if (scale != null) {
    if (scale.isOrdered === false) {
      // Discovery order, not domain order: a legend=False continuous mode. Sort
      // lightness → hue so the ramp is one contiguous sequential gradient.
      return ramp(sample(byLightness(colors), MAX_STOPS));
    }
    const sampled = sample(colors, MAX_STOPS);
    return scale.kind === FILL_SCALE_KIND.STEPPED ? bands(sampled) : ramp(sampled);
  }
  return ramp(sample(categorical(colors), MAX_STOPS));
};

export { originalGradient };
