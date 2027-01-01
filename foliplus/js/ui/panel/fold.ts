// ui/panel/fold — fold/expand panel shell: toggle bindings, outside-press
// collapse, overlay entry, fold control and the shared panel header.
//
// Statically imported by host and rowPanel; it owns no Leaflet global and
// no core-tier import (overlay registration and gesture isolation arrive as
// ports from the core/leaflet adapters). Uses dom and cssVar directly instead of
// reading them from the runtime global.
import { PANEL_CLASS } from "../className/panel.js";
import { closeButton } from "./chrome.js";
import { cssVar } from "#platform/cssvar.js";
import { dom } from "#platform/dom.js";
import { ICON_CLOSE } from "#platform/icon.js";
import { isPortalOf } from "#platform/portalRoot.js";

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
  isExpanded: boolean;
}): void => {
  const bar = opts.container.closest(".leaflet-bar") as HTMLElement | null;
  const corner = opts.container.closest(
    ".leaflet-top, .leaflet-bottom",
  ) as HTMLElement | null;
  if (!opts.isExpanded) {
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
  isExpanded: boolean,
  notify = true,
): void => {
  const wasExpanded = container.classList.contains(PANEL_CLASS.EXPANDED);
  container.classList.toggle(PANEL_CLASS.COLLAPSED, !isExpanded);
  container.classList.toggle(PANEL_CLASS.EXPANDED, isExpanded);
  adjustPanelZIndex({ container, isExpanded });
  if (!notify || wasExpanded === isExpanded) return;
  const hooks = panelHooks.get(container);
  if (isExpanded) hooks?.onExpand?.();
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
  // DOM-only shell, no BaseControl to unbind through: removeListeners() below
  // removes this capture/bubble pair and the MutationObserver fires that on
  // detach.
  // listener-exempt: capture half of the pair, removed by removeListeners().
  document.addEventListener("click", capture, true);
  // listener-exempt: bubble half of the same pair, removed by removeListeners().
  document.addEventListener("click", handler);

  // Auto-remove: unbind listeners when container is removed from DOM
  const removeListeners = (): void => {
    // listener-exempt: the removal side of the pair above, owned by this shell.
    document.removeEventListener("click", capture, true);
    // listener-exempt: same listener pair, second handler.
    document.removeEventListener("click", handler);
  };
  const obs = new MutationObserver(() => {
    if (!document.body.contains(opts.container)) {
      removeListeners();
      obs.disconnect();
    }
  });
  obs.observe(document.body, { childList: true, subtree: true });

  return removeListeners;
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
 * behavior: they collapse on outside press, not on Escape (the Measure / Search
 * Escape handlers manage their own modes). A `canClose` gate replicates the
 * skipCheck the old bindOutsideCollapse callers passed (Measure's active mode,
 * is_collapsed_on_outside=false).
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
   *  active mode, is_collapsed_on_outside=false). Defaults to always closable. */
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
  /** Start expanded instead of the built collapsed state. Required: the
   *  caller owns the default (CONFIG.isPanelOpen), so the shell must not
   *  invent a second one. */
  initialOpen: boolean;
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
    class: `${opts.cssClass} ${PANEL_CLASS.FOLD}${opts.initialOpen ? "" : ` ${PANEL_CLASS.COLLAPSED}`}`,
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

export type { IsolateElement };
export {
  LEAFLET_BAR,
  adjustPanelZIndex,
  bindFoldOverlay,
  bindFoldToggle,
  bindOutsideCollapse,
  bindPanelToggle,
  createFoldControl,
  createPanelHeader,
  setPanelExpanded,
};
