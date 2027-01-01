// control/ExportControl/renderer/markerIcon — paint marker icon backgrounds, FontAwesome glyphs and text labels.
import * as CONST from "../const.js";
import type { RenderContext } from "../type.js";
import {
  ensureFont,
  isExportExcluded,
  isTransparentColor,
  isVisible,
} from "../util.js";
import { maskPaintOf, spriteUrlOf } from "./markerSprite.js";
import { effectiveOpacity, withAlpha } from "./util.js";

/** Resolve a computed `border-radius` to device pixels for a draw box.
 *  Percentages resolve against the box (50% of a square is its circle);
 *  a computed shorthand ("8px 4px") uses its first component, which is the
 *  corner radius the marker pucks actually use. */
const radiusOf = (radius: string, dw: number, dh: number): number => {
  if (!radius) return 0;
  // parseFloat reads the leading length and ignores a shorthand's other
  // corners ("8px 4px" → 8), which is the radius the marker pucks use.
  const first = parseFloat(radius);
  // A non-length keyword ("auto") has no pixel radius: square corners.
  if (!Number.isFinite(first)) return 0;
  return radius.includes("%") ? (Math.min(dw, dh) * first) / 100 : first;
};

/** Paint the flat background/border of marker roots AND their descendants.
 *
 *  A DivIcon's visible pin is arbitrary HTML: the root element Leaflet
 *  creates is transparent and the paint lives on a child (a `background`
 *  div, a bordered chip, ...). The remaining pass reads only the ROOT's
 *  background, so those markers exported nothing. This pass walks the whole
 *  icon subtree in document order (parent before child, the DOM's own paint
 *  order) and fills every element that carries a flat paint.
 *
 *  Each channel keeps its own painter: sprite paints (a background-image, or
 *  a mask+color chassis) belong to `renderMarkers`, label chrome to
 *  `renderTextLabels`, images and inline SVG to `renderRemaining`. The
 *  elements painted here are recorded on `rc.paintedBackgrounds` so the
 *  remaining pass does not fill them a second time (a second fill under a
 *  fractional alpha would deepen the paint). */
const renderIconBackgrounds = (
  container: HTMLElement,
  rc: RenderContext,
  markerRoots: HTMLElement[],
): void => {
  const { context: ctx, rect, scale, contRect, cw, ch } = rc;
  const painted = (rc.paintedBackgrounds ??= new WeakSet<HTMLElement>());
  for (const root of markerRoots) {
    if (root.matches(CONST.SEL.LABEL)) continue;
    const elements: HTMLElement[] = [root];
    for (const sub of root.querySelectorAll("*")) {
      // An SVG element is not an HTMLElement, so the instanceof check above
      // already drops it; it has its own painter (renderRemaining/pane SVG).
      if (!(sub instanceof HTMLElement)) continue;
      if (sub.closest(CONST.SEL.LABEL)) continue;
      elements.push(sub);
    }
    for (const el of elements) {
      if (isExportExcluded(el)) continue;
      const tag = el.tagName;
      if (tag === "IMG" || tag === "CANVAS" || tag === "SVG") continue;
      const cs = window.getComputedStyle(el);
      // Sprite paints are renderMarkers' channel — drawing the flat
      // background underneath would show through a transparent sprite.
      if (maskPaintOf(cs) || spriteUrlOf(cs.backgroundImage)) continue;
      const bgColor = cs.backgroundColor;
      if (isTransparentColor(bgColor)) {
        continue;
      }
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const dx = (r.left - contRect.left - rect.left) * scale;
      const dy = (r.top - contRect.top - rect.top) * scale;
      const dw = r.width * scale;
      const dh = r.height * scale;
      if (!isVisible(dx, dy, dw, dh, cw, ch)) continue;
      const alpha = effectiveOpacity(container, el);
      withAlpha(ctx, alpha, () => {
        ctx.save();
        ctx.fillStyle = bgColor;
        const br = radiusOf(cs.borderRadius, dw, dh);
        if (br > 0) {
          ctx.beginPath();
          ctx.roundRect(dx, dy, dw, dh, br);
          ctx.fill();
        } else ctx.fillRect(dx, dy, dw, dh);

        const bw = parseFloat(cs.borderWidth) || 0;
        if (bw > 0 && cs.borderStyle !== "none" && cs.borderColor) {
          ctx.strokeStyle = cs.borderColor;
          ctx.lineWidth = bw * scale;
          if (br > 0) {
            ctx.beginPath();
            ctx.roundRect(dx, dy, dw, dh, br);
            ctx.stroke();
          } else ctx.strokeRect(dx, dy, dw, dh);
        }
        ctx.restore();
      });
      painted.add(el);
    }
  }
};

/** Render FontAwesome icons from ::before pseudo-element content. */
const renderFontAwesome = async (
  container: HTMLElement,
  rc: RenderContext,
  markerRoots: HTMLElement[],
): Promise<void> => {
  const { context: ctx, rect, scale, contRect, cw, ch } = rc;

  for (const root of markerRoots) {
    const r = root.getBoundingClientRect();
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

    const iconEl = root.querySelector("i");
    if (!iconEl) continue;
    const before = window.getComputedStyle(iconEl, "::before");
    const content = before.content;
    let iconText = "";
    if (content && content !== "none") {
      const raw = content.replace(/['"]/g, "");
      if (raw.length === 1) iconText = raw;
      const match = raw.match(/^\\([0-9a-fA-F]+)/);
      if (match) iconText = String.fromCharCode(parseInt(match[1], 16));
      const match2 = raw.match(/^\\\\f([0-9a-fA-F]+)/);
      if (match2) iconText = String.fromCharCode(parseInt(`f${match2[1]}`, 16));
    }

    const iconCS = window.getComputedStyle(iconEl);
    let fontSize = parseFloat(iconCS.fontSize) || 14;
    const fontFamily = iconCS.fontFamily || "FontAwesome";
    const color = iconCS.color || "#fff";
    let fontWeight = before.fontWeight || iconCS.fontWeight || "900";
    if (fontWeight === "normal") fontWeight = "400";
    if (fontWeight === "bold") fontWeight = "700";
    let iconDX = dx;
    let iconDY = dy;
    let iconDW = dw;
    let iconDH = dh;
    const ir = iconEl.getBoundingClientRect();
    const il = ir.left - contRect.left;
    const it = ir.top - contRect.top;
    if (ir.width > 0 && ir.height > 0) {
      iconDX = (il - rect.left) * scale;
      iconDY = (it - rect.top) * scale;
      iconDW = ir.width * scale;
      iconDH = ir.height * scale;
    }
    fontSize *= scale;
    const fontSpec = `${fontWeight} ${fontSize}px ${fontFamily}`;
    await ensureFont(fontSpec);
    withAlpha(ctx, effectiveOpacity(container, root), () => {
      ctx.save();
      ctx.font = fontSpec;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = color;
      ctx.fillText(iconText, iconDX + iconDW / 2, iconDY + iconDH / 2);
      ctx.restore();
    });
  }
};

/** Render plain text labels (e.g. MeasureControl distance labels) with background. */
const renderTextLabels = async (
  container: HTMLElement,
  rc: RenderContext,
  markerRoots: HTMLElement[],
): Promise<void> => {
  const { context: ctx, rect, scale, contRect, cw, ch } = rc;

  for (const root of markerRoots) {
    const textEl = (root.querySelector(CONST.SEL.LABEL) ?? root) as HTMLElement;
    const text = textEl.textContent ?? "";
    if (!text.trim()) continue;
    if (root.querySelector("i")) continue;
    const rootCS = window.getComputedStyle(root);
    if (
      rootCS.backgroundImage &&
      rootCS.backgroundImage !== "none" &&
      rootCS.backgroundImage.includes("url(")
    ) {
      continue;
    }

    const textCS = window.getComputedStyle(textEl);
    const tr = textEl.getBoundingClientRect();
    const w = tr.width;
    const h = tr.height;
    if (w < 1 || h < 1) continue;
    const dx = (tr.left - contRect.left - rect.left) * scale;
    const dy = (tr.top - contRect.top - rect.top) * scale;
    const dw = w * scale;
    const dh = h * scale;
    if (!isVisible(dx, dy, dw, dh, cw, ch)) continue;

    const textAlpha = effectiveOpacity(container, textEl);
    // Draw background from textEl's computed style.
    // backdrop-filter: blur() is a browser-only visual effect that cannot
    // be replicated on canvas.  Use the specified color as-is so the
    // export is deterministic and faithful to the CSS value.
    const bg = textCS.backgroundColor;
    if (bg && !isTransparentColor(bg)) {
      withAlpha(ctx, textAlpha, () => {
        ctx.save();
        ctx.fillStyle = bg;
        const br = parseFloat(textCS.borderRadius) || 0;
        if (br > 0) {
          ctx.beginPath();
          ctx.roundRect(dx, dy, dw, dh, br * scale);
          ctx.fill();
        } else ctx.fillRect(dx, dy, dw, dh);

        const bw = parseFloat(textCS.borderWidth) || 0;
        if (bw > 0 && textCS.borderStyle !== "none") {
          ctx.strokeStyle = textCS.borderColor || bg;
          ctx.lineWidth = bw * scale;
          if (br > 0) {
            ctx.beginPath();
            ctx.roundRect(dx, dy, dw, dh, br * scale);
            ctx.stroke();
          } else ctx.strokeRect(dx, dy, dw, dh);
        }
        ctx.restore();
      });
    }

    let fontSize = parseFloat(textCS.fontSize) || 14;
    const fontFamily = textCS.fontFamily || "sans-serif";
    const color = textCS.color || "#000";
    let fontWeight = textCS.fontWeight || "400";
    if (fontWeight === "normal") fontWeight = "400";
    if (fontWeight === "bold") fontWeight = "700";
    fontSize *= scale;
    const fontSpec = `${fontWeight} ${fontSize}px ${fontFamily}`;
    await ensureFont(fontSpec);
    withAlpha(ctx, textAlpha, () => {
      ctx.save();
      ctx.font = fontSpec;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = color;
      const cx = dx + dw / 2;
      const cy = dy + dh / 2;
      const lines = text.trim().split("\n");
      const lineHeight = fontSize * 1.2;
      const startY = cy - ((lines.length - 1) * lineHeight) / 2;
      for (let i = 0; i < lines.length; i++) {
        ctx.fillText(lines[i].trim(), cx, startY + i * lineHeight);
      }
      ctx.restore();
    });
  }
};

export { renderFontAwesome, renderIconBackgrounds, renderTextLabels };
