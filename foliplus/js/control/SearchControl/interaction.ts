// SearchControl event binding — standalone functions called with `this` as ctrl.
import { CLASSES, PARAM, SEARCH_MODE } from "./const.js";
import {
  fetchSuggestions,
  positionPanel,
  releaseMarkerLayers,
  removePanel,
  resumeLayerMode,
  searchAddress,
  searchCoord,
} from "./logic/index.js";
import { suspendLayerMode, toggleLayer } from "./logic/layer.js";
import type { SearchControl } from "./type.js";
import { ListCursor, ensureInteraction } from "#core/interaction/index.js";
import { type ControlEnv, guardBlocked } from "#core/lifecycle/index.js";
import type { ConfigSearch } from "#foliplus/config-schema.js";
import { PANEL_CLASS, adjustPanelZIndex, bindFoldToggle } from "#ui/index.js";

/** Full ctrl type for interaction — SearchControl instance + control ctx. */
type InteractionCtrl = SearchControl & ControlEnv<ConfigSearch>;

/**
 * The value a keyboard-navigated result item puts into the input. History
 * items carry their panel display in `data-query` (addrDisplay / coordDisplay);
 * suggestions omit it and fall back to their display text.
 */
const resultItemValue = (item: Element): string =>
  item.getAttribute("data-query") ??
  item.querySelector(`.${CLASSES.RESULT_TEXT}`)?.textContent ??
  "";

/**
 * Shared ListCursor for the results panel (combobox / active-descendant).
 * selectedIdx stays the integer API for existing callers/tests; onMove keeps
 * it in lockstep and echoes the landed item into the input.
 */
const ensureListCursor = (ctrl: InteractionCtrl): ListCursor | null => {
  if (!ctrl.panelWrap) return null;
  ctrl.listCursor ??= new ListCursor({
    root: ctrl.panelWrap,
    itemSelector: `.${CLASSES.RESULT_ITEM}`,
    activeClass: PANEL_CLASS.ACTIVE,
    mode: "active-descendant",
    input: ctrl.inp,
    // Rows already carry the option contract from renderResults
    // (ui/optionRow): the cursor only paints focus + aria-activedescendant.
    paintOptionContract: false,
    onMove: (i, el) => {
      ctrl.selectedIdx = i;
      // In LAYER mode data-query holds the layer id, not a search term.
      // Writing it back would make the next debounced rebuild search for the
      // id and wipe the selection; keep the user's query untouched.
      if (el && ctrl.mode !== SEARCH_MODE.LAYER) {
        ctrl.inp.value = resultItemValue(el);
      }
    },
  });
  return ctrl.listCursor;
};

/**
 * Move the keyboard cursor by one step. ListCursor owns the index walk and
 * ARIA paint; selectedIdx mirrors it. Querying RESULT_ITEM also skips the
 * non-selectable history group header.
 *
 * Invariant (defended by the assertion in renderResults):
 *   ctrl.currentItems.length === DOM RESULT_ITEM count
 *   ctrl.selectedIdx in [-1, currentItems.length - 1]
 */
const moveSelection = (ctrl: InteractionCtrl, dir: number) => {
  if (!ctrl.panelWrap) return;
  if (ctrl.panelWrap.querySelectorAll(`.${CLASSES.RESULT_ITEM}`).length === 0) {
    return;
  }
  // ArrowUp from "nothing" stays nothing (do not wrap to the last item).
  if (ctrl.selectedIdx === -1 && dir < 0) return;
  const cursor = ensureListCursor(ctrl);
  if (!cursor) return;
  // Tests / Enter may have written selectedIdx directly — adopt before move.
  if (cursor.index !== ctrl.selectedIdx) cursor.set(ctrl.selectedIdx);
  // ArrowUp from the first item clears the selection (combobox leave-list).
  if (cursor.index === 0 && dir < 0) {
    cursor.clear();
    ctrl.selectedIdx = -1;
    return;
  }
  cursor.move(dir);
};

/**
 * Bind all DOM events for the SearchControl.
 *
 * Returns a cleanup closure for non-`on`-tracked resources (MutationObserver
 * + `interaction.register`). DOM listeners — including input / focus /
 * scroll / resize — go through `ctrl.on(...)` so the shared lifecycle
 * signal owns their teardown.
 */
const bindEvents = (ctrl: InteractionCtrl): (() => void) | void => {
  bindFoldToggle({
    container: ctrl.ctrl,
    toggleBtn: ctrl.toggleBtn,
    onExpand: () => {
      ctrl.foldGroupOpen?.();
      resumeLayerMode(ctrl);
      ctrl.inp.focus();
    },
    onCollapse: () => {
      if (ctrl.mode === SEARCH_MODE.LAYER) suspendLayerMode(ctrl);
      map.foliplus!.hint.clear(ctrl.config.name);
      removePanel(ctrl);
    },
  });

  // listener-exempt: clear button handler; control-DOM, removed with the control
  ctrl.clearBtn.onclick = () => {
    ctrl.inp.value = "";
    releaseMarkerLayers(ctrl);
    ctrl.inp.focus();
  };

  ctrl.on(ctrl.inp, "input", () => {
    ctrl.inp.placeholder =
      ctrl.mode === SEARCH_MODE.COORD
        ? ctrl.T("coord_placeholder")
        : ctrl.mode === SEARCH_MODE.LAYER
          ? ctrl.T("layer_placeholder")
          : ctrl.T("addr_placeholder");

    if (ctrl.mode === SEARCH_MODE.LAYER) {
      // A fresh keystroke re-arms a panel the user had dismissed.
      resumeLayerMode(ctrl);
      // Local index only: cancel the geocode debounce and schedule a 100 ms
      // rebuild. No fetch, no AbortController, no suggestion sequence.
      ctrl.debouncedFetch.cancel();
      ctrl.searchLayers?.();
    } else if (ctrl.inp.value.trim().length === 0) {
      // Input cleared — show history immediately
      ctrl.debouncedFetch.cancel();
      fetchSuggestions(ctrl, "");
    } else if (ctrl.mode === SEARCH_MODE.ADDR) {
      ctrl.debouncedFetch();
    } else {
      ctrl.debouncedFetch.cancel();
      removePanel(ctrl);
    }
  });

  const interaction = ensureInteraction(map);
  interaction.register(ctrl.config.name, [
    {
      key: "Escape",
      element: ctrl.inp,
      handler: () => {
        if (ctrl.panelWrap) {
          if (ctrl.mode === SEARCH_MODE.LAYER) suspendLayerMode(ctrl);
          removePanel(ctrl);
          return;
        }
        ctrl.ctrl.classList.remove(PANEL_CLASS.EXPANDED);
        ctrl.ctrl.classList.add(PANEL_CLASS.COLLAPSED);
        adjustPanelZIndex({ container: ctrl.ctrl, expanded: false });
        map.foliplus!.hint.clear(ctrl.config.name);
      },
    },
    {
      key: "ArrowDown",
      element: ctrl.inp,
      handler: () => moveSelection(ctrl, 1),
    },
    {
      key: "ArrowUp",
      element: ctrl.inp,
      handler: () => moveSelection(ctrl, -1),
    },
    {
      key: "Enter",
      element: ctrl.inp,
      handler: () => {
        // Adopt the keyboard-highlighted entry when one is selected: re-geocoding
        // the display name can resolve to a different place on ambiguous queries.
        const selected =
          ctrl.selectedIdx >= 0 ? ctrl.currentItems[ctrl.selectedIdx] : undefined;
        const raw = ctrl.inp.value.trim();
        if (ctrl.mode === SEARCH_MODE.LAYER) {
          if (selected?.id) {
            toggleLayer(ctrl, selected.id);
            return;
          }
          map.foliplus!.hint.set(ctrl.config.name, "", ctrl.T("layer_select_hint"), {
            duration: 4000,
          });
          return;
        }
        if (!raw) {
          removePanel(ctrl);
          return;
        }
        if (selected) {
          // Guarded in renderAddressResult — refuses to fly while another
          // control holds a mode (showing the "blocked" hint). Only close
          // the panel on success so a mode-lock refusal keeps it open with
          // the hint visible, matching the mouse-click path.
          if (selected.onClick()) removePanel(ctrl);
          return;
        }
        if (guardBlocked(map, ctrl.config.name, ctrl.T("blocked"))) return;
        removePanel(ctrl);
        ctrl.mode === SEARCH_MODE.COORD
          ? searchCoord(ctrl, raw)
          : searchAddress(ctrl, raw);
      },
    },
  ]);

  ctrl.on(ctrl.inp, "focus", () => {
    const val = ctrl.inp.value.trim();
    // Empty input — show search history for current mode;
    // non-empty — fetch suggestions (addr mode only)
    if (ctrl.mode === SEARCH_MODE.LAYER) ctrl.searchLayers?.();
    else if (val.length === 0) fetchSuggestions(ctrl, "");
    else if (ctrl.mode === SEARCH_MODE.ADDR) fetchSuggestions(ctrl, val);
  });

  // Watch for collapse state changes (via toggle, Escape, or outside click)
  // to remove the floating history/suggestions panel.
  const collapseObserver = new MutationObserver(() => {
    if (ctrl.ctrl.classList.contains(PANEL_CLASS.COLLAPSED)) {
      if (ctrl.mode === SEARCH_MODE.LAYER) suspendLayerMode(ctrl);
      removePanel(ctrl);
    }
  });
  collapseObserver.observe(ctrl.ctrl, { attributes: true, attributeFilter: ["class"] });

  ctrl.repositionHandler = () => positionPanel(ctrl);
  const leafletContainer = document.querySelector(".leaflet-container");
  ctrl.scrollTargets = leafletContainer ? [window, leafletContainer] : [window];
  ctrl.scrollTargets.forEach(t =>
    ctrl.on(t, "scroll", ctrl.repositionHandler, { capture: true }),
  );
  ctrl.on(window, "resize", ctrl.repositionHandler);

  return () => {
    collapseObserver.disconnect();
    ensureInteraction(map).unregister(ctrl.config.name);
  };
};

/**
 * Parse URL parameters to initialize search state.
 */
const initFromUrl = (ctrl: InteractionCtrl): void => {
  try {
    const params = new URLSearchParams(window.location.search);
    const modeParam = params.get("mode");
    if (modeParam === SEARCH_MODE.LAYER) {
      ctrl.setMode(SEARCH_MODE.LAYER);
      return;
    }

    const q = params.get(PARAM.Q);
    const latParam = params.get(PARAM.LAT);
    const lngParam = params.get(PARAM.LNG);

    if (q) {
      const parts = q
        .replace(/\uff0c/g, ",")
        .replace(/\s+/g, "")
        .split(",")
        .map(Number);
      if (parts.length >= 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
        ctrl.setMode(SEARCH_MODE.COORD);
        searchCoord(ctrl, q);
      } else {
        ctrl.setMode(SEARCH_MODE.ADDR);
        ctrl.inp.value = q;
        searchAddress(ctrl, q);
      }
    } else if (latParam && lngParam) {
      const lng = parseFloat(lngParam);
      const lat = parseFloat(latParam);
      if (!isNaN(lng) && !isNaN(lat)) {
        ctrl.setMode(SEARCH_MODE.COORD);
        searchCoord(ctrl, `${lng},${lat}`);
      }
    }
  } catch {
    // Silently ignore URL parsing errors
  }
};

export { bindEvents, initFromUrl };
