// ui/panel/host — fold-panel assembly: builds one panel control out of the
// fold shell (ui/panel/fold) and the shared header it renders there.
//
// This module is the thin assembly layer: the fold behaviour lives in
// ui/panel/fold and the row-anchored card in ui/panel/rowPanel. It owns no Leaflet
// global and no core-tier import: overlay registration and Leaflet element
// isolation arrive as ports from the core/leaflet adapters.
import { PANEL_CLASS } from "../className/panelClassName.js";
import {
  type IsolateElement,
  LEAFLET_BAR,
  adjustPanelZIndex,
  bindOutsideCollapse,
  bindPanelToggle,
  createPanelHeader,
  setPanelExpanded,
} from "./fold.js";
import { dom } from "#platform/dom.js";
import { bindFloatingGestures } from "#platform/floating.js";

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
   *  mount. Required: the caller owns the default (the Python schema's
   *  PANEL_OPEN_DEFAULT reaches JS as CONFIG.panel_open), so the shell must not
   *  invent a second one. */
  initialOpen: boolean;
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

export { createPanelControl };
