// ui/rowPanel — row-anchored panel card: creation, fitting and pinned
// placement.
//
// The card is mounted inside its layer row. A caller that needs it to escape a
// scrolling list opts into pinning; placement reads the anchor row's client
// rect and the map/viewport bounds. No Leaflet global, no core-tier import.
import { PANEL_CLASS } from "./panelClassName.js";
import { createPanelHeader } from "./panelFold.js";
import { computePlacement } from "./placement/placement.js";
import { applyPlacement, viewportBounds } from "./placement/placementAdapter.js";
import type { Placement } from "./type.js";
import { dom } from "#platform/dom.js";
import { bindFloatingGestures } from "#platform/floating.js";
import { throttleRaf } from "#platform/throttle.js";

/** Preferred smallest height the row panel compresses to when the anchor has
 *  too little room on either side — below this the panel would hide more
 *  content than it shows, so the fallback is "fit the visible strip" with an
 *  internal scroll on the content. A map shorter than the floor shrinks it
 *  further; see `fitRowPanel`. */
const ROW_PANEL_MIN_HEIGHT = 120;
/** Gap between the anchor row and a pinned card. */
const ROW_PANEL_GAP = 2;
/** Minimum distance between a pinned card and the map's horizontal edges. */
const ROW_PANEL_EDGE = 8;
/** Top inset the vertical clamp keeps from the map's top edge. */
const ROW_PANEL_TOP_INSET = 8;
/** Inset the comfort floor reserves from the map's top and bottom edges. */
const ROW_PANEL_FLOOR_INSET = 8;
/** Each card's natural width, remembered on its first placement: a card a
 *  narrow map already narrowed reports its cap as the measured width, so
 *  re-reading it would clear its own max-width on the next pass. */
const naturalWidths = new WeakMap<HTMLElement, number>();

/** The box a row panel has to fit into: the map's visible box clipped to the
 *  viewport when the card lives inside one, otherwise the viewport itself. */
interface RowPanelBounds {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** Measure the pinned card and resolve its box from the shared kernel.
 *
 * The kernel decides the side (above vs below), the horizontal box and the
 * floored height cap; the card's comfort floor goes in as `capFloor`, a cap
 * floor that deliberately does not move the flip threshold. A zero-height row
 * (a collapsed group) has no strip to fit, so the caller still receives the
 * horizontal box and skips the vertical writes itself.
 */
const fitRowPanel = (
  panel: HTMLElement,
  anchorRect: DOMRect,
  bounds: RowPanelBounds,
  gap: number,
): {
  /** The kernel's verdict: side, box-left, width cap and floored height cap. */
  placement: Placement;
  /** The card's natural (pre-clamp) width, for the max-width bookkeeping. */
  naturalWidth: number;
} => {
  // The card itself is the flex column; its content box is the scroll
  // container. Read the content's natural height and add back the non-content
  // chrome (header, padding, border) so a long panel reports the height it
  // would want, not the cap it currently has. Fall back to the measured card
  // height for a jsdom/unrendered panel whose scrollHeight is zero.
  const cardRect = panel.getBoundingClientRect();
  const cardHeight = cardRect.height;
  const content = panel.querySelector(
    `:scope > .${PANEL_CLASS.CONTENT}`,
  ) as HTMLElement | null;
  const natural = content
    ? Math.max(cardHeight, cardHeight - content.clientHeight + content.scrollHeight)
    : panel.scrollHeight || cardHeight;

  // The card's natural width, remembered so a later pass does not mistake the
  // narrowed box for the natural one.
  const naturalWidth = naturalWidths.get(panel) ?? cardRect.width;
  naturalWidths.set(panel, naturalWidth);

  // The shared placement kernel decides the side (above vs below), the floored
  // height cap and the horizontal box from the anchor, the natural card size
  // and the bounds.
  //
  // Horizontal: ROW_PANEL_EDGE is the card's own inset, so the kernel gets it
  // as an x-only `edgeGap`. Insetting y would shave the strip its cap is
  // measured against and change the flip/cap result; the vertical box stays
  // the bounds themselves.
  //
  // The comfort floor is a pixel value, not a row count, so it goes in as
  // `capFloor`: a floor that does not move the flip threshold. It is
  // capped to the card's own usable height first (the map's two edge insets),
  // so a short map shrinks the floor instead of overflowing it.
  const usable = Math.max(0, bounds.bottom - bounds.top - ROW_PANEL_FLOOR_INSET * 2);
  const floor = Math.min(ROW_PANEL_MIN_HEIGHT, usable);
  const placement = computePlacement(
    anchorRect,
    { width: naturalWidth, height: natural },
    bounds,
    { gap, edgeGap: { x: ROW_PANEL_EDGE }, capFloor: floor },
  );

  return { placement, naturalWidth };
};

/**
 * Create the floating surface a layer row opens from its ⋮ menu: the
 * attributes panel and the per-layer style panel.
 *
 * It is a `foliplus-panel` with the fold panels' header/content vocabulary, but
 * anchored under its own row instead of folded into the control — so the
 * caller mounts the returned `panel` on the row. That plain card is
 * `position: absolute`; a caller whose rows live in a scroll box that would
 * clip it opts into {@link pinRowPanel} for the fixed-position variant. Width,
 * height cap, card chrome and the `stretch` axis all come from the shared
 * `.foliplus-row-panel` recipe, and the header from {@link createPanelHeader},
 * so a new row panel cannot drift into a lookalike of the ones already here.
 *
 * A pinned card measures the space above and below its anchor row, writes the
 * visible cap to a per-panel CSS variable, and flips upward when the space below
 * is the tight side — see {@link placeRowPanel}. An unpinned card keeps the
 * plain CSS behavior; it is the caller's choice to opt into placement.
 *
 * `iconClass` stays a parameter because each component's SVGs are viewBox-only
 * and need their own sizing hook inside the shared icon box.
 */
const createRowPanel = (opts: {
  cssClass: string;
  title: string;
  iconSvg: string;
  closeTitle: string;
  iconClass: string;
  /** Accessible name of the dialog. Defaults to `title`; the attributes panel
   *  names the *surface* (Layer attributes) while its header shows the layer's
   *  own display name, so the two are separate knobs. */
  ariaLabel?: string;
}): {
  panel: HTMLElement;
  header: HTMLElement;
  content: HTMLElement;
} => {
  const panel = dom.el("div", {
    class: `${opts.cssClass} ${PANEL_CLASS.PANEL} ${PANEL_CLASS.ROW_PANEL}`,
    role: "dialog",
    "aria-label": opts.ariaLabel ?? opts.title,
    // The panel is anchored inside the layer row, which carries a hover
    // tooltip ("6 point layer"). An empty title suppresses that inherited
    // tooltip so hovering the panel body does not echo the row's text; the
    // header's own visible title and the close button's title still apply.
    title: "",
  });
  const header = createPanelHeader({
    title: opts.title,
    iconSvg: opts.iconSvg,
    closeTitle: opts.closeTitle,
    iconClass: opts.iconClass,
  });
  const content = dom.el("div", { class: PANEL_CLASS.CONTENT });
  // Touch over the scrollable panel body must not reach the map container
  // (Leaflet touch handlers would pan the map).
  bindFloatingGestures(content);
  panel.appendChild(header);
  panel.appendChild(content);
  return { panel, header, content };
};

// ── Row panel anchoring ─────────────────────────────────────────
//
// A row panel is mounted INSIDE its layer row. The plain `.foliplus-row-panel`
// card is `position: absolute` under that row, which is right for a caller that
// simply mounts the card in a list — it needs no placement code.
//
// Rows in the fold panel live in a scrolling content box, and an absolutely
// positioned card there is clipped by it: the lower half of the style panel
// (the scheme row and the reset footer) sat outside the visible list and could
// not be pressed. A caller in that situation opts in with `pinRowPanel`: the
// card gets `foliplus-is-pinned` (`position: fixed`, see common/panel.css) and
// is placed from the anchor row's client rect. Fixed positioning works because
// no ancestor of the rows carries a transform/filter/contain (which would turn
// one into the containing block), so viewport coordinates stay viewport
// coordinates while the card follows the row as the list scrolls.
//
// Opt-in, not default: a row panel must never depend on being pinned to look
// right, because a caller that does not know about the helper (or a branch that
// adds a new one) would otherwise render fixed at the viewport corner.
//
// The pinned card is fixed, so it is no longer clipped by the list's scroll box;
// it still has to fit the map/viewport it floats over. Placement therefore runs
// the same fit as the absolute card: cap to the strip below/above the anchor and
// flip upward when the strip below is the tight side. A card taller than the
// chosen strip scrolls inside its own content box.

/** Open row panels, keyed by their anchor row: a row opens one card at a time. */
const rowPanels = new Map<HTMLElement, HTMLElement>();
let rowPanelEventsBound = false;

/** The visible box a pinned card may use. A fixed card floats over the map, so
 *  clip the map's client rect to the viewport: an embedded map can be smaller
 *  than the page, and a page can scroll part of the map off screen. Without a
 *  map (a row panel outside Leaflet) the viewport is the whole box. */
const visibleRowPanelBounds = (panel: HTMLElement): RowPanelBounds => {
  const viewport: RowPanelBounds = viewportBounds();
  const mapEl = panel.closest(".leaflet-container") as HTMLElement | null;
  const mapRect = mapEl?.getBoundingClientRect();
  if (!mapRect || mapRect.width === 0 || mapRect.height === 0) return viewport;

  const clipped: RowPanelBounds = {
    top: Math.max(mapRect.top, viewport.top),
    left: Math.max(mapRect.left, viewport.left),
    right: Math.min(mapRect.right, viewport.right),
    bottom: Math.min(mapRect.bottom, viewport.bottom),
  };
  // Keep the map coordinates when it is fully off screen; the row check in
  // placeRowPanel then leaves the card where it was instead of snapping it to
  // the page corner.
  return clipped.right > clipped.left && clipped.bottom > clipped.top
    ? clipped
    : {
        top: mapRect.top,
        left: mapRect.left,
        right: mapRect.right,
        bottom: mapRect.bottom,
      };
};

/** Place one pinned card against its row: fixed, right-aligned with the row,
 *  opening downward unless the strip below is tighter than the strip above.
 *  The panel must already be in the DOM: its measured width is one horizontal
 *  input and its natural height drives the cap/flip decision. */
const placeRowPanel = (panel: HTMLElement, anchor: HTMLElement): void => {
  const row = anchor.getBoundingClientRect();
  // A row inside a folded group is `display: none` and measures zero; keep the
  // last placement rather than pinning the card to the viewport corner.
  if (row.width === 0 && row.height === 0) return;
  const bounds = visibleRowPanelBounds(panel);

  const fit = fitRowPanel(panel, row, bounds, ROW_PANEL_GAP);

  // Horizontal box from the kernel: right-aligned with the row and capped to
  // the map's edge-inset frame. Only a cap narrower than the card is written
  // (and a degenerate frame, where the map is narrower than both insets, keeps
  // the card's own width); an inline max-width is cleared when the map grows
  // back.
  if (fit.placement.maxWidth > 0 && fit.placement.maxWidth < fit.naturalWidth) {
    panel.style.maxWidth = `${fit.placement.maxWidth}px`;
  } else {
    panel.style.removeProperty("max-width");
  }
  // A row inside a collapsed group has a width but no height: there is no strip
  // to fit, so the card keeps the horizontal placement and writes no top/cap.
  if (row.height === 0) {
    applyPlacement(panel, fit.placement, { writeTop: false });
    return;
  }

  // The adapter writes the kernel's left/top. The one surface-policy option is
  // the 8px top inset: a floor-height card over an embedded map must not park
  // on the map's very top edge.
  applyPlacement(panel, fit.placement, { minTop: bounds.top + ROW_PANEL_TOP_INSET });

  const flipUp = fit.placement.side === "above";
  panel.style.setProperty(
    "--foliplus-row-panel-max-height",
    `${fit.placement.maxHeight}px`,
  );
  panel.classList.toggle(PANEL_CLASS.ROW_PANEL_UP, flipUp);
};

const resetPinnedPanel = (panel: HTMLElement): void => {
  naturalWidths.delete(panel);
  panel.classList.remove(PANEL_CLASS.PINNED, PANEL_CLASS.ROW_PANEL_UP);
  panel.style.removeProperty("--foliplus-row-panel-max-height");
  // The pinned box wrote viewport coordinates; clear them so an unpinned card
  // returns to the row-anchored absolute box instead of staying at the old
  // fixed position.
  panel.style.removeProperty("top");
  panel.style.removeProperty("left");
  panel.style.removeProperty("max-width");
};

/** Re-place every open card. Document-level capture, so a scroll inside the
 *  layer list (which does not bubble) still reports. A card whose row was
 *  rebuilt away is dropped here as well, which keeps the map from holding a
 *  detached row forever if a close path forgot to unpin. */
const placeOpenRowPanels = (): void => {
  for (const [anchor, panel] of rowPanels) {
    if (!panel.isConnected || !anchor.isConnected) {
      rowPanels.delete(anchor);
      continue;
    }
    placeRowPanel(panel, anchor);
  }
  if (rowPanels.size === 0) unbindRowPanelEvents();
};

/** Scroll and resize can fire faster than a frame; coalesce the whole pass so
 *  the panel does not force a layout read on every event. */
const scheduleRowPanels = throttleRaf(placeOpenRowPanels);

const unbindRowPanelEvents = (): void => {
  if (!rowPanelEventsBound) return;
  rowPanelEventsBound = false;
  scheduleRowPanels.cancel();
  // listener-exempt: the page-level placement listeners are owned by this
  // shell; unbindRowPanelEvents releases them when the last card is unpinned.
  window.removeEventListener("scroll", scheduleRowPanels, true);
  // listener-exempt: same release pair, resize half.
  window.removeEventListener("resize", scheduleRowPanels);
};

/** Pin a mounted row panel to the viewport, anchored under `anchor`.
 *  Call right after the card is appended to the row. Adds the opt-in
 *  `foliplus-is-pinned` class (the fixed box) before the first placement, so a
 *  panel that was never pinned keeps its plain row-anchored absolute box.
 *  Re-pinning the same anchor releases the card that occupied it first. */
const pinRowPanel = (panel: HTMLElement, anchor: HTMLElement): void => {
  const previous = rowPanels.get(anchor);
  if (previous && previous !== panel) resetPinnedPanel(previous);
  panel.classList.add(PANEL_CLASS.PINNED);
  rowPanels.set(anchor, panel);
  if (!rowPanelEventsBound) {
    rowPanelEventsBound = true;
    // listener-exempt: page-level placement listeners owned by this shell and
    // released by unbindRowPanelEvents (see pinRowPanel/unpinRowPanel).
    window.addEventListener("scroll", scheduleRowPanels, true);
    // listener-exempt: same binding pair, resize half.
    window.addEventListener("resize", scheduleRowPanels);
  }
  placeRowPanel(panel, anchor);
};

/** Drop a row panel's placement bookkeeping and its pinned marker. Call when
 *  the card closes or its row is rebuilt; a miss only leaves one stale map
 *  entry until the next scroll/resize pass prunes it. The page-level listener
 *  pair is released when the last card goes away. */
const unpinRowPanel = (anchor: HTMLElement | null): void => {
  if (!anchor) return;
  const panel = rowPanels.get(anchor);
  if (panel) resetPinnedPanel(panel);
  rowPanels.delete(anchor);
  if (rowPanels.size === 0) unbindRowPanelEvents();
};

export {
  ROW_PANEL_EDGE,
  ROW_PANEL_MIN_HEIGHT,
  ROW_PANEL_TOP_INSET,
  createRowPanel,
  pinRowPanel,
  unpinRowPanel,
};
