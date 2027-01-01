// control/ExportControl/renderer/marker — paint the remaining marker icon types and re-export the split passes.
import * as CONST from "../const.js";
import type { RenderContext } from "../type.js";
import { isTransparentColor, isVisible, loadImage } from "../util.js";
import {
  renderFontAwesome,
  renderIconBackgrounds,
  renderTextLabels,
} from "./markerIcon.js";
import {
  collectLayerShadows,
  collectPaneRoots,
  renderMarkers,
} from "./markerSprite.js";
import {
  effectiveOpacity,
  inlineSVGComputedStyles,
  noteAssetFailure,
  withAlpha,
} from "./util.js";

/** Render remaining icon types not handled by other passes:
 *  <img> → fallback sprite → inline SVG → background-color fill.
 *
 *  Geometry is measured immediately before each draw, never once at the top of
 *  the loop.  `render()` runs in the same task that hides the export chrome and
 *  forces a reflow (session.ts), so the browser may still hold a transient box:
 *  the first shadow pass measured a shadow pane at (-128,-72) and painted its
 *  shadow 256x144 canvas px away from the icon, which is exactly the "icon
 *  drawn, shadow missing" export.  Every branch below awaits something (an
 *  image load, an SVG blob load) and that await is when the layout settles —
 *  measuring again there makes the draw use the settled box.  The cheap
 *  pre-cull keeps an off-crop root from paying that load, and `render()` adds a
 *  frame barrier before the first pass so the pre-cull itself reads a settled
 *  box.  (SVG/bg-color roots have no load to hide behind: they measure right
 *  before their own draw.)
 *
 *  `onLoadError` is optional on purpose: an image that cannot be read back is
 *  not fatal (the branches below still try inline SVG / a background fill), but
 *  it must not be silent either.  The marker-shadow channel is where a missing
 *  image is a user-visible defect (a cross-origin shadow without CORS headers),
 *  so that caller passes a reporter and the icon channels do not. */
const renderRemaining = async (
  container: HTMLElement,
  rc: RenderContext,
  markerRoots: HTMLElement[],
  onLoadError?: (src: string, error: unknown) => void,
): Promise<void> => {
  const { context: ctx, rect, scale, contRect, cw, ch } = rc;

  /** The draw-time box of a root, in canvas px. */
  const measure = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return {
      dx: (r.left - contRect.left - rect.left) * scale,
      dy: (r.top - contRect.top - rect.top) * scale,
      dw: r.width * scale,
      dh: r.height * scale,
      w: r.width,
      h: r.height,
    };
  };

  /** A zero-area or off-crop box paints nothing. */
  const drawable = (box: ReturnType<typeof measure>): boolean =>
    box.w >= 1 && box.h >= 1 && isVisible(box.dx, box.dy, box.dw, box.dh, cw, ch);

  for (const root of markerRoots) {
    // Optimisation only: skip the load for a root that cannot draw.  The draw
    // itself re-measures below, so a stale pre-cull here can never decide the
    // painted coordinates.  This first box is also the one the background-fill
    // branch uses — it has no await between here and its fill.
    const initial = measure(root);
    if (!drawable(initial)) continue;

    const rootAlpha = effectiveOpacity(container, root);

    // 1. <img> elements (default Leaflet markers)
    const imgEl =
      root.tagName === "IMG" ? (root as HTMLImageElement) : root.querySelector("img");
    if (imgEl?.src) {
      let img: HTMLImageElement | null = null;
      try {
        img = (await loadImage(imgEl.src, "anonymous")) as HTMLImageElement;
      } catch (error) {
        // The branches below still run. The shadow channel passes its own
        // reporter (its message names the usual CORS cause); every other
        // icon is counted on the render context and reported once by the
        // renderer, so an unreadable icon is never a silent hole.
        if (onLoadError) onLoadError(imgEl.src, error);
        else noteAssetFailure(rc, imgEl.src, error);
      }
      if (img) {
        // The layout settled while the image loaded: this is the box the draw
        // must use, not the one the pre-cull saw.  A box that ended up outside
        // the crop needs no guard — the canvas clips the draw, and that is
        // exactly what the browser does for the same element.
        const box = measure(root);
        withAlpha(ctx, rootAlpha, () => {
          ctx.drawImage(img!, box.dx, box.dy, box.dw, box.dh);
        });
        continue;
      }
    }

    // 2. Elements with inline SVG (divIcon with html: '<svg>...</svg>')
    const svgEl = root.querySelector("svg");
    if (svgEl) {
      try {
        const clone = svgEl.cloneNode(true) as SVGElement;
        clone.removeAttribute("style");
        const sr = svgEl.getBoundingClientRect();
        clone.setAttribute("width", String(sr.width || 24));
        clone.setAttribute("height", String(sr.height || 24));
        const colorParent = svgEl.parentElement;
        const rootColor = colorParent ? window.getComputedStyle(colorParent).color : "";
        if (rootColor && rootColor !== "rgb(0, 0, 0)") {
          clone.setAttribute("color", rootColor);
        }
        // The clone becomes a standalone image with no stylesheet: a paint
        // that comes from a page CSS class must be written inline, or the
        // shape falls back to the default black fill.
        inlineSVGComputedStyles(svgEl, clone);
        let src = new XMLSerializer().serializeToString(clone);
        if (!src.includes(`xmlns="${CONST.SVG_NS}"`)) {
          src = src.replace("<svg", `<svg xmlns="${CONST.SVG_NS}"`);
        }
        const blob = new Blob([src], { type: "image/svg+xml;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        try {
          let img: HTMLImageElement | null = null;
          try {
            img = (await loadImage(url)) as HTMLImageElement;
          } catch (error) {
            // A rasterisation failure is a real omission, not a fallback:
            // count it so it reaches the render stats and the console.
            noteAssetFailure(rc, svgEl.getAttribute("class") ?? "inline-svg", error);
          }
          if (img) {
            // Same draw-time measurement as the <img> branch: the blob load
            // is an await, and the layout may have settled during it.
            const box = measure(root);
            withAlpha(ctx, rootAlpha, () => {
              ctx.drawImage(img!, box.dx, box.dy, box.dw, box.dh);
            });
          }
        } finally {
          URL.revokeObjectURL(url);
        }
        continue;
      } catch {
        /* fall through */
      }
    }

    // 3. Elements with background-color but no background-image url (center dot)
    if (root.matches(CONST.SEL.LABEL)) continue;
    // The icon-background pass paints a root that carries a flat fill before
    // the glyph/text passes, so filling it again here would deepen the paint.
    if (rc.paintedBackgrounds?.has(root)) continue;
    // No await on this branch, so the pre-cull's box is still the current one;
    // reusing it keeps the fill and its border on the same measured geometry.
    const box = initial;
    const rootCs = window.getComputedStyle(root);
    const bgImg = rootCs.backgroundImage;
    const hasSprite = bgImg && bgImg !== "none" && bgImg.includes("url(");
    const bgColor = rootCs.backgroundColor;
    const hasBgColor = !isTransparentColor(bgColor);
    if (hasBgColor && !hasSprite && !root.querySelector(CONST.SEL.LABEL)) {
      withAlpha(ctx, rootAlpha, () => {
        ctx.save();
        ctx.fillStyle = bgColor;
        const br = parseFloat(rootCs.borderRadius) || 0;
        if (br > 0) {
          ctx.beginPath();
          ctx.roundRect(box.dx, box.dy, box.dw, box.dh, br * scale);
          ctx.fill();
        } else ctx.fillRect(box.dx, box.dy, box.dw, box.dh);

        const bw = parseFloat(rootCs.borderWidth) || 0;
        if (bw > 0 && rootCs.borderStyle !== "none" && rootCs.borderColor) {
          ctx.strokeStyle = rootCs.borderColor;
          ctx.lineWidth = bw * scale;
          if (br > 0) {
            ctx.beginPath();
            ctx.roundRect(box.dx, box.dy, box.dw, box.dh, br * scale);
            ctx.stroke();
          } else ctx.strokeRect(box.dx, box.dy, box.dw, box.dh);
        }
        ctx.restore();
      });
    }
  }
};

export {
  collectLayerShadows,
  collectPaneRoots,
  renderFontAwesome,
  renderIconBackgrounds,
  renderMarkers,
  renderRemaining,
  renderTextLabels,
};
