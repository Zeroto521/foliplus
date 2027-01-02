// control/SearchControl/logic/panel — search panel logic
// SearchControl result panel DOM helpers — pure panel show/hide/render
// utilities plus ✕ marker cleanup. No search or history business logic;
// shared by ./search.ts (suggestions) and ./history.ts (history entries
// render as panel items). Kept cycle-free: imports nothing from
// ./search.js or ./history.js.
//
// `map` is a free variable injected by the Python-side IIFE wrapper —
// same mechanism as ./search.ts; declared in type/global.d.ts.
import { CLASSES } from "../const.js";
import type { ResultItem } from "../type.js";
import { OWNED_SLOT, ownLayer, removeMarkerLayers } from "./owned.js";
import type { SearchControlContext } from "./util.js";
import { DEL_ICON_MARKER_ANCHOR, mountDelIcon } from "#core/leaflet/index.js";
import { cssVar } from "#platform/cssvar.js";
import { dom } from "#platform/dom.js";
import { mountFloating } from "#platform/floating.js";
import { dropdownSurface, fullscreenSurface } from "#platform/fullscreen.js";
import {
  SIDE,
  applyOptionRowA11y,
  nextOptionId,
  placeSurface,
  publishScrollbarLane,
} from "#ui/index.js";

// listCursor lives on SearchControl but not on SearchControlState; panel.ts
// only touches it at panel-lifecycle boundaries (destroy on teardown, refresh
// after a re-render), so both methods must be present.
type CursorAware = SearchControlContext & {
  listCursor?: { destroy: () => void; refresh: () => void } | null;
};

/**
 * Attach a floating ✕ delete icon to the search marker.
 * The ✕ shows while the popup is open; clicking it removes the pin and
 * clears the search input, mirroring MeasureControl / LocateControl UX.
 */
const attachSearchDelIcon = (
  ctrl: SearchControlContext,
  latlng: L.LatLngExpression,
) => {
  const clearSearch = () => {
    removeMarkerLayers(ctrl);
    ctrl.inp.value = "";
    ctrl.inp.focus();
  };
  // The ✕ is hidden by default and only appears while the popup is open,
  // matching MeasureControl / LocateControl marker UX.
  ownLayer(
    ctrl,
    OWNED_SLOT.DEL_ICON,
    mountDelIcon(
      latlng,
      { title: ctrl._("foliplus.close_label"), iconAnchor: DEL_ICON_MARKER_ANCHOR },
      m => map.addLayer(m),
      clearSearch,
      ctrl.marker,
    ),
  );
};

const removePanel = (ctrl: SearchControlContext) => {
  if (ctrl.panelFloating) {
    ctrl.panelFloating.dispose();
    ctrl.panelFloating = null;
  }
  if (ctrl.panelWrap) {
    ctrl.panelWrap.remove();
    ctrl.panelWrap = null;
  }
  ctrl.selectedIdx = -1;
  ctrl.currentItems = [];
  const withCursor = ctrl as CursorAware;
  withCursor.listCursor?.destroy();
  withCursor.listCursor = null;
};

const positionPanel = (ctrl: SearchControlContext) => {
  if (!ctrl.panelWrap) return;
  const panel = ctrl.panelWrap;
  // The result panel is position: fixed, so rects are already viewport-relative
  // and the scroll offset must NOT be added (a fixed element is positioned
  // against the viewport, not the document).
  const anchor = ctrl.ctrl.getBoundingClientRect();
  // The map container is the final boundary: when the map is smaller than the
  // viewport the panel must not spill past the map edge (the adapter's bounds
  // clamp is the final word).
  const bounds = map.getContainer().getBoundingClientRect();
  // The adapter owns the gap (--foliplus-menu-gap) and the height cap is the
  // menu-max-height token, so it can flip above / clamp / cap.
  const gap = parseFloat(cssVar(panel, "--foliplus-menu-gap", "4px")) || 0;
  const maxToken =
    parseFloat(cssVar(panel, "--foliplus-menu-max-height", "240px")) || 240;
  const placement = placeSurface(panel, {
    anchor,
    bounds,
    size: {
      width: panel.offsetWidth,
      height: Math.min(panel.scrollHeight, maxToken),
    },
    gap,
    onSide: side =>
      panel.classList.toggle(CLASSES.RESULT_PANEL_UP, side === SIDE.ABOVE),
  });
  panel.style.maxWidth = `${placement.maxWidth}px`;
  panel.style.maxHeight = `${placement.maxHeight}px`;
  // Publish the stable gutter's measured lane on the panel: the result row
  // extends its hover/active wash into it (SearchControl.css), so the highlight
  // reaches the inner border without the layout re-insetting on scroll.
  publishScrollbarLane(panel);
};

const renderResults = (ctrl: SearchControlContext, results: ResultItem[]) => {
  if (results.length === 0) {
    removePanel(ctrl);
    return;
  }

  if (!ctrl.panelWrap) {
    // One container identity for the initial host and the surface contract:
    // fullscreenSurface(scope) relates native/pseudo surfaces to this scope.
    const container = map.getContainer();
    ctrl.panelWrap = dom.el("div", {
      class: CLASSES.RESULT_PANEL,
      parent: fullscreenSurface(container),
      onclick: (event: Event) => event.stopPropagation(),
    });
    // The result panel is a floating layer: it must never pan or zoom the map
    // beneath it. mountFloating is the single mount entry — it auto-binds the
    // unified gesture containment (wheel + touch) and owns the re-pin / re-seat
    // lifecycle. The panel is position: fixed, so mounting on the covering
    // host keeps the same visual position; re-pin is idempotent for a
    // fixed element (positionPanel recomputes the same rect). Passing the
    // scoped surface makes re-seat listen to native AND pseudo transitions;
    // the default listener only hears native fullscreenchange.
    ctrl.panelFloating = mountFloating({
      root: ctrl.panelWrap,
      anchor: ctrl.ctrl,
      position: () => positionPanel(ctrl),
      surface: dropdownSurface(container),
      // No portal-root registration: the search panel does not portal.
    });
  }

  // Clear the owned panel before the dom.el result rebuild.
  ctrl.panelWrap.replaceChildren();
  ctrl.selectedIdx = -1;

  // Retained so Enter reuses the keyboard selection instead of re-geocoding.
  ctrl.currentItems = results;
  results.forEach((item: ResultItem, index: number) => {
    const row = dom.el("div", {
      class: CLASSES.RESULT_ITEM,
      "data-index": String(index),
      // Keyboard nav reads `data-query` to fill the input. History items
      // carry their panel display (addrDisplay / coordDisplay); suggestions
      // omit it and fall back to RESULT_TEXT in interaction.ts.
      "data-query": item.query,
      parent: ctrl.panelWrap,
      onmousedown: (event: Event) => {
        event.stopPropagation();
        event.preventDefault();
        // Panel closes only if the click actually places a marker. A
        // mode-lock refusal leaves the panel open so the user sees the
        // hint and can retry once the blocking mode clears.
        if (item.onClick()) removePanel(ctrl);
      },
    });
    // The option contract (role/tabindex/aria-selected) comes from the
    // shared row builder; the stable id feeds aria-activedescendant.
    applyOptionRowA11y({
      element: row,
      isSelected: false,
      id: nextOptionId("search-row"),
    });
    row.appendChild(
      dom.el("span", { class: CLASSES.RESULT_ICON }, { html: item.icon }),
    );
    row.appendChild(
      dom.el(
        "div",
        { class: CLASSES.RESULT_CONTENT },
        dom.el("span", { class: CLASSES.RESULT_TEXT }, item.primaryText),
        item.coordDisplay
          ? dom.el("div", { class: CLASSES.RESULT_COORD }, item.coordDisplay)
          : null,
      ),
    );
  });
  // Position after the items are in the DOM: the kernel's max-height is the
  // min of the surface height and the available strip, and the surface height
  // reads scrollHeight — positioning before the items land would collapse the
  // panel to max-height 0.
  positionPanel(ctrl);

  // Post-render sanity: DOM RESULT_ITEM count must equal the retained array
  // so keyboard navigation (DOM-indexed) and Enter adoption (array-indexed)
  // never drift. Cheap on a tiny panel; fails loudly if a future edit breaks
  // the lockstep that the Enter handler depends on.
  const domCount = ctrl.panelWrap.querySelectorAll(`.${CLASSES.RESULT_ITEM}`).length;
  if (domCount !== results.length) {
    throw new Error(
      ctrl.log.msg(
        `result panel drift: DOM has ${domCount} items but retained ${results.length}`,
      ),
    );
  }
  // Re-tag ARIA after the rebuild (cursor may already exist from a prior panel).
  const withCursor = ctrl as CursorAware;
  withCursor.listCursor?.refresh();
};

export { attachSearchDelIcon, positionPanel, removePanel, renderResults };
