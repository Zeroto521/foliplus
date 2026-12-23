// core/leaflet/markerIcon/build — build the derived marker icon: a URL icon, a
// whitelisted divIcon class, or the glyph/chassis derive over the author's icon.
//
// The glyph swap uses the DERIVE approach (lead-verified): the author's icon
// object is the prototype of a derived object whose `createIcon` is overridden
// to swap only the inner <i> symbol. The chassis (sprite background / className
// / iconSize / shadow) is inherited verbatim — the marker keeps the author's
// exact look minus the symbol.
import {
  DEFAULT_GLYPH,
  DEFAULT_GLYPH_PREFIX,
  glyphAvailable,
  glyphHtml,
  resolveGlyph,
} from "../glyphSource.js";
import { divIconClassNameOf } from "../iconSource.js";
import { MARKER_CLASS } from "../markerClassName.js";
import { presetNameOfHex } from "../markerColorPreset.js";
import { authorGlyphColorOf } from "./author.js";
import {
  type IconScalePlan,
  type SpriteBase,
  applyDeclaredIconScale,
  readChassisSprite,
  scaleBox,
  spriteBaseOf,
} from "./chassis.js";
import { composeColorAlpha, parseColorAlpha } from "#platform/color.js";
import { createLogger } from "#platform/log.js";

const log = createLogger("markerIcon");
/** Glyph names already warned as unavailable — warn once per name, not per
 *  leaf walk. The CSS is static, so a second encounter of the same name is
 *  the same fact. */
const warnedGlyphs = new Set<string>();

/** One paint decision for a marker leaf. build and apply both read it, so the
 *  derived icon and the in-place fast path cannot drift: the chassis span, the
 *  mounted glyph token and the whole-icon scale are answered once. */
type IconPaintInput = {
  /** The REQUESTED glyph (not yet resolved); null names no glyph, which
   *  matches whatever is mounted and renders the panel default circle. */
  glyph: string | null;
  prefix: string;
  /** The icon's natural geometry: the author's for a sprite, the built-in
   *  divIcon box otherwise. */
  base: SpriteBase;
  /** The AUTHOR-DECLARED whole-icon pixel size; absent keeps the base. */
  declaredSize?: number;
  markerColor?: string;
  markerColorOpacity?: number;
};

type IconPaintPlan = {
  /** True when the chassis needs a span: a custom hex, or a preset below full
   *  opacity. A preset at 100 paints the library class alone. */
  span: boolean;
  /** The mounted glyph token a repaint must match, normalised once: an
   *  explicit fa- prefix and the circle fallback for a null glyph. */
  glyphToken: string;
  /** The FontAwesome family the token must be mounted under. */
  glyphPrefix: string;
  /** The chassis paint, or null when the write names no chassis colour. */
  chassis: { preset: string | null; hex: string; opacity: number } | null;
  /** Whole-icon scale about the pin tip, from the base's own geometry. */
  scale: IconScalePlan;
};

/** The part of a paint plan the mounted DOM can prove: the glyph it carries,
 *  whether a chassis span exists, and the whole-icon scale. Chassis colour and
 *  opacity are paint payload, not identity - an in-place write re-derives them,
 *  which is the point of the fast path. Every in-place decision compares this
 *  identity, so a field that cannot be re-painted in place must live here
 *  instead of in one caller's ad-hoc check. */
type IconPlanIdentity = {
  glyphToken: string;
  glyphPrefix: string;
  span: boolean;
  scaleFactor: number;
};

const identityOf = (plan: IconPaintPlan): IconPlanIdentity => ({
  glyphToken: plan.glyphToken,
  glyphPrefix: plan.glyphPrefix,
  span: plan.span,
  scaleFactor: plan.scale.factor,
});

const planIconPaint = (input: IconPaintInput): IconPaintPlan => {
  const opacity = input.markerColorOpacity ?? 100;
  const preset =
    input.markerColor === undefined ? null : presetNameOfHex(input.markerColor);
  const name = input.glyph ?? DEFAULT_GLYPH;
  return {
    span: input.markerColor !== undefined && (preset === null || opacity < 100),
    glyphToken: name.startsWith("fa-") ? name : `fa-${name}`,
    glyphPrefix: input.prefix,
    chassis:
      input.markerColor === undefined
        ? null
        : { preset, hex: input.markerColor, opacity },
    scale: scaleBox(input.base, input.declaredSize),
  };
};

/** Build a native `L.Icon` from a user URL — the URL icon source. The URL
 *  becomes the `<img>` `src` Leaflet loads natively (no HTML of ours, so a
 *  whitelisted URL is the only injection face and it is already gated by
 *  `isAllowedIconUrl` at the intent/persistence layer). `loading=lazy` +
 *  `decoding=async` keep a layer of many URL markers from firing every
 *  request at once, and `onerror` degrades honestly to the author's captured
 *  icon (never a fabricated divIcon), matching the glyph path's fallback. */
const buildUrlIcon = (opts: { url: string; author: unknown }): unknown => {
  const icon = new L.Icon({ iconUrl: opts.url }) as {
    options: { iconUrl: string; loading?: string; decoding?: string };
    createIcon: () => HTMLElement;
    _createImg?: () => HTMLImageElement;
    _setIconStyles?: (img: HTMLElement, name: string) => void;
  };
  icon.options.loading = "lazy";
  icon.options.decoding = "async";
  const authorCreate = (opts.author as { createIcon?: unknown } | undefined)
    ?.createIcon;
  const create =
    typeof icon._createImg === "function"
      ? () => {
          const img = icon._createImg!();
          img.src = opts.url;
          img.alt = "";
          // listener-exempt: leaf-DOM <img> error handler, replaced with the author icon on fallback
          img.onerror = () => {
            // Honest degradation: a URL that fails to load falls back to the
            // author's captured icon (or the Leaflet default), never a fabricated
            // divIcon. Leaflet's own createIcon(null) re-runs the author paint.
            try {
              const fresh = authorCreate
                ? (authorCreate as () => HTMLElement).call(opts.author)
                : null;
              if (fresh && img.parentNode) img.parentNode.replaceChild(fresh, img);
            } catch {
              // A hostile author createIcon throwing here must not break the map:
              // the broken <img> stays (the browser shows its own broken-image
              // state) rather than the walk dying mid-tree.
            }
          };
          if (typeof icon._setIconStyles === "function") {
            icon._setIconStyles(img, "icon");
          }
          return img;
        }
      : typeof authorCreate === "function"
        ? () => (authorCreate as () => HTMLElement).call(opts.author)
        : // dom-exempt: Leaflet createIcon default image factory
          () => document.createElement("img");
  icon.createIcon = create;
  return icon;
};

/** Build the authorized divIcon source: a whitelisted `className` plus the
 *  plain-text glyph the shared renderer emits (never innerHTML of our own —
 *  the only HTML is glyphHtml's text-safe `<i>`). A shape whose key is not in
 *  the whitelist degrades to the author icon; the inner glyph always resolves
 *  through resolveGlyph, so an invalid glyph name falls back the same way the
 *  glyph source does. */
const buildDivIconClassIcon = (opts: {
  shape: string;
  glyph: string;
  author: unknown;
  color?: string;
  opacity?: number;
  prefix?: string;
}): unknown => {
  const className = divIconClassNameOf(opts.shape);
  if (className === null) return opts.author;
  const glyph = resolveGlyph(opts.glyph) ?? DEFAULT_GLYPH;
  const prefix = opts.prefix ?? DEFAULT_GLYPH_PREFIX;
  const paint = composeColorAlpha(opts.color ?? "#fff", opts.opacity ?? 100);
  return L.divIcon({
    className,
    html: glyphHtml(glyph, "", `color:${paint}`, prefix),
    iconSize: [25, 41],
    iconAnchor: [12, 41],
  });
};

const buildMarkerIcon = (opts: {
  /** The author’s captured icon object (or the Leaflet default prototype). */
  author: unknown;
  /** The glyph name to render. */
  glyph: string;
  /** A user-set icon color (hex) to merge into the same construction as
   *  the glyph — `setIcon` replaces the whole icon object, so the color and
   *  the glyph must land in one derived icon, never two successive writes. */
  color?: string;
  /** A user-set chassis color (hex). A hex that is one of the 19
   *  awesome-markers presets keeps the library’s sprite class (pixel-identical);
   *  a non-preset hex takes the flat mask (the sprite as a mask-image, the
   *  baked gradient/stroke lost — the sprite’s physical limit). Independent of
   *  the glyph color: both must land in the SAME derived icon, one `setIcon`. */
  markerColor?: string;
  /** A user-set chassis opacity (0-100 integer). Absent = opaque (100). Rides
   *  the chassis span’s opacity (both preset and custom), so the glyph is
   *  unaffected. Independent of the glyph opacity. */
  markerColorOpacity?: number;
  /** A user-set glyph opacity (0-100 integer). Absent = opaque (100), which
   *  keeps the author’s own alpha when only the color is re-derived. */
  opacity?: number;
  /** The FontAwesome family the applied glyph renders under — the panel's
   *  control-level prefix (coerced), not the author's, because the applied
   *  glyph is a panel choice. */
  prefix?: string;
  /** The AUTHOR-DECLARED icon pixel size (foliplus icon_size), the whole-icon
   *  box edge every marker leaf scales to. Absent = the built-in size (the
   *  25x41 div-icon / the author's own awesome-markers sprite), so a layer
   *  that declares nothing renders exactly as before. A declared size scales
   *  the box and the anchor together so the pin tip stays on the point. */
  iconSize?: number;
}): unknown => {
  const author = opts.author as
    { createIcon?: () => HTMLElement; options?: { iconColor?: string } } | undefined;
  if (!author || typeof author.createIcon !== "function") return opts.author;
  // Leaflet’s L.Icon.Default builds an <img> in createIcon; a DivIcon (or an
  // awesome-markers icon) builds a <div>. For the default chassis, reusing the
  // author’s <img> and setting innerHTML is a no-op (an <img> has no children),
  // so the glyph would silently vanish and Leaflet would fall back to the
  // default anchor, dropping the glyph below the point. Take the default icon
  // down a dedicated DivIcon branch that carries the glyph in an HTML shell and
  // pins the default 25x41 / [12,41] anchor (task #932 step 1).
  const isDefaultIcon =
    author instanceof L.Icon.Default ||
    author.createIcon?.() instanceof HTMLImageElement;
  const glyph = resolveGlyph(opts.glyph);
  const prefix = opts.prefix ?? DEFAULT_GLYPH_PREFIX;
  // One geometry source for both branches: the built-in divIcon box or the
  // author's own sprite geometry, scaled by the same rule.
  const base: SpriteBase = isDefaultIcon
    ? { width: 25, height: 41, anchorX: 12.5, anchorY: 41 }
    : spriteBaseOf(author);
  const plan = planIconPaint({
    glyph: opts.glyph,
    prefix,
    base,
    declaredSize: opts.iconSize,
    markerColor: opts.markerColor,
    markerColorOpacity: opts.markerColorOpacity,
  });
  // The glyph and the chassis are orthogonal. A chassis-color write
  // (markerColor) must still re-derive the chassis even when the glyph name
  // is not a painted FA6 name — the author’s own inner glyph is kept, and
  // only the chassis (pin background) changes. A glyph-only write degrades
  // honestly to the author icon (no substituted symbol, no tofu).
  const glyphRenderable = glyph !== null && glyphAvailable(glyph, prefix);
  if (glyph !== null && !glyphRenderable && !warnedGlyphs.has(glyph)) {
    warnedGlyphs.add(glyph);
    log.warn(
      `glyph "${glyph}" is not in the loaded FontAwesome stylesheet — keeping the author glyph`,
    );
  }
  const wantChassis = opts.markerColor !== undefined;
  if (!wantChassis && !glyphRenderable) {
    // A pure glyph write (no chassis change) with a non-renderable name keeps
    // the author’s icon — the honest degradation, never a substituted symbol.
    return opts.author;
  }
  // The chassis color path needs the preset verdict. `presetNameOfHex` maps a
  // user hex back to a preset name when it is exactly one of the 19; a
  // non-preset hex (or a bogus value a caller failed to validate) takes the
  // mask path. The author’s declared preset name maps forward to its hex for
  // the row default (done by the caller); here the direction is the reverse.
  if (isDefaultIcon) {
    // The default chassis is an <img> — there is no awesome-markers sprite
    // to re-color, and a non-renderable glyph would be tofu. A chassis write
    // cannot reach here (the capability gate admits div-based icons only),
    // so keep the author icon when the glyph isn’t renderable.
    if (!glyphRenderable) return opts.author;
    // The default chassis carries no author paint to inherit, so paint the
    // glyph explicitly — white when neither the user nor the author named a
    // color, the same default the derive path uses. One color, one alpha.
    const defaultPaint = composeColorAlpha(opts.color ?? "#fff", opts.opacity ?? 100);
    // A declared icon size scales the built-in 25x41 box and its [12,41]
    // anchor by one factor, so the pin tip stays pinned and the glyph grows
    // or shrinks as a single box.
    return L.divIcon({
      className: MARKER_CLASS.DEFAULT,
      html: glyphHtml(glyph, "", `color:${defaultPaint}`, prefix),
      iconSize: plan.scale.size,
      iconAnchor: plan.scale.anchor,
    });
  }
  const derived = Object.create(author) as {
    createIcon: () => HTMLElement | undefined;
    createShadow?: () => HTMLElement | undefined;
  };
  // A declared icon size scales the sprite path's box and anchor BEFORE the
  // author's createIcon runs, so its own `_setIconStyles` sizes the outer div
  // to the scaled box (width/height) and offsets it by the scaled anchor —
  // the outer div is then the Leaflet-positioned frame of the enlarged icon,
  // and the inner scale (in applyDeclaredIconScale) only paints the sprite
  // content at that size. The base is measured from the author's own geometry
  // (defect: a hard-coded BASE_WIDTH mis-scaled the sprite path).
  derived.createIcon = function (this: unknown) {
    // Reuse the author’s own chassis build and swap only the inner
    // content — className, backgroundImage/backgroundPosition, iconSize
    // and popupAnchor stay pixel-identical by construction, which is
    // exactly the DOM-level contract the lead pinned (m01511).
    // A user chassis color re-derives the preset class through the author’s
    // own `_setIconStyles` (the awesome-markers override paints
    // `awesome-marker-icon-<color>` from `options.markerColor`), so the
    // sprite — gradient, stroke, offsets — is never re-created in CSS.
    // A declared icon size scales the box/anchor (computed above); a shallow
    // spread would drop the awesome-markers DEFAULT options (className,
    // iconSize, anchors, shadow...) that the constructor inherits through
    // the prototype chain — inherit the author’s options object so the
    // defaults stay reachable, then override on top.
    const authorOptions = (author as { options?: object }).options;
    const overrides: Record<string, unknown> = {};
    if (plan.chassis) {
      overrides.markerColor = plan.chassis.preset ?? plan.chassis.hex;
    }
    if (plan.scale.declared) {
      overrides.iconSize = plan.scale.size;
      overrides.iconAnchor = plan.scale.anchor;
    }
    if (Object.keys(overrides).length > 0) {
      (this as { options?: object }).options = Object.assign(
        Object.create(authorOptions ?? null),
        overrides,
      );
    }
    const div = author.createIcon?.call(this) as HTMLElement | undefined;
    if (!div) return div;
    // Carry the author’s inner <i> class + inline color (awesome-markers
    // paints `icon-white` via a class and an inline color), so our glyph
    // inherits the same paint. No inline author color -> white (a computed
    // color is not a signal: every element computes one, so reading it would
    // turn "the author named nothing" into black). The color dimension
    // itself is the icon color dimension.
    const authorInner = div.querySelector("i");
    // The user's color wins; else the author's own glyph paint, read in ONE
    // order by the shared authorGlyphColorOf (the inner <i> inline color —
    // awesome-markers paints the glyph inline, the same paint the author's
    // createIcon produced — else the declared iconColor option); else white.
    // options.markerColor is the CHASSIS color (the pin's background) — the
    // chassis is handled in buildMarkerIcon's markerColor path above, never
    // read as a glyph source here. One derivation, one paint — color and
    // glyph never split.
    const iconColor = opts.color ?? authorGlyphColorOf(author, div) ?? "#fff";
    // One paint, one alpha. A user color paints at the user's opacity
    // (default 100 = opaque); an author-derived color keeps the author's own
    // alpha parsed from the source, so an opacity-only write never silently
    // resets the alpha the author drew.
    const intentColor = typeof opts.color === "string";
    const parsed = parseColorAlpha(iconColor);
    const paintHex = parsed?.hex ?? iconColor;
    const paintAlpha = intentColor ? (opts.opacity ?? 100) : (parsed?.alpha ?? 100);
    const paint = composeColorAlpha(paintHex, paintAlpha);
    // Drop the author’s own icon-font classes (fa / fas / fa-star /
    // glyphicon-*) so only the paint classes survive and our FA glyph is the
    // one thing painting.
    const authorClass = (authorInner?.className ?? "")
      .split(/\s+/)
      .filter(
        cls =>
          cls &&
          !/^fa[srbl]?$/.test(cls) &&
          !cls.startsWith("fa-") &&
          !cls.startsWith("glyphicon"),
      )
      .join(" ");
    // A chassis-only write with a non-renderable glyph name keeps the
    // author’s inner glyph verbatim — only the chassis (pin background)
    // re-derives. The glyph is honest degradation, never a substituted symbol.
    if (glyphRenderable) {
      // dom-exempt: static glyph SVG from glyphHtml, never caller text
      div.innerHTML = glyphHtml(glyph, authorClass, `color:${paint}`, prefix);
    }
    // The chassis span: carries ONLY the pin pixels with its own opacity, so
    // the glyph <i> (a sibling) is never faded with the pin. Two shapes:
    //   • preset + alpha 100 — the library class already paints the sprite
    //     pixel-identical (#1033); NO span, NO extra DOM (the fastest, and the
    //     preset round-trip stays author-identical).
    //   • preset + alpha < 100 — a span with the sprite as a background and
    //     the alpha as the span’s opacity (gradient/stroke preserved).
    //   • custom (any alpha) — a span with the sprite as a MASK (same URL,
    //     same offset) and `background-color: <hex>` as the paint; the baked
    //     gradient/stroke are color channels, not alpha, so they are lost (the
    //     sprite’s physical limit — documented in the PR).
    // The container div keeps the library sprite class (the author’s own
    // createIcon painted it via _setIconStyles); when a span carries the pin,
    // the container’s sprite is cleared so the pin is painted once.
    if (plan.span && plan.chassis) {
      const chassis = plan.chassis;
      const sprite = readChassisSprite(chassis.preset ?? "blue", div);
      if (sprite) {
        div.style.backgroundImage = "none";
        // dom-exempt: chassis span carries sprite pixels, pixel-identical
        const span = document.createElement("span");
        span.className = MARKER_CLASS.CHASSIS;
        if (chassis.preset) {
          span.style.backgroundImage = sprite.url;
          span.style.backgroundPosition = sprite.position;
          span.style.backgroundRepeat = "no-repeat";
          if (sprite.size) span.style.backgroundSize = sprite.size;
        } else {
          span.style.maskImage = sprite.url;
          span.style.maskPosition = sprite.position;
          span.style.maskRepeat = "no-repeat";
          // The span carries the face geometry whole: the sheet's CSS size is
          // what keeps an @2x HiDPI sprite painted at the 1x box.
          if (sprite.size) span.style.maskSize = sprite.size;
          span.style.backgroundColor = chassis.hex;
        }
        if (chassis.opacity < 100) span.style.opacity = String(chassis.opacity / 100);
        div.appendChild(span);
      }
    }
    // A declared icon size scales the WHOLE rendered chassis (sprite + glyph)
    // by one uniform transform on an INNER wrapper, so the awesome-markers
    // sprite stays pixel-identical internally (no background-size recompute)
    // and only the drawn size changes. Leaflet overwrites the OUTER div's
    // transform when it positions the marker (setTransform), so the scale
    // must not live on the outer element; the outer box is already sized to
    // the scaled iconSize/anchor (above), so the pin tip lands on the point.
    applyDeclaredIconScale(div, base, plan.scale.factor);
    return div;
  };
  return derived;
};

export type { IconPaintPlan };
export {
  buildDivIconClassIcon,
  buildMarkerIcon,
  buildUrlIcon,
  identityOf,
  planIconPaint,
};
