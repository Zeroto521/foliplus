// core/leaflet/markerIcon/chassis — the marker chassis sprite, geometry and
// scale: read the awesome-markers sprite from the live stylesheet (or an author
// div's inline style), measure the author's natural box, and scale the rendered
// icon about its pin tip.
//
// The sprite is read, never hardcoded: the CDN URL lives in CSS, and the probe
// is the one DOM-measurement fallback in this family. The scale wrapper exists
// because Leaflet overwrites the outer marker element's transform when it
// positions the marker, so the scale must live on an inner element.
import { MARKER_CLASS } from "../markerClassName.js";
import { isFiniteNumber } from "#core/value/index.js";

/** A captured awesome-markers chassis sprite: the URL, the
 *  background-position offset of one preset cell, and the CSS size the sheet
 *  is painted at (empty when the stylesheet names none). The size is part of
 *  the sprite's identity: a HiDPI stylesheet swaps in an @2x sheet and pins
 *  `background-size` to the 1x box, so a face that copies only URL + position
 *  paints the @2x sheet at its intrinsic (double) size. */
type ChassisSprite = { url: string; position: string; size: string };

/** One source's natural icon geometry: the box and the anchor it scales about. */
type SpriteBase = { width: number; height: number; anchorX: number; anchorY: number };

/** The chassis sprite per preset name, read from the live stylesheet (never
 *  hardcoded — the CDN URL is read, not written) or from an author div's
 *  inline style. Only a found sprite is cached: a miss means "not readable
 *  here yet" (jsdom without a stylesheet, a stylesheet that has not been
 *  applied) and the caller falls back to the library class, which is always
 *  correct for a preset at alpha 100. A later call retries the miss so a
 *  late stylesheet or inline style can still win; a hit stays one lookup. */
const chassisSpriteCache = new Map<string, ChassisSprite>();

/** Read the sprite (URL + preset offset) for a preset name. Tries, in order:
 *  1. an author div's inline backgroundImage/backgroundPosition (jsdom
 *     fixtures and inline-styled authors);
 *  2. a probe div appended to the document with the preset class, reading
 *     the live stylesheet (the real browser path — the author's own div
 *     paints the sprite via a CSS class, so its inline style is empty, and a
 *     detached div has no computed style at all). */
const readChassisSprite = (
  presetName: string,
  fallbackDiv?: HTMLElement | null,
): ChassisSprite | null => {
  const cached = chassisSpriteCache.get(presetName);
  if (cached !== undefined) return cached;
  let url = "";
  let position = "";
  let size = "";
  const inline = fallbackDiv?.style;
  if (inline?.backgroundImage && inline.backgroundImage !== "none") {
    url = inline.backgroundImage;
    position = inline.backgroundPosition || "0 0";
    size = inline.backgroundSize || "";
  }
  if (!url && typeof document !== "undefined" && document.body) {
    // dom-exempt: Leaflet-authorized sprite probe; pixel-identical class/style
    const probe = document.createElement("div");
    probe.className = `awesome-marker-icon-${presetName} awesome-marker`;
    probe.style.position = "absolute";
    probe.style.visibility = "hidden";
    probe.style.left = "-9999px"; // placement-adapter: offscreen icon probe
    // body-mount-exempt: offscreen probe, visibility:hidden + left:-9999px
    document.body.appendChild(probe);
    try {
      const computed = getComputedStyle(probe);
      url = computed.backgroundImage;
      position = computed.backgroundPosition || "0 0";
      size = computed.backgroundSize || "";
    } catch {
      // A hostile or broken CSS environment reads as "not available here".
      // The miss is not cached, so a later call with a working stylesheet can
      // still succeed; the probe is removed by the finally below.
    } finally {
      probe.remove();
    }
  }
  const sprite = /^url\(/.test(url) ? { url, position, size } : null;
  if (sprite) chassisSpriteCache.set(presetName, sprite);
  return sprite;
};

/** Scale a source's natural box and anchor to a declared whole-icon pixel
 *  edge. One rule for every source (divIcon or sprite): the factor is
 *  declared/width, the box grows by it, the horizontal anchor (a center) is
 *  floored so it stays inside the box, and the vertical anchor (the pin tip) is
 *  rounded. An absent/invalid declared size is a no-op: factor 1, declared
 *  false, the base geometry unchanged. */
type IconScalePlan = {
  factor: number;
  isDeclared: boolean;
  size: [number, number];
  anchor: [number, number];
};

const scaleBox = (
  base: SpriteBase,
  declaredSize: number | undefined,
): IconScalePlan => {
  const size =
    isFiniteNumber(declaredSize) && declaredSize > 0 ? declaredSize : undefined;
  const factor = size === undefined ? 1 : size / base.width;
  return {
    factor,
    isDeclared: size !== undefined,
    size: [Math.round(base.width * factor), Math.round(base.height * factor)],
    anchor: [Math.floor(base.anchorX * factor), Math.round(base.anchorY * factor)],
  };
};
/** Awesome-markers sprite natural box (the CDN's real geometry).
 *  spriteBaseOf falls back to this when the author declares no iconSize.
 *  Tests intentionally use a DIFFERENT fixture size ([36,46]) to prove the
 *  code reads the author's declared size, not a hard-coded default — see
 *  the markerIcon.test.ts scale test. */
const AWESOME_MARKERS_DEFAULT_SIZE: [number, number] = [35, 45];

/** The author's sprite geometry (natural box + anchor), read once per
 *  build so the scale factor is measured from the ACTUAL path's base —
 *  the awesome-markers sprite is 35x45 / [17,42], the div-icon 25x41 /
 *  [12,41], so a single hard-coded BASE_WIDTH would mis-scale one of them
 *  (the defect the task pins). Falls back to the awesome-markers default
 *  when the author names no size. */
const spriteBaseOf = (author: unknown): SpriteBase => {
  const opts = (
    author as {
      options?: {
        iconSize?: number | [number, number];
        iconAnchor?: number | [number, number];
      };
    }
  )?.options;
  const size = Array.isArray(opts?.iconSize)
    ? opts.iconSize
    : AWESOME_MARKERS_DEFAULT_SIZE;
  const anchor = Array.isArray(opts?.iconAnchor)
    ? opts.iconAnchor
    : ([Math.floor(size[0] / 2), size[1]] as [number, number]);
  return { width: size[0], height: size[1], anchorX: anchor[0], anchorY: anchor[1] };
};

/** Scale an already-built awesome-markers chassis to a declared whole-icon
 *  pixel edge. Leaflet positions the marker by writing a translate3d on the
 *  SAME element after setIcon, so any scale placed there is overwritten (the
 *  defect) — the scale therefore lives on an INNER wrapper that carries the
 *  sprite content, while the outer box (already sized to the scaled
 *  iconSize/anchor by the caller) stays the Leaflet-positioned frame. The
 *  sprite stays pixel-identical internally (no background-size recompute),
 *  only the drawn size changes; scaling about (0,0) with the outer box
 *  pre-sized means the pin tip lands on the scaled anchor = the point. An
 *  absent/invalid declared size is a no-op (the caller passes scale=1). */
const applyDeclaredIconScale = (
  div: HTMLElement,
  base: SpriteBase,
  scale: number,
): void => {
  if (scale === 1) return;
  // dom-exempt: sprite scale wrapper; pixel-identical inline paint
  const inner = document.createElement("div");
  // The inner carries the sprite paint: the class (which the author's
  // _setIconStyles painted), the inline background, and the glyph/chassis
  // children. The outer box is only the Leaflet-positioned frame.
  inner.className = div.className;
  // Dedicated vocabulary class so CSS and tests can find the scale wrapper
  // without relying on the outer-to-inner structural relationship.
  inner.classList.add(MARKER_CLASS.SCALE_WRAPPER);
  inner.style.backgroundImage = div.style.backgroundImage;
  inner.style.backgroundPosition = div.style.backgroundPosition;
  inner.style.width = `${base.width}px`;
  inner.style.height = `${base.height}px`;
  inner.style.transformOrigin = "0 0";
  inner.style.transform = `scale(${scale})`;
  while (div.firstChild) inner.appendChild(div.firstChild);
  // The outer no longer paints the sprite (the inner does).
  div.style.backgroundImage = "none";
  div.style.backgroundPosition = "";
  div.appendChild(inner);
};

export type { IconScalePlan, SpriteBase };
export { applyDeclaredIconScale, readChassisSprite, scaleBox, spriteBaseOf };
