import { AUTOCOMPLETE, CLASSES, IDENTITY, MODE } from "./const.js";
import * as SVGs from "./icon.js";
import { bindEvents, initFromUrl } from "./interaction.js";
import {
  REQUEST_PATH,
  destroyControl,
  initDebouncedFetch,
  loadHistory,
  removeMarkerLayers,
  removePanel,
  retireRequest,
} from "./logic/index.js";
import type { ResultItem, SearchHistoryEntry, SearchType } from "./type.js";
import { coreOwnerNamespace } from "#core/controlIdentity.js";
import type { SuggestItem } from "#core/geocode/index.js";
import { isolatePanelElement, panelOverlayFor } from "#core/leaflet/index.js";
import { defineControl } from "#core/lifecycle/index.js";
import { mountMapApi } from "#core/mapApi.js";
import { OVERLAY_EXCLUSIVE_GROUP, ensureHint } from "#core/overlay/index.js";
import type { ConfigSearch } from "#foliplus/config-schema.js";
import { Cache } from "#platform/cache.js";
import type { Debounced } from "#platform/debounce.js";
import { createIconButton, dom } from "#platform/dom.js";
import type { Floating } from "#platform/floating.js";
import * as Icons from "#platform/icon.js";
import { createTimers } from "#platform/timer.js";
import type { Timers } from "#platform/type.js";
import {
  FORM_CLASS,
  PANEL_CLASS,
  bindFoldOverlay,
  closeButton,
  createFoldControl,
} from "#ui/index.js";

class SearchControl extends defineControl<never, ConfigSearch>({
  config: CONFIG as ConfigSearch,
  ...coreOwnerNamespace(IDENTITY.namespace),
  expectedIdentity: { version: __FOLIPLUS_VERSION__, schema: __FOLIPLUS_SCHEMA__ },
  icon: SVGs.ICON_SEARCH,
  setup: () => ensureHint(map),
}) {
  declare container: HTMLElement;
  declare ctrl: HTMLElement;
  declare toggleBtn: HTMLElement;
  declare toolBar: HTMLElement;
  declare modeBtn: HTMLElement;
  declare inp: HTMLInputElement;
  declare clearBtn: HTMLElement;
  declare debouncedFetch: Debounced;
  declare cachedSuggestions: Cache<string, SuggestItem[]>;
  declare searchHistory: SearchHistoryEntry[];
  declare scrollTargets: Array<Element | Window>;
  declare repositionHandler: () => void;
  declare suggestAbortController: AbortController | null;
  declare marker: L.Marker | null;
  declare delIcon: L.Marker | null;
  declare ownedLayers: Set<L.Layer>;
  declare addrSeq: number;
  declare reverseSeq: number;
  declare isDisposed: boolean;
  declare mode: SearchType;
  declare panelWrap: HTMLElement | null;
  declare panelFloating: Floating | null;
  declare selectedIdx: number;
  declare lastSuggestFetch: number;
  /** The control's timer owner: the throttled suggestion retry is named here
   *  and released by the control's teardown. */
  declare timers: Timers;
  declare suggestSeq: number;
  declare currentItems: ResultItem[];
  /** Belt: open this panel closes the open siblings of its exclusive group. */
  declare foldGroupOpen: () => void;

  buildDom() {
    this.createDom();
    this.initState();
    initDebouncedFetch(this);
    this.effect(() => bindEvents(this));
    initFromUrl(this);
    // The registry owns outside-press dismissal; registering the fold panel
    // makes it exclusive against the other map surfaces. The floating results
    // panel belongs to the surface too, so a press on a result row is
    // "inside" and does not collapse the fold out from under the user.
    const fold = bindFoldOverlay({
      overlay: panelOverlayFor(this._map),
      container: this.ctrl,
      id: "search.panel",
      exclusiveGroup: OVERLAY_EXCLUSIVE_GROUP.MAP_PANEL,
      panels: () => (this.panelWrap ? [this.panelWrap] : []),
      canClose: () => this.config.isCollapsedOnOutside !== false,
    });
    this.effect(() => fold.detach);
    this.foldGroupOpen = fold.groupOpen;
    return this.container;
  }

  destroy() {
    destroyControl(this);
  }

  createDom() {
    const { container, ctrl, toolBar, toggleBtn } = createFoldControl({
      cssClass: CLASSES.MAP_SEARCH,
      isolate: isolatePanelElement,
      toggleTitle: this.translate("btn_title"),
      toggleSvg: SVGs.ICON_SEARCH,
      position: this.config.position,
      initialOpen: this.config.isPanelOpen,
    });
    ctrl.id = `${this.config.name}_${this.config.position}_ctrl`;
    this.container = container;
    this.ctrl = ctrl;
    this.toggleBtn = toggleBtn;
    this.toolBar = toolBar;

    const modeBtn = createIconButton({
      class: CLASSES.SEARCH_MODE_BTN,
      title: this.translate("mode_coord"),
      svg: Icons.ICON_GLOBE,
      parent: toolBar,
    });
    const inp = dom.el("input", {
      type: "text",
      class: FORM_CLASS.INPUT,
      placeholder: this.translate("coord_placeholder"),
    }) as HTMLInputElement;
    const clearBtn = closeButton({
      title: this.translate("clear_title"),
      iconSvg: Icons.ICON_CLOSE,
      className: PANEL_CLASS.CTRL_BTN,
    });
    this.modeBtn = modeBtn;
    this.inp = inp;
    this.clearBtn = clearBtn;

    dom.el("div", { class: CLASSES.CLEAR, parent: toolBar }, inp, clearBtn);
  }

  initState() {
    this.marker = null;
    this.delIcon = null;
    this.ownedLayers = new Set();
    this.isDisposed = false;
    this.addrSeq = 0;
    this.reverseSeq = 0;
    // Register this control's provider as the map default so indirect
    // geocoding (foliplus.geocode / reverseGeocode without an explicit spec)
    // follows the same provider — cache keys and rate limits stay consistent.
    // Route through the shared seed so the namespace's typing stays sound.
    mountMapApi(this._map, "geocodeProvider", this.config.provider);
    this.mode =
      this.config.mode === MODE.COORD || this.config.mode === MODE.ADDR
        ? this.config.mode
        : MODE.COORD;
    this.panelWrap = null;
    this.panelFloating = null;
    this.selectedIdx = -1;
    this.lastSuggestFetch = 0;
    this.timers = createTimers();
    this.cachedSuggestions = new Cache<string, SuggestItem[]>(
      AUTOCOMPLETE.CACHE_MAX,
      AUTOCOMPLETE.CACHE_TTL_MS,
    );
    this.searchHistory = loadHistory(this);
    this.suggestAbortController = null;
    this.suggestSeq = 0;
    this.currentItems = [];

    this.setMode(this.mode);
    // listener-exempt: mode button handler; explicitly detached in the destroy detach-mode-btn step
    this.modeBtn.onclick = (event: MouseEvent) => {
      event.stopPropagation();
      this.setMode(this.mode === MODE.COORD ? MODE.ADDR : MODE.COORD);
    };
  }

  setMode(newMode: SearchType) {
    this.mode = newMode;
    if (this.mode === MODE.COORD) {
      // dom-exempt: static icon SVG literal, no assembled attributes
      this.modeBtn.innerHTML = Icons.ICON_GLOBE;
      this.modeBtn.title = this.translate("mode_coord");
      this.inp.placeholder = this.translate("coord_placeholder");
    } else {
      // dom-exempt: static icon SVG literal, no assembled attributes
      this.modeBtn.innerHTML = Icons.ICON_LOCATION_PIN;
      this.modeBtn.title = this.translate("mode_addr");
      this.inp.placeholder = this.translate("addr_placeholder");
    }
    this.inp.value = "";
    removeMarkerLayers(this);
    if (this.suggestAbortController) this.suggestAbortController.abort();
    // The mode switch abandons the input the in-flight address/reverse reads
    // were for: retire their gates so a late result settles inert instead of
    // flying the map to the abandoned query.
    retireRequest(this, REQUEST_PATH.address);
    retireRequest(this, REQUEST_PATH.reverse);
    this._map.foliplus!.hint.clear(this.config.name);
    removePanel(this);
    this.inp.focus();
  }
}

new SearchControl({ position: CONFIG.position }).addTo(map);
