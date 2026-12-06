// ui/panelHost — DOM-only panel shell shared by multiple controls.
//
// Provides fold/expand controls and panel/popup row surfaces. It owns no
// Leaflet global and no core-tier import: overlay registration and Leaflet element
// isolation arrive as ports from the core/leaflet adapters. Statically imported
// by components; uses dom (dom.js) and cssVar (cssvar.js) directly instead of
// reading them from the runtime global.
import { closeButton } from "./panelChrome.js";
import { PANEL_CLASS } from "./panelClassName.js";
import { computePlacement } from "./placement.js";
import { applyPlacement, viewportBounds } from "./placementAdapter.js";
import type { Placement } from "./type.js";
import { cssVar } from "#platform/cssvar.js";
import { dom } from "#platform/dom.js";
import { bindFloatingGestures } from "#platform/floating.js";
import { ICON_CLOSE } from "#platform/icon.js";
import { isPortalOf } from "#platform/portalRoot.js";
import { throttleRaf } from "#platform/throttle.js";

/** Structural shape of an overlay entry; the core adapter accepts it without
 *  this module importing the overlay registry (ui may not import the core tier). */
interface PanelOverlayEntry {
  id: string;
  exclusiveGroup?: string;
  isOpen(): boolean;
  close(opts: { restoreFocus: boolean }): boolean | void;
  panels(): Element[];
  dismissOn: "mousedown" | "click" | false;
  /** Fallback for ids outside the central rank table. */
  pressPriority?: number;
}

interface PanelOverlayPort {
  register(entry: PanelOverlayEntry): () => void;
  open(entry: PanelOverlayEntry): void;
}

/** Leaflet's gesture isolation, supplied by the caller so this tier stays
 *  free of the L global. */
type IsolateElement = (element: HTMLElement) => void;

// ── Panel CSS classes ───────────────────────────────────────────
// Every foliplus panel class comes from the ui single source PANEL_CLASS.
// This module only keeps Leaflet's own host classes, which ui does not own.
const LEAFLET_BAR = "leaflet-bar leaflet-control";

/**
 * Adjust the z-index of a panel to ensure proper stacking order.
 * When expanded, sets a high z-index; when collapsed, resets to auto.
 */
const adjustPanelZIndex = (opts: {
  container: HTMLElement;
  expanded: boolean;
}): void => {
  const bar = opts.container.closest(".leaflet-bar") as HTMLElement | null;
  const corner = opts.container.closest(
    ".leaflet-top, .leaflet-bottom",
  ) as HTMLElement | null;
  if (!opts.expanded) {
    if (bar) bar.style.zIndex = "";
    if (corner) corner.style.zIndex = "";
    return;
  }
  // Read --foliplus-z-index-floating from :root (defined in CSS), then offset bar and corner.
  // Fallback matches the token default (9990) so a page that omits shared
  // token.css still stacks the expanded panel in the control band.
  const base = parseInt(
    cssVar(document.documentElement, "--foliplus-z-index-floating", "9990"),
    10,
  );
  if (bar) bar.style.zIndex = String(base + 1);
  if (corner) corner.style.zIndex = String(base + 9);
};

/**
 * Expansion hooks of the panels this host built, keyed by their container.
 *
 * The callbacks are registered here rather than invoked by the toggle handlers
 * because `setPanelExpanded` is the single writer of the state: the toggle, the
 * header, the outside-press collapse, the overlay registry close and the
 * restored initial state all pass through it. Firing the notification from the
 * toggle handlers only would leave every non-toggle close path (outside press,
 * overlay close) without a callback — a persistence caller would then keep the
 * stale "open" intent and resurrect the panel on the next mount.
 */
const panelHooks = new WeakMap<
  HTMLElement,
  { onExpand?: () => void; onCollapse?: () => void }
>();

/**
 * Apply the expanded/collapsed presentation to a panel container.
 *
 * The single writer of the fold-panel state classes, the paired z-index
 * adjustment and the expansion notification: the toggle, the header, the
 * outside-press collapse, the overlay registry close and the restored initial
 * state in `createPanelControl` all go through it, so a new open/close path
 * cannot leave the class, the z-index or the stored open intent disagreeing.
 *
 * `notify` is false for a restore: applying a stored intent on mount is not a
 * new intent, so a persistence caller must not re-write it (and a real user
 * flip is the only write trigger).
 */
const setPanelExpanded = (
  container: HTMLElement,
  expanded: boolean,
  notify = true,
): void => {
  const wasExpanded = container.classList.contains(PANEL_CLASS.EXPANDED);
  container.classList.toggle(PANEL_CLASS.COLLAPSED, !expanded);
  container.classList.toggle(PANEL_CLASS.EXPANDED, expanded);
  adjustPanelZIndex({ container, expanded });
  if (!notify || wasExpanded === expanded) return;
  const hooks = panelHooks.get(container);
  if (expanded) hooks?.onExpand?.();
  else hooks?.onCollapse?.();
};

/**
 * Bind click events to toggle a panel (expand / collapse).
 *
 * The callbacks fire only on an actual state change. They are the persistence
 * seam for callers that store the panel's open intent, so re-firing the expand
 * callback on an already-expanded panel would schedule a write the user never
 * asked for. Registration lives on the container (`panelHooks`) so the
 * outside-press and overlay close paths notify too — they only drive
 * `setPanelExpanded`.
 */
const bindPanelToggle = (opts: {
  container: HTMLElement;
  toggleBtn: string;
  header: string;
  onExpand?: () => void;
  onCollapse?: () => void;
}): void => {
  panelHooks.set(opts.container, {
    onExpand: opts.onExpand,
    onCollapse: opts.onCollapse,
  });
  const btn = opts.container.querySelector(opts.toggleBtn) as HTMLElement | null;
  if (btn) {
    // listener-exempt: container-owned toggle click; no BaseControl instance
    // in this DOM-only host, and the listener dies with the container.
    btn.addEventListener("click", (event: Event) => {
      event.stopPropagation();
      event.preventDefault();
      if (opts.container.classList.contains(PANEL_CLASS.EXPANDED)) return;
      setPanelExpanded(opts.container, true);
    });
  }
  const hdr = opts.container.querySelector(opts.header) as HTMLElement | null;
  if (hdr) {
    // listener-exempt: container-owned header click; no BaseControl instance
    // in this DOM-only host, and the listener dies with the container.
    hdr.addEventListener("click", (event: Event) => {
      event.stopPropagation();
      event.preventDefault();
      if (!opts.container.classList.contains(PANEL_CLASS.EXPANDED)) return;
      setPanelExpanded(opts.container, false);
    });
  }
};

/**
 * Bind a fold toggle button that expands AND collapses (toggle).
 * Unlike bindPanelToggle (button only expands, header collapses), this
 * toggles both ways — the behavior for fold controls without a header.
 */
const bindFoldToggle = (opts: {
  container: HTMLElement;
  toggleBtn: HTMLElement;
  onExpand?: () => void;
  onCollapse?: () => void;
}): void => {
  // Registered on the container so a close that does not come from this button
  // (the overlay registry's close, a press outside) notifies as well.
  panelHooks.set(opts.container, {
    onExpand: opts.onExpand,
    onCollapse: opts.onCollapse,
  });
  // listener-exempt: container-owned fold click; no BaseControl instance in
  // this DOM-only host, and the listener dies with the toggle button.
  opts.toggleBtn.addEventListener("click", (event: Event) => {
    event.stopPropagation();
    event.preventDefault();
    const expanding = opts.container.classList.contains(PANEL_CLASS.COLLAPSED);
    setPanelExpanded(opts.container, expanding);
  });
};

/**
 * Presses already judged inside some panel, keyed by the event object.
 *
 * `bindOutsideCollapse` samples `container.contains(target)` in the capture
 * phase because LayerControl's fold click rebuilds the list and detaches the
 * pressed row before the bubble phase. The catch is that capture listeners on
 * `document` all run in one pass before any bubble handler, so with two panels
 * open, panel B's capture would still see "outside" for a press inside panel A
 * and collapse B on the way past.
 *
 * Recording the verdict on a module-level set instead of a per-binding flag
 * lets each binding consult what the earlier ones already decided, so a press
 * inside *any* registered panel is inside all of them. A WeakSet is used so the
 * entry disappears with the event and nothing accumulates.
 */
const insidePress = new WeakSet<Event>();

/**
 * Collapse a panel when clicking outside of it.
 * Sets up a MutationObserver to auto-cleanup when the container is removed.
 * @returns Cleanup function
 */
const bindOutsideCollapse = (opts: {
  container: HTMLElement;
  skipCheck?: () => boolean;
}): (() => void) => {
  const skipCheck = opts.skipCheck ?? (() => false);
  // Sample the press in the capture phase: at that point the pressed node is
  // still live, so `contains` sees it. LayerControl's fold click rebuilds the
  // list, detaching the button before the bubble phase, which makes a bubble-
  // time `contains(event.target)` read false and collapse a panel the user was
  // clicking inside.
  //
  // `skipCheck` is consulted in the capture pass too: the verdict is per press,
  // so answering it late (in the bubble handler) would record a press the
  // caller asked to ignore and swallow the next real outside click.
  const capture = (event: MouseEvent): void => {
    if (skipCheck()) return;
    if (insidePress.has(event)) return;
    const target = event.target as Node | null;
    // A press on a node this panel's overlay portalled elsewhere (the shared
    // dropdown's open list, the scheme picker's) belongs to the panel even
    // though the DOM says otherwise — otherwise the panel collapses out from
    // under the row the user is aiming at. Registration lives with the
    // primitive (platform/portalRoot), so no per-panel selector is needed here
    // and a third portal is covered without touching this file.
    if (
      target &&
      (opts.container.contains(target) || isPortalOf(target, opts.container))
    ) {
      insidePress.add(event);
    }
  };
  const handler = (event: MouseEvent): void => {
    if (skipCheck()) return;
    if (
      !insidePress.has(event) &&
      opts.container.classList.contains(PANEL_CLASS.EXPANDED)
    ) {
      setPanelExpanded(opts.container, false);
    }
  };
  // DOM-only shell, no BaseControl to unbind through: cleanup() below removes
  // this capture/bubble pair and the MutationObserver fires that on detach.
  // listener-exempt: capture half of the pair, released by cleanup().
  document.addEventListener("click", capture, true);
  // listener-exempt: bubble half of the same pair, released by cleanup().
  document.addEventListener("click", handler);

  // Auto-cleanup: remove listener when container is removed from DOM
  const cleanup = (): void => {
    // listener-exempt: the cleanup side of the pair above, owned by this shell.
    document.removeEventListener("click", capture, true);
    // listener-exempt: same cleanup pair, second handler.
    document.removeEventListener("click", handler);
  };
  const obs = new MutationObserver(() => {
    if (!document.body.contains(opts.container)) {
      cleanup();
      obs.disconnect();
    }
  });
  obs.observe(document.body, { childList: true, subtree: true });

  return cleanup;
};

/**
 * Create a fold (expand/collapse) control container with toggle button and toolbar.
 * Shared by MeasureControl and ExportControl for consistent UI.
 */
/**
 * Register a fold panel's open/close state with the per-map overlay registry.
 *
 * A fold panel (Measure / Search / Heatmap main panel) currently collapses via
 * bindOutsideCollapse, a document-level click listener that a LayerControl row
 * "more" button's stopPropagation can silently kill (the LayerControl press).
 * The overlay registry's press dispatch runs in the capture phase, which no
 * target's stopPropagation can hide from - so registering the fold panel as a
 * registry entry makes the exclusivity contract the single mechanism, exactly
 * like the row panels (attr / filter / style) and the ... menu.
 *
 * The entry reads the panel's state from the class list (EXPANDED / COLLAPSED)
 * rather than a controller #open field, so there is exactly one source of truth
 * and bindFoldToggle / bindPanelToggle keep driving the DOM as they do today.
 * `close` refuses Escape (restoreFocus:true), matching the fold panels' historic
 * behaviour: they collapse on outside press, not on Escape (the Measure / Search
 * Escape handlers manage their own modes). A `canClose` gate replicates the
 * skipCheck the old bindOutsideCollapse callers passed (Measure's active mode,
 * collapse_on_outside=false).
 *
 * The registry entry is created once and stays registered while the control is
 * mounted; isOpen()=false simply keeps it out of dispatch. Returns the unregister
 * (call on control teardown) and the groupOpen hook (call from the expand path so
 * opening this panel closes the open siblings of its exclusive group - the belt).
 */
const bindFoldOverlay = (opts: {
  /** Core-side registry port; the DOM host never sees a map or the core tier. */
  overlay: PanelOverlayPort;
  /** The fold panel element (carries EXPANDED / COLLAPSED). */
  container: HTMLElement;
  /** Registry identity (e.g. "heatmap.panel"). Not an OVERLAY_ID: fold panels
   *  do not take part in Escape ranking. */
  id: string;
  /** Group name shared with the surfaces this panel is exclusive against. */
  exclusiveGroup: string;
  /** Fallback rank for ids outside the central table (dynamic panels). */
  pressPriority?: number;
  /** Optional extra panels that belong to the surface (Search's floating
   *  results panel is attached to the map container, not the fold container). */
  panels?: () => Element[];
  /** Optional gate: false = this press leaves the panel open (Measure's
   *  active mode, collapse_on_outside=false). Defaults to always closable. */
  canClose?: () => boolean;
}): {
  groupOpen: () => void;
  detach: () => void;
  /** The registry entry's close (exposed for tests and programmatic close). */
  close: (opts: { restoreFocus: boolean }) => boolean | void;
} => {
  const entry: PanelOverlayEntry = {
    id: opts.id,
    exclusiveGroup: opts.exclusiveGroup,
    isOpen: () => opts.container.classList.contains(PANEL_CLASS.EXPANDED),
    close: ({ restoreFocus }) => {
      // Escape never closes a fold panel (restoreFocus:true is the registry's
      // Escape source; press dispatch and group-open pass false).
      if (restoreFocus === true) return false;
      if (!opts.container.classList.contains(PANEL_CLASS.EXPANDED)) return false;
      if (opts.canClose && !opts.canClose()) return false;
      setPanelExpanded(opts.container, false);
      // Return focus to the toggle that opened the panel (a11y): a keyboard
      // user who opened a fold panel and closed it via outside press should
      // not strand focus on <body> — the toggle is the natural landing spot.
      const toggle = opts.container.querySelector<HTMLElement>(
        `.${PANEL_CLASS.TOGGLE_BTN}`,
      );
      if (toggle && document.activeElement !== toggle) toggle.focus();
      return true;
    },
    panels: () => {
      const base = [opts.container];
      return opts.panels ? [...base, ...opts.panels()] : base;
    },
    dismissOn: "mousedown",
    pressPriority: opts.pressPriority,
  };
  const detach = opts.overlay.register(entry);
  return {
    groupOpen: () => opts.overlay.open(entry),
    detach,
    close: o => entry.close(o),
  };
};
const createFoldControl = (opts: {
  cssClass: string;
  toggleTitle: string;
  toggleSvg: string;
  isLeft?: boolean;
  position?: string;
  /** Leaflet gesture isolation, supplied by the core-side adapter. */
  isolate?: IsolateElement;
}): {
  container: HTMLElement;
  ctrl: HTMLElement;
  toolBar: HTMLElement;
  toggleBtn: HTMLElement;
} => {
  const isLeft =
    opts.position !== undefined ? opts.position.indexOf("left") >= 0 : opts.isLeft;
  const container = dom.el("div", { class: LEAFLET_BAR });
  const ctrl = dom.el("div", {
    class: `${opts.cssClass} ${PANEL_CLASS.FOLD} ${PANEL_CLASS.COLLAPSED}`,
  });
  ctrl.appendChild(
    dom.el(
      "button",
      { class: PANEL_CLASS.TOGGLE_BTN, title: opts.toggleTitle },
      { html: opts.toggleSvg },
    ),
  );
  ctrl.appendChild(dom.el("div", { class: PANEL_CLASS.TOOL_BAR }));
  container.appendChild(ctrl);
  if (!isLeft) ctrl.classList.add(PANEL_CLASS.ALIGN_RIGHT);
  opts.isolate?.(container);
  return {
    container,
    ctrl,
    toolBar: ctrl.querySelector(`.${PANEL_CLASS.TOOL_BAR}`) as HTMLElement,
    toggleBtn: ctrl.querySelector(`.${PANEL_CLASS.TOGGLE_BTN}`) as HTMLElement,
  };
};

/**
 * Build the header bar every panel shares: type logo + title on the left, the
 * close button on the right.
 *
 * `createPanelControl` calls this for the fold panels, and LayerControl's
 * floating attributes surface calls it directly — that surface is a dropdown
 * anchored to a row rather than a folded control, but its header is the same
 * affordance and must not drift into a lookalike.
 *
 * The close button carries both `title` (pointer users) and `aria-label`
 * (screen readers) because its only content is an SVG glyph. The logo is
 * marked decorative — the title text right beside it already names the panel.
 */
const createPanelHeader = (opts: {
  title: string;
  iconSvg: string;
  closeTitle: string;
  titleClass?: string;
  iconClass?: string;
}): HTMLElement => {
  const header = dom.el("div", {
    class: PANEL_CLASS.HEADER,
    title: opts.closeTitle,
  });
  header.appendChild(
    dom.el(
      "span",
      { class: opts.titleClass ?? PANEL_CLASS.TITLE },
      dom.el(
        "span",
        {
          class: opts.iconClass ?? PANEL_CLASS.ICON,
          "aria-hidden": "true",
        },
        { html: opts.iconSvg },
      ),
      opts.title,
    ),
  );
  header.appendChild(
    closeButton({
      title: opts.closeTitle,
      iconSvg: ICON_CLOSE,
      className: PANEL_CLASS.CTRL_BTN,
    }),
  );
  return header;
};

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

/**
 * Create a panel-style control with toggle button, header, and content area.
 * Used by HeatmapControl and LayerControl for consistent panel UI.
 * Automatically wires up bindPanelToggle, plus the press-outside collapse
 * decided by `collapseOnOutside` (default on: the shell's historic behavior).
 *
 * The map's busiest gesture is drag-pan / click-select, so an outside press is
 * a poor trigger for a panel the user is actively working in — LayerControl
 * passes `false` on that ground. The header close affordance is always the
 * explicit collapse path, so no capability is lost either way. Popup-style
 * surfaces use createRowPanel, which owns its own dismiss.
 *
 * @returns `destroy` unbinds the outside-collapse listeners. `BaseControl.onRemove`
 *   calls it so a control removed while still in the DOM (detached and later
 *   re-added) does not leak a document-level capture + bubble pair; the
 *   MutationObserver only covers the plain "removed from body" case.
 */
const createPanelControl = (opts: {
  cssClass: string;
  toggleTitle: string;
  toggleSvg: string;
  panelTitle: string;
  closeTitle: string;
  ctrlId?: string;
  /** Collapse the panel on a press outside it. Defaults to `true` so a caller
   *  that omits it keeps the shell's historic behavior; LayerControl passes
   *  `false` because the panel is a working surface read alongside the map. */
  collapseOnOutside?: boolean;
  /** Belt hook: called after the toggle expands the panel (the registry's
   *  groupOpen - opening this panel closes the open siblings of its group). */
  onExpand?: () => void;
  /** Belt hook: called after the toggle collapses the panel. */
  onCollapse?: () => void;
  /** Start the panel expanded. Applied through the same presentation writer as
   *  a user toggle but WITHOUT firing onExpand: restoring a stored open intent
   *  is not a new intent, so a persistence caller must not re-write it on
   *  mount. Defaults to collapsed, the state the shell has always built in. */
  initialOpen?: boolean;
  /** Skip the internal bindOutsideCollapse (the caller registers the panel
   *  on the overlay registry instead). The returned destroy then
   *  becomes a no-op for the outside listener. */
  skipOutsideCollapse?: boolean;
  /** Leaflet gesture isolation, supplied by the core-side adapter. */
  isolate?: IsolateElement;
}): {
  container: HTMLElement;
  ctrl: HTMLElement;
  toggleBtn: HTMLElement | null;
  panelContent: HTMLElement;
  destroy: () => void;
} => {
  const container = dom.el("div", { class: LEAFLET_BAR });
  const ctrl = dom.el("div", {
    class: `${PANEL_CLASS.PANEL} ${PANEL_CLASS.FOLD} ${opts.cssClass} ${PANEL_CLASS.COLLAPSED}`,
    // Every panel gets a stable id so tests and the fold-state store can key
    // on it; LayerControl passes an explicit one to keep its historic name.
    id: opts.ctrlId ?? `${opts.cssClass}_ctrl`,
  });
  ctrl.appendChild(
    dom.el(
      "button",
      {
        class: PANEL_CLASS.TOGGLE_BTN,
        title: opts.toggleTitle,
        "aria-label": opts.toggleTitle,
      },
      { html: opts.toggleSvg },
    ),
  );
  const panelWrap = dom.el("div", { class: PANEL_CLASS.WRAP });
  const header = createPanelHeader({
    title: opts.panelTitle,
    iconSvg: opts.toggleSvg,
    closeTitle: opts.closeTitle,
  });
  // The header is the collapse affordance for a fold panel, so name it as the
  // dialog a screen reader lands in once the panel is open.
  header.setAttribute("role", "dialog");
  header.setAttribute("aria-label", opts.panelTitle);
  panelWrap.appendChild(header);
  const panelContent = dom.el("div", { class: PANEL_CLASS.CONTENT });
  // Touch over the scrollable panel body must not reach the map container
  // (Leaflet touch handlers would pan the map).
  bindFloatingGestures(panelContent);
  panelWrap.appendChild(panelContent);
  ctrl.appendChild(panelWrap);
  container.appendChild(ctrl);

  opts.isolate?.(container);

  bindPanelToggle({
    container: ctrl,
    toggleBtn: `.${PANEL_CLASS.TOGGLE_BTN}`,
    header: `.${PANEL_CLASS.HEADER}`,
    onExpand: opts.onExpand,
    onCollapse: opts.onCollapse,
  });
  if (opts.initialOpen) {
    // Restore is not a new intent: apply the presentation without firing the
    // expand hook (a persistence caller must not re-write what it just read).
    setPanelExpanded(ctrl, true, false);
    // The restore runs while the control is still detached, so the z-index
    // writer cannot see the Leaflet corner the control will be appended to.
    // Re-apply once the current task settles (Leaflet appends the container
    // synchronously inside addControl): without this a restored panel sits at
    // the bar's z but leaves the corner unraised until the next user toggle.
    queueMicrotask(() => {
      // A flip before the task settles owns the state: only the still-expanded
      // panel is re-priced.
      if (!ctrl.classList.contains(PANEL_CLASS.EXPANDED)) return;
      adjustPanelZIndex({ container: ctrl, expanded: true });
    });
  }
  const unbindOutside = opts.skipOutsideCollapse
    ? () => undefined
    : bindOutsideCollapse({
        container: ctrl,
        // skipCheck short-circuits the capture pass too, so the panel is inert
        // to outside presses rather than collapsing.
        skipCheck: opts.collapseOnOutside === false ? () => true : undefined,
      });

  return {
    container,
    ctrl,
    toggleBtn: ctrl.querySelector(`.${PANEL_CLASS.TOGGLE_BTN}`) as HTMLElement,
    panelContent,
    destroy: unbindOutside,
  };
};

export {
  ROW_PANEL_EDGE,
  ROW_PANEL_MIN_HEIGHT,
  ROW_PANEL_TOP_INSET,
  adjustPanelZIndex,
  bindFoldOverlay,
  bindFoldToggle,
  bindOutsideCollapse,
  bindPanelToggle,
  createFoldControl,
  createPanelControl,
  createPanelHeader,
  createRowPanel,
  pinRowPanel,
  unpinRowPanel,
};
