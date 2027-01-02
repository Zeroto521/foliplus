// ui/slider/bubble — page-level value bubbles for the slider primitive.
//
// A bubble is keyed by its anchor (the thumb element) rather than by slider, so
// a re-rendered row reuses the node and one drag shows one bubble while a pan
// shows both. The nodes are portaled to the covering surface (the fullscreen
// element, the pseudo-fullscreen container, or <body>), which is the whole
// point: anything inside the panel is clipped by its overflow and painted under
// its header.
import { SLIDER_CLASS } from "../className/slider.js";
import { placeSurface } from "../placement/adapter.js";
import { PLACEMENT_ALIGN, PLACEMENT_ORIGIN, SIDE } from "../type.js";
import { dom } from "#platform/dom.js";
import { fullscreenSurface, onFullscreenSurfaceChange } from "#platform/fullscreen.js";

// ── The value bubble ──────────────────────────────────────────────
// Bubbles are page-level and keyed by anchor (the thumb element): a row that
// owns one changes, the node does not. Keeping them out of every panel's
// overflow and stacking context is what made the readout disappear under the
// header. A single drag shows one bubble; a pan shows both thumbs at once, so
// the pool holds up to two live entries per slider — and an owner switch (a
// second slider takes over) hides the first slider's bubbles outright, so the
// live set never mixes two owners on one surface.
interface BubbleEntry {
  element: HTMLElement;
  owner: HTMLElement;
}
/** Live bubbles: anchor -> entry. Every entry is on screen (is-on). */
const bubbles = new Map<HTMLElement, BubbleEntry>();
/** Anchors hidden within the 150ms fade window, parked for reuse: a re-show
 *  cancels the timer and reuses the node instead of allocating a fresh one. */
const pendingHide = new Map<
  HTMLElement,
  { element: HTMLElement; owner: HTMLElement; timer: number }
>();
// One scroll listener for the whole page: bubbles are page-level, so a
// per-instance listener would leak one handler per slider the panels ever
// built. Registered when the first bubble is created.
let isScrollBound = false;
let isFullscreenBound = false;

/** The map container that owns *owner*. Scopes surface resolution to that map,
 *  so a bubble cannot land in a sibling map's pseudo container. */
const bubbleScope = (owner: Element | null): Element | null =>
  owner?.closest(".leaflet-container") ?? null;

/** Where a bubble lives: the covering surface of the owning map (native
 *  fullscreen element or pseudo-fullscreen container — only that subtree
 *  paints), otherwise <body>. */
const bubbleHost = (owner: HTMLElement): HTMLElement =>
  fullscreenSurface(bubbleScope(owner));

const bindFullscreen = (): void => {
  if (isFullscreenBound) return;
  isFullscreenBound = true;
  // Native fullscreen and pseudo enter/exit both announce through
  // platform/fullscreen. Pseudo mode only toggles a class and fires no DOM event,
  // so a `fullscreenchange` listener alone would leave the bubbles on <body>
  // under the opaque map.
  onFullscreenSurfaceChange(() => {
    // A bubble does not survive the transition: drop the live class now (the
    // fade plays) and re-seat every node — live or parked — onto its owner's
    // surface, so a node that was parked on the old surface follows it back.
    const live = [...bubbles.entries()];
    for (const [anchor, entry] of live) {
      const scope = bubbleScope(entry.owner);
      hideAnchor(anchor);
      const host = fullscreenSurface(scope);
      if (entry.element.parentElement !== host) host.appendChild(entry.element);
    }
    // Parked nodes (hidden within the fade window) also follow the surface:
    // they are invisible either way, but a re-show must not re-seat them onto
    // a stale host.
    for (const [, pending] of pendingHide) {
      const host = fullscreenSurface(bubbleScope(pending.owner));
      if (pending.element.parentElement !== host) host.appendChild(pending.element);
    }
  });
};

const createBubbleEl = (): HTMLElement => {
  const el = dom.el("div", {
    class: SLIDER_CLASS.BUBBLE,
    "aria-hidden": "true",
  });
  el.hidden = true;
  return el;
};

/** Show (or refresh) the bubble anchored at *anchor*, owned by *owner*. The
 *  caller sets the text and class after; this only guarantees the node exists
 *  on the right surface, cancels any pending hide, and clears any other
 *  owner's live bubbles (one slider shows bubbles at a time). */
const showAnchor = (anchor: HTMLElement, owner: HTMLElement): BubbleEntry => {
  bindFullscreen();
  if (!isScrollBound) {
    isScrollBound = true;
    // Any scroll moves the anchored value away from the pointer; every live
    // bubble is dismissed (each is viewport-fixed to its anchor).
    window.addEventListener(
      "scroll",
      () => {
        for (const [a] of bubbles) hideAnchor(a);
      },
      true,
    );
  }
  // Owner switch: another slider wants the surface, so this slider's live
  // bubbles go away immediately (their anchors no longer belong to it).
  for (const [otherAnchor, other] of bubbles) {
    if (other.owner !== owner) hideAnchor(otherAnchor, true);
  }
  const live = bubbles.get(anchor);
  if (live) {
    live.owner = owner;
    return live;
  }
  const pending = pendingHide.get(anchor);
  let el: HTMLElement;
  if (pending) {
    clearTimeout(pending.timer);
    pendingHide.delete(anchor);
    el = pending.element;
  } else {
    el = createBubbleEl();
  }
  el.hidden = false;
  const host = bubbleHost(owner);
  if (el.parentElement !== host) host.appendChild(el);
  const entry: BubbleEntry = { element: el, owner };
  bubbles.set(anchor, entry);
  return entry;
};

/** Hide the bubble at *anchor*. The live class drops immediately so the CSS
 *  fade plays (the node stays in the DOM, hidden still false); after 150ms
 *  the node is hidden and detached. With *immediate* the node is detached now
 *  (owner switch, fullscreen, destroy — no fade needed). Either way a re-show
 *  inside the fade window cancels the timer and reuses the node. */
const hideAnchor = (anchor: HTMLElement, isImmediate = false): void => {
  const entry = bubbles.get(anchor);
  if (!entry) return;
  bubbles.delete(anchor);
  entry.element.classList.remove(SLIDER_CLASS.ON);
  let timer = 0;
  const detach = (): void => {
    entry.element.hidden = true;
    entry.element.remove();
    const pending = pendingHide.get(anchor);
    if (pending?.timer === timer) pendingHide.delete(anchor);
  };
  if (isImmediate) {
    detach();
    return;
  }
  timer = window.setTimeout(detach, 150);
  pendingHide.set(anchor, {
    element: entry.element,
    owner: entry.owner,
    timer,
  });
};

/** Keep the bubble inside the viewport and pointing at *anchor*: above it
 *  when there is room, below otherwise, shifted horizontally so an edge thumb
 *  does not push it off-screen. The flip verdict, the 8px edge inset, the
 *  vertical clamp and the center conversion come from the shared placement
 *  adapter; this surface only keeps the arrow variable in sync. */
const placeBubble = (anchor: DOMRect, bubble: HTMLElement): void => {
  // Same distance Web Awesome uses between the control and its tooltip: the
  // arrow (4px of it) spans part of the gap, leaving the tip just clear of
  // the thumb instead of touching it.
  const BUBBLE_GAP = 8;
  const size = bubble.getBoundingClientRect();
  const center = anchor.left + anchor.width / 2;
  // Above-first (the bubble's rule), centered on its thumb, and never capped
  // below one full readout: a cramped viewport may push the box, but it must
  // not squash the number.
  const placement = placeSurface(bubble, {
    anchor,
    size,
    gap: BUBBLE_GAP,
    edgeGap: BUBBLE_GAP,
    align: PLACEMENT_ALIGN.CENTER,
    prefer: SIDE.ABOVE,
    // A cap floor, not a row count: the readout may be pushed by the viewport
    // edge but must never be height-capped below one full bubble.
    capFloor: size.height,
    // The transform centers the box, so the inline `left` is its center.
    origin: PLACEMENT_ORIGIN.CENTER,
    sideAttribute: "side",
  });
  bubble.style.transform = "translate(-50%, 0)";
  // The arrow follows the thumb, not the bubble's center: at the rail's ends
  // the clamped bubble would otherwise point at nothing.
  const left = placement.left + placement.maxWidth / 2;
  bubble.style.setProperty("--foliplus-bubble-arrow", `${center - left}px`);
};

/**
 * The live (on-screen) bubble for *anchor*, if any. The caller owns the text and
 * class; this only answers whether a node is currently seated.
 */
const liveBubble = (anchor: HTMLElement): { element: HTMLElement } | undefined =>
  bubbles.get(anchor);

/** Is *anchor*'s bubble parked in the fade window (hidden, node kept for reuse)? */
const isParkedBubble = (anchor: HTMLElement): boolean => pendingHide.has(anchor);

/** Drop a parked node now: cancel its fade timer and detach it (destroy path). */
const destroyParkedBubble = (anchor: HTMLElement): void => {
  const pending = pendingHide.get(anchor);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingHide.delete(anchor);
  pending.element.remove();
};

export {
  destroyParkedBubble,
  hideAnchor,
  isParkedBubble,
  liveBubble,
  placeBubble,
  showAnchor,
};
