// control/ExportControl/renderer/markerSprite — collect exportable marker roots and paint the sprite chassis channel.
import * as CONST from "../const.js";
import type { RenderContext } from "../type.js";
import {
  isExportExcluded,
  isTransparentColor,
  isVisible,
  loadImageBitmap,
} from "../util.js";
import { effectiveOpacity, noteAssetFailure, pooledEach, withAlpha } from "./util.js";
import { walkLeaf } from "#core/layer/index.js";
import { layerShadow } from "#core/leafletAdapter.js";
import { dom } from "#platform/dom.js";

/** Whether a root element may be drawn — the export's single admission filter,
 *  shared by the pane sweep and the per-leaf shadow channel so both admit and
 *  reject exactly the same DOM.
 *
 *  Canvas and SVG roots belong to dedicated passes.  `isExportExcluded` covers
 *  the declarative opt-out (self or marked ancestor), the nested check drops a
 *  root that only *contains* a marked descendant (a root is drawn whole, never
 *  as a subtree), and the computed display drops what CSS hides.
 *
 *  The SVG test is on the namespace, not on `tagName`: an `<svg>` element lives
 *  in the SVG namespace, so an HTML document reports its tag name lowercase
 *  (`"svg"`) and `tagName === "SVG"` never matched — renderer roots were swept
 *  in as marker roots and painted a second time by the remaining-types pass.
 *  The namespace is realm-independent too (an svg inside an iframe's document
 *  still answers SVG_NS). */
const isAdmittedRoot = (el: HTMLElement): boolean =>
  el.tagName !== "CANVAS" &&
  el.namespaceURI !== CONST.SVG_NS &&
  !isExportExcluded(el) &&
  !el.querySelector(CONST.SEL.SKIP_EXPORT) &&
  window.getComputedStyle(el).display !== "none";

/** Collect the exportable roots of a set of panes. */
const collectPaneRoots = (paneNames: readonly string[]): HTMLElement[] => {
  const roots: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();
  for (const paneName of paneNames) {
    const pane = map.getPane(paneName);
    if (!pane) continue;
    for (let i = 0; i < pane.children.length; i++) {
      const el = pane.children[i] as HTMLElement;
      if (!isAdmittedRoot(el)) continue;
      if (seen.has(el)) continue;
      seen.add(el);
      roots.push(el);
    }
  }
  return roots;
};

/** The pane a shadow element actually rides in, resolved from its real DOM
 *  ancestry — never from `options.shadowPane`.  A declared name is boilerplate
 *  (Leaflet's own default is `"shadowPane"` for every marker) and can collide
 *  with a content pane's name; excluding by declaration would then drop that
 *  whole content pane from every layer's walk.  The element's parent chain is
 *  the same fact this channel already trusts when it reads `layerShadow(leaf)`. */
const paneNameOf = (el: HTMLElement): string | null => {
  const panes = map.getPanes() as Record<string, HTMLElement | undefined>;
  for (let node = el.parentElement; node; node = node.parentElement) {
    for (const name of Object.keys(panes)) {
      if (panes[name] === node) return name;
    }
  }
  return null;
};

/** Collect one layer's marker-shadow roots — each leaf's own `_shadow` element
 *  — and record the pane names those shadows *actually* ride in.
 *
 *  The leaf is the source, not the pane.  A marker's shadow can be mounted in
 *  the layer's own shadow pane (#733), left in Leaflet's shared `shadowPane`
 *  (no per-layer carrier, or a pin that never ran), or sit in a custom pane
 *  several layers share — and the pane may even be empty while the shadow is
 *  still attached to its icon.  Reading `options.shadowPane` alone missed the
 *  first two and emptied the export's shadow channel on real maps; reading
 *  `layerShadow(leaf)` covers every case, and it keeps the channel per-layer:
 *  a shared pane is never swept wholesale, so another layer's shadows are not
 *  redrawn here.
 *
 *  `paneNames` is the export-wide accumulator.  A custom shadow pane can be
 *  shared by several layers, and no layer's content walk may paint that pane as
 *  content, so the names are collected across the whole export before any
 *  content pane is resolved (see `renderer/index`'s render()).  Each name is
 *  the shadow's real parent pane, added only for a shadow that was actually
 *  admitted: an excluded or hidden shadow cannot be mistaken for content
 *  anyway, because the content sweep runs the same admission filter. */
const collectLayerShadows = (layer: L.Layer, paneNames: Set<string>): HTMLElement[] => {
  const roots: HTMLElement[] = [];
  walkLeaf(layer, leaf => {
    const shadowEl = layerShadow(leaf);
    if (!shadowEl) return;
    if (!isAdmittedRoot(shadowEl)) return;
    roots.push(shadowEl);
    const paneName = paneNameOf(shadowEl);
    if (paneName) paneNames.add(paneName);
  });
  return roots;
};

/** The sprite URL a computed background/mask value carries, or null. */
const spriteUrlOf = (value: string | undefined): string | null => {
  if (!value || value === "none") return null;
  const match = value.match(/url\(["']?([^"')]+)["']?\)/);
  return match ? match[1] : null;
};

/** The custom-chassis paint channel: the sprite is a \`mask-image\` and the flat
 *  \`background-color\` is the paint. A preset chassis keeps the sprite in
 *  \`background-image\` instead, so this is the second sprite channel the marker
 *  DOM can paint a pin body with (a custom hex — see core/leaflet/markerIcon/apply.ts
 *  \`paintMountedChassis\`). The export has to know both, or a custom-colored pin
 *  exports as its glyph only.
 *
 *  The mask URL is the first of the standard and prefixed values that really
 *  carries a \`url(...)\`: a browser that only implements \`-webkit-mask-image\`
 *  still computes the standard property as the truthy string \`none\`, so
 *  \`maskImage || webkitMaskImage\` would stop on the wrong one. */
const maskPaintOf = (
  cs: CSSStyleDeclaration,
): { url: string; color: string } | null => {
  const url =
    spriteUrlOf(cs.maskImage) ??
    spriteUrlOf((cs as { webkitMaskImage?: string }).webkitMaskImage);
  const color = cs.backgroundColor;
  if (!url || isTransparentColor(color)) {
    return null;
  }
  return { url, color };
};

/** A mask longhand a prefixed-only browser may expose only through
 *  \`-webkit-*\`. Keep the standard value unless it is missing or still the
 *  initial default while the prefixed one carries a real value: a browser that
 *  did not implement the standard property leaves it at its initial value, and
 *  the prefixed paint is then the only truth. */
const maskLonghandOf = (
  standard: string | undefined,
  prefixed: string | undefined,
  initial: string,
): string | undefined =>
  !standard || (standard === initial && prefixed && prefixed !== initial)
    ? prefixed
    : standard;

/** The mask size, with a prefixed-only fallback (see `maskLonghandOf`). */
const maskSizeOf = (cs: CSSStyleDeclaration): string | undefined =>
  maskLonghandOf(
    cs.maskSize,
    (cs as { webkitMaskSize?: string }).webkitMaskSize,
    "auto",
  );

/** The mask position, with a prefixed-only fallback (see `maskLonghandOf`). */
const maskPositionOf = (cs: CSSStyleDeclaration): string | undefined =>
  maskLonghandOf(
    cs.maskPosition,
    (cs as { webkitMaskPosition?: string }).webkitMaskPosition,
    "0% 0%",
  );

/** One sprite-painted element: a plain \`background-image\` sprite, or a masked
 *  color fill (the custom chassis) when \`mask\` is set. */
type SpriteTarget = {
  element: HTMLElement;
  url: string;
  mask: { url: string; color: string } | null;
};

/** The element's layout box, in CSS px, that a sprite's CSS geometry resolves
 *  in. `getBoundingClientRect()` is the VISUAL box: an ancestor transform (the
 *  declared icon-size scale wrapper) scales it. `background-size` /
 *  `background-position` and their mask equivalents are resolved against the
 *  element's own untransformed box, so slicing must use this box while the
 *  canvas destination keeps the visual rect. `offsetWidth`/`offsetHeight` are
 *  the layout border box (0 for inline or detached elements, where the visual
 *  size is the only answer left). */
const layoutBoxOf = (
  el: HTMLElement,
  visual: { width: number; height: number },
): { width: number; height: number } => ({
  width: el.offsetWidth || visual.width,
  height: el.offsetHeight || visual.height,
});

/** The slice of the sprite sheet an element paints, from its CSS size/position.
 *  Shared by the background-image channel and the mask channel: the two differ
 *  in which CSS property carries the sprite, not in how the sheet is cropped.
 *  `w`/`h` are the element's LAYOUT box (see `layoutBoxOf`), the space the CSS
 *  geometry is expressed in. Null when the slice would fall outside the sheet
 *  (a stale offset). */
const spriteGeometryOf = (
  sprite: ImageBitmap,
  w: number,
  h: number,
  size: string | undefined,
  position: string | undefined,
): { sx: number; sy: number; sw: number; sh: number } | null => {
  const sizeParts = (size ?? "auto").trim().split(/\s+/);
  let cssW: number;
  let cssH: number;
  if (!size || size === "auto" || size === "auto auto") {
    // A background image's intrinsic size is its bitmap size in CSS px;
    // devicePixelRatio changes how the browser rasterises it, never the
    // geometry the sheet is sliced with (the export canvas scale is
    // CONFIG.scale, independent of dpr).
    cssW = sprite.width;
    cssH = sprite.height;
  } else if (size.includes("%")) {
    cssW = (w * (parseFloat(sizeParts[0]) || 100)) / 100;
    cssH = (h * (parseFloat(sizeParts[1] || sizeParts[0]) || 100)) / 100;
  } else {
    cssW = parseFloat(sizeParts[0]) || sprite.width;
    cssH = parseFloat(sizeParts[1] || sizeParts[0]) || sprite.height;
  }
  const ratioX = sprite.width / cssW;
  const ratioY = sprite.height / cssH;
  const posParts = (position ?? "0 0").trim().split(/\s+/);
  // A percentage offsets the image inside the box: (box - image) * pct / 100.
  // A length is already an offset. Both keep the existing absolute-value rule.
  const offsetOf = (part: string | undefined, box: number, css: number): number => {
    const value = parseFloat(part ?? "") || 0;
    return (part ?? "").trim().endsWith("%") ? ((box - css) * value) / 100 : value;
  };
  const sx = Math.abs(offsetOf(posParts[0], w, cssW)) * ratioX;
  const sy = Math.abs(offsetOf(posParts[1], h, cssH)) * ratioY;
  const sw = w * ratioX;
  const sh = h * ratioY;
  if (sx + sw > sprite.width || sy + sh > sprite.height) return null;
  return { sx, sy, sw, sh };
};

/** Paint a sprite slice in one flat color — the canvas equivalent of the DOM's
 *  \`mask-image\` + \`background-color\` pair. The sprite's alpha is the shape
 *  (\`source-in\` keeps only where it painted), the color is the paint. */
const drawMaskedColor = (
  ctx: CanvasRenderingContext2D,
  sprite: ImageBitmap,
  slice: { sx: number; sy: number; sw: number; sh: number },
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  color: string,
  alpha: number,
): void => {
  const sw = Math.max(1, Math.round(slice.sw));
  const sh = Math.max(1, Math.round(slice.sh));
  const scratch = dom.el("canvas", { width: sw, height: sh }) as HTMLCanvasElement;
  const octx = scratch.getContext("2d");
  if (!octx) {
    // No 2D context (a host without raster support): keep the pin shape even
    // though the tint cannot be composed, rather than dropping the chassis.
    withAlpha(ctx, alpha, () => {
      ctx.drawImage(sprite, slice.sx, slice.sy, slice.sw, slice.sh, dx, dy, dw, dh);
    });
    return;
  }
  octx.drawImage(sprite, slice.sx, slice.sy, slice.sw, slice.sh, 0, 0, sw, sh);
  octx.globalCompositeOperation = "source-in";
  octx.fillStyle = color;
  octx.fillRect(0, 0, sw, sh);
  withAlpha(ctx, alpha, () => {
    ctx.drawImage(scratch, 0, 0, sw, sh, dx, dy, dw, dh);
  });
};

/** Render markers with sprite paints: a plain \`background-image\` sprite (a
 *  preset chassis, an author icon) or a masked color fill (a custom chassis
 *  hex). Both channels are collected here so the pin body is painted whichever
 *  way the DOM carries it. */
const renderMarkers = async (
  container: HTMLElement,
  rc: RenderContext,
  markerRoots: HTMLElement[],
): Promise<HTMLElement[]> => {
  const { context: ctx, rect, scale, contRect, cw, ch } = rc;
  const targets: SpriteTarget[] = [];
  const collect = (el: Element) => {
    if (!(el instanceof HTMLElement)) return;
    const cs = window.getComputedStyle(el);
    const mask = maskPaintOf(cs);
    const url = mask ? mask.url : spriteUrlOf(cs.backgroundImage);
    if (url) targets.push({ element: el, url, mask });
  };
  for (const root of markerRoots) {
    collect(root);
    for (const sub of root.querySelectorAll("*")) collect(sub);
  }

  // Load unique sprites (once per URL) directly into a local map
  const spriteUrls = new Set<string>();
  for (const { url } of targets) {
    if (!url.startsWith("data:")) spriteUrls.add(url);
  }
  const spriteMap = new Map<string, ImageBitmap>();
  await pooledEach<string, ImageBitmap>(
    [...spriteUrls],
    CONST.TILE_CONCURRENCY,
    async url => {
      const bitmap = await loadImageBitmap(url, error =>
        noteAssetFailure(rc, url, error),
      );
      if (bitmap) spriteMap.set(url, bitmap);
      return null;
    },
  );

  // Draw sprites; release their bitmaps even if drawing throws.
  try {
    for (const { element, url, mask } of targets) {
      const r = element.getBoundingClientRect();
      const l = r.left - contRect.left;
      const t = r.top - contRect.top;
      const w = r.width;
      const h = r.height;
      if (w < 1 || h < 1) continue;
      const dx = (l - rect.left) * scale;
      const dy = (t - rect.top) * scale;
      const dw = w * scale;
      const dh = h * scale;
      if (!isVisible(dx, dy, dw, dh, cw, ch)) continue;
      const cs = window.getComputedStyle(element);
      const sprite = spriteMap.get(url);
      if (!sprite) continue;
      const size = mask ? maskSizeOf(cs) : cs.backgroundSize;
      const position = mask ? maskPositionOf(cs) : cs.backgroundPosition;
      // The CSS geometry is resolved in the layout box; the destination stays
      // the visual rect (a transform scales what is drawn, not the slice).
      const layout = layoutBoxOf(element, r);
      const slice = spriteGeometryOf(
        sprite,
        layout.width,
        layout.height,
        size,
        position,
      );
      if (!slice) continue;
      const alpha = effectiveOpacity(container, element);
      if (mask) {
        drawMaskedColor(ctx, sprite, slice, dx, dy, dw, dh, mask.color, alpha);
      } else {
        withAlpha(ctx, alpha, () => {
          try {
            ctx.drawImage(
              sprite,
              slice.sx,
              slice.sy,
              slice.sw,
              slice.sh,
              dx,
              dy,
              dw,
              dh,
            );
          } catch {
            /* skip */
          }
        });
      }
    }
  } finally {
    // All sprites have been drawn (or aborted); release their bitmaps.
    for (const bitmap of spriteMap.values()) {
      try {
        bitmap.close();
      } catch {
        /* already closed */
      }
    }
  }
  return markerRoots;
};

export {
  collectLayerShadows,
  collectPaneRoots,
  maskPaintOf,
  renderMarkers,
  spriteUrlOf,
};
