// control/ExportControl/renderer/svg — SVG pane rendering: serialise, inline computed props, load as an image
// SVG pane rendering: serialise, inline computed props, load as an image,
// and draw under the pane's effective opacity.
// Moved from renderer.ts — renderPaneSvg.
import * as CONST from "../const.js";
import type { RenderContext } from "../type.js";
import { isExportExcluded, loadImage } from "../util.js";
import { effectiveOpacity, inlineSvgComputedStyles, withAlpha } from "./util.js";

/** Render SVG content from a single pane. */
const renderPaneSvg = async (
  container: HTMLElement,
  rc: RenderContext,
  pane: HTMLElement,
): Promise<void> => {
  const { context: ctx, rect, contRect, sw, sh } = rc;
  for (const svgEl of pane.querySelectorAll("svg")) {
    // Self-or-ancestor exclusion, shared with the canvas/marker passes: a
    // marked root (or a marked wrapper/pane above it) drops the whole svg.
    // The clone prune below only ever sees descendants, so without this the
    // root itself sailed through — `closest` walks past the pane too.
    if (isExportExcluded(svgEl)) continue;
    const svgG = svgEl.querySelector("g");
    const hasContent =
      (svgG && svgG.children.length > 0) || // eslint-disable-line @typescript-eslint/prefer-nullish-coalescing -- left side can be false
      svgEl.querySelector("path, polygon, polyline, circle, rect, ellipse, line, text");
    if (!hasContent) continue;

    const svgRect = svgEl.getBoundingClientRect();
    const svgL = svgRect.left - contRect.left;
    const svgT = svgRect.top - contRect.top;
    if (svgRect.width < 1 || svgRect.height < 1) continue;

    // A pane's own `visibility` is a transient view state — focus hides every
    // non-focused pane with one CSS rule — and the export has to ignore it, or
    // a focused export silently drops every vector.  A child's own
    // `visibility` is content and must be honored.  The trouble is that
    // `visibility` inherits, so a computed read returns the ancestor
    // contribution dressed up as the child's own.  Flipping the pane's inline
    // value neutralises just that: inline style beats focus.css's author
    // rule, while a child's own value lives on the child and survives.
    // `visibility` does not affect layout, so this is no reflow.
    //
    // The flip has to close before the first `await`.  Everything above is
    // synchronous — getComputedStyle, cloneNode, the prop write, XMLSerializer
    // — and the loads below are network-bound, so restoring here gives the
    // browser no paint opportunity in between.  Saving the flip for the end
    // of render() would leave every layer un-hidden for the whole tile
    // download.
    const savedVisibility = pane.style.visibility;
    pane.style.visibility = "visible";
    let src = "";
    try {
      const clone = svgEl.cloneNode(true) as SVGElement;
      clone.removeAttribute("style");
      clone.setAttribute("width", String(svgRect.width));
      clone.setAttribute("height", String(svgRect.height));

      // Two exclusion mechanisms operate at different stages:
      // 1. data-foliplus-export="exclude" / .foliplus-skip-export — declarative,
      //    checked below via SKIP_EXPORT after all props are set (clone prune).
      // 2. computed display:"none" — derived from the live DOM's computed
      //    style and removed inside the shared inliner. Kept separate from
      //    SKIP_EXPORT: different data source (getComputedStyle vs
      //    querySelectorAll) and different semantics (layout-driven hiding vs
      //    explicit opt-out).
      inlineSvgComputedStyles(svgEl, clone);

      // Content a component opted out of — prune the clone, never the live
      // DOM, since the map still needs the preview while drawing continues.
      clone.querySelectorAll(CONST.SEL.SKIP_EXPORT).forEach(n => n.remove());

      src = new XMLSerializer().serializeToString(clone);
    } finally {
      pane.style.visibility = savedVisibility;
    }

    if (!src.includes(`xmlns="${CONST.SVG_NS}"`)) {
      src = src.replace("<svg", `<svg xmlns="${CONST.SVG_NS}"`);
    }
    if (src.length < 100) continue;

    const blob = new Blob([src], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    try {
      const svgImg = await loadImage(url);
      withAlpha(ctx, effectiveOpacity(container, pane), () => {
        ctx.drawImage(
          svgImg as HTMLImageElement,
          rect.left - svgL,
          rect.top - svgT,
          rect.width,
          rect.height,
          0,
          0,
          sw,
          sh,
        );
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  }
};

export { renderPaneSvg };
