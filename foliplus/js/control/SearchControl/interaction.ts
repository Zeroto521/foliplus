// control/SearchControl/interaction — search panel interactions
// SearchControl event binding — standalone functions called with `this` as ctrl.
import { CLASSES, MODE, PARAM } from "./const.js";
import {
  REQUEST_PATH,
  fetchSuggestions,
  positionPanel,
  removeMarkerLayers,
  removePanel,
  retireRequest,
  searchAddress,
  searchCoord,
} from "./logic/index.js";
import type { SearchControl } from "./type.js";
import { ensureInteraction } from "#core/interaction/index.js";
import { type ControlEnv, guardBlocked } from "#core/lifecycle/index.js";
import type { ConfigSearch } from "#foliplus/config-schema.js";
import {
  LIST_CURSOR_MODE,
  ListCursor,
  PANEL_CLASS,
  bindFoldToggle,
  setPanelExpanded,
} from "#ui/index.js";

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
    mode: LIST_CURSOR_MODE.ACTIVE_DESCENDANT,
    input: ctrl.inp,
    // Rows already carry the option contract from renderResults
    // (ui/optionRow): the cursor only paints focus + aria-activedescendant.
    paintOptionContract: false,
    onMove: (i, el) => {
      ctrl.selectedIdx = i;
      if (el) ctrl.inp.value = resultItemValue(el);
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
 * Returns a cleanup closure for resources not tracked by `on`
 * (`interaction.register`). DOM listeners — including input / focus /
 * scroll / resize — go through `ctrl.on(...)` so the shared lifecycle
 * signal owns their teardown.
 */
const bindEvents = (ctrl: InteractionCtrl): (() => void) | void => {
  bindFoldToggle({
    container: ctrl.ctrl,
    toggleBtn: ctrl.toggleBtn,
    onExpand: () => {
      ctrl.foldGroupOpen?.();
      ctrl.inp.focus();
    },
    onCollapse: () => {
      map.foliplus!.hint.clear(ctrl.config.name);
      removePanel(ctrl);
    },
  });

  // listener-exempt: clear button handler; control-DOM, removed with the control
  ctrl.clearBtn.onclick = () => {
    ctrl.inp.value = "";
    removeMarkerLayers(ctrl);
    // Clearing abandons the input the in-flight reads were for — same
    // retirement as a mode switch, so a late result cannot resurrect them.
    retireRequest(ctrl, REQUEST_PATH.address);
    retireRequest(ctrl, REQUEST_PATH.reverse);
    ctrl.inp.focus();
  };

  ctrl.on(ctrl.inp, "input", () => {
    ctrl.inp.placeholder =
      ctrl.mode === MODE.COORD
        ? ctrl.translate("coord_placeholder")
        : ctrl.translate("addr_placeholder");

    if (ctrl.inp.value.trim().length === 0) {
      // Input cleared — show history immediately
      ctrl.debouncedFetch.cancel();
      fetchSuggestions(ctrl, "");
    } else if (ctrl.mode === MODE.ADDR) {
      ctrl.debouncedFetch();
    } else {
      ctrl.debouncedFetch.cancel();
      removePanel(ctrl);
    }
  });

  const interaction = ensureInteraction(map);
  // One registration per mounted instance: the cleanup below must remove only
  // these shortcuts, never a second SearchControl's.
  const unregisterInteraction = interaction.register(ctrl.config.name, [
    {
      key: "Escape",
      element: ctrl.inp,
      handler: () => {
        if (ctrl.panelWrap) {
          removePanel(ctrl);
          return;
        }
        // The one fold-state writer: its collapse hook clears the hint and
        // the floating panel, and it keeps class + z-index + hooks in step.
        setPanelExpanded(ctrl.ctrl, false);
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
        if (guardBlocked(map, ctrl.config.name, ctrl.translate("blocked"))) return;
        removePanel(ctrl);
        ctrl.mode === MODE.COORD ? searchCoord(ctrl, raw) : searchAddress(ctrl, raw);
      },
    },
  ]);

  ctrl.on(ctrl.inp, "focus", () => {
    const query = ctrl.inp.value.trim();
    // Empty input — show search history for current mode;
    // non-empty — fetch suggestions (addr mode only)
    if (query.length === 0) fetchSuggestions(ctrl, "");
    else if (ctrl.mode === MODE.ADDR) fetchSuggestions(ctrl, query);
  });

  ctrl.repositionHandler = () => positionPanel(ctrl);
  const leafletContainer = document.querySelector(".leaflet-container");
  ctrl.scrollTargets = leafletContainer ? [window, leafletContainer] : [window];
  ctrl.scrollTargets.forEach(t =>
    ctrl.on(t, "scroll", ctrl.repositionHandler, { capture: true }),
  );
  ctrl.on(window, "resize", ctrl.repositionHandler);

  return () => {
    unregisterInteraction();
  };
};

/**
 * Parse URL parameters to initialize search state.
 */
const initFromUrl = (ctrl: InteractionCtrl): void => {
  try {
    const params = new URLSearchParams(window.location.search);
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
        ctrl.setMode(MODE.COORD);
        searchCoord(ctrl, q);
      } else {
        ctrl.setMode(MODE.ADDR);
        ctrl.inp.value = q;
        searchAddress(ctrl, q);
      }
    } else if (latParam && lngParam) {
      const lng = parseFloat(lngParam);
      const lat = parseFloat(latParam);
      if (!isNaN(lng) && !isNaN(lat)) {
        ctrl.setMode(MODE.COORD);
        searchCoord(ctrl, `${lng},${lat}`);
      }
    }
  } catch {
    // Silently ignore URL parsing errors
  }
};

export { bindEvents, initFromUrl };
