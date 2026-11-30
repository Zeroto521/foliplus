import { AUTOCOMPLETE, CLASSES, LAYER, MODE } from "./const.js";
import * as SVGs from "./icon.js";
import { bindEvents, initFromUrl } from "./interaction.js";
import {
  destroyControl,
  initDebouncedFetch,
  loadHistory,
  releaseMarkerLayers,
  removePanel,
  renderResults,
} from "./logic/index.js";
import {
  buildLayerIndex,
  clearRevealHighlight,
  layerResultItems,
  rankLayers,
  subscribeLayerView,
} from "./logic/layer.js";
import type { ResultItem, SearchHistoryEntry, SearchType } from "./type.js";
import type { SuggestItem } from "#core/geocode/index.js";
import type { LayerView } from "#core/layer/index.js";
import { isolatePanelElement, panelOverlayFor } from "#core/leaflet/index.js";
import { defineControl } from "#core/lifecycle/index.js";
import { ensureMapFoliplus } from "#core/mapApi.js";
import { ensureHint } from "#core/overlay/index.js";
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

class SearchControl extends defineControl<unknown, ConfigSearch>({
  config: CONFIG as ConfigSearch,
  expectedIdentity: { version: __FOLIPLUS_VERSION__, schema: __FOLIPLUS_SCHEMA__ },
  icon: SVGs.ICON_SEARCH,
  setup: () => ensureHint(map),
}) {
  declare container: HTMLElement;
  declare ctrl: HTMLElement;
  declare toggleBtn: HTMLElement;
  declare toolBar: HTMLElement;
  declare modeBtn: HTMLElement;
  declare modeBtns: Record<SearchType, HTMLElement>;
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
  declare disposed: boolean;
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
  declare layerSeq: number;
  declare layerUnsubscribe: (() => void) | null;
  declare announce: (message: string) => void;
  /** Belt: open this panel closes the open siblings of its exclusive group. */
  declare foldGroupOpen: () => void;

  buildDOM() {
    this.createDOM();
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
      exclusiveGroup: "map:panel",
      pressPriority: 400,
      panels: () => (this.panelWrap ? [this.panelWrap] : []),
      canClose: () => this.config.collapse_on_outside !== false,
    });
    this.effect(() => fold.detach);
    this.foldGroupOpen = fold.groupOpen;
    return this.container;
  }

  destroy() {
    destroyControl(this);
  }

  createDOM() {
    const { container, ctrl, toolBar, toggleBtn } = createFoldControl({
      cssClass: CLASSES.MAP_SEARCH,
      isolate: isolatePanelElement,
      toggleTitle: this.T("btn_title"),
      toggleSvg: SVGs.ICON_SEARCH,
      position: this.config.position,
    });
    ctrl.id = `${this.config.name}_${this.config.position}_ctrl`;
    this.container = container;
    this.ctrl = ctrl;
    this.toggleBtn = toggleBtn;
    this.toolBar = toolBar;

    const modeGroup = dom.el("div", {
      class: CLASSES.MODE_GROUP,
      role: "group",
      "aria-label": this.T("mode_group"),
      parent: toolBar,
    });
    // Three independent buttons, not a cycling toggle: each mode is one Tab
    // step and exposes its own aria-pressed state.
    const modeBtns = {
      [MODE.COORD]: createIconButton({
        class: CLASSES.SEARCH_MODE_BTN,
        title: this.T("mode_coord"),
        svg: Icons.ICON_GLOBE,
        parent: modeGroup,
      }),
      [MODE.ADDR]: createIconButton({
        class: CLASSES.SEARCH_MODE_BTN,
        title: this.T("mode_addr"),
        svg: Icons.ICON_LOCATION_PIN,
        parent: modeGroup,
      }),
      [MODE.LAYER]: createIconButton({
        class: CLASSES.SEARCH_MODE_BTN,
        title: this.T("mode_layer"),
        svg: Icons.ICON_INFO,
        parent: modeGroup,
      }),
    } as Record<SearchType, HTMLElement>;
    const modeBtn = modeBtns[MODE.COORD];
    const inp = dom.el("input", {
      type: "text",
      class: FORM_CLASS.INPUT,
      placeholder: this.T("coord_placeholder"),
    }) as HTMLInputElement;
    const clearBtn = closeButton({
      title: this.T("clear_title"),
      iconSvg: Icons.ICON_CLOSE,
      className: PANEL_CLASS.CTRL_BTN,
    });
    this.modeBtn = modeBtn;
    this.modeBtns = modeBtns;
    this.inp = inp;
    this.clearBtn = clearBtn;

    dom.el("div", { class: CLASSES.CLEAR, parent: toolBar }, inp, clearBtn);
  }

  initState() {
    this.marker = null;
    this.delIcon = null;
    this.ownedLayers = new Set();
    this.disposed = false;
    this.addrSeq = 0;
    this.reverseSeq = 0;
    // Register this control's provider as the map default so indirect
    // geocoding (foliplus.geocode / reverseGeocode without an explicit spec)
    // follows the same provider — cache keys and rate limits stay consistent.
    // Route through the shared seed so the namespace's typing stays sound.
    const api = ensureMapFoliplus(this._map);
    api.geocodeProvider = this.config.provider;
    this.mode =
      this.config.mode === MODE.COORD ||
      this.config.mode === MODE.ADDR ||
      this.config.mode === MODE.LAYER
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
    this.layerSeq = 0;
    this.layerUnsubscribe = null;
    const live = dom.el("div", {
      class: CLASSES.LIVE_REGION,
      "aria-live": "polite",
    });
    this.announce = (message: string) => {
      live.textContent = message;
    };
    this.toolBar.appendChild(live);

    this.setMode(this.mode);
    // listener-exempt: three segmented mode buttons; detached in destroy
    for (const [key, btn] of Object.entries(this.modeBtns)) {
      btn.onclick = (event: MouseEvent) => {
        event.stopPropagation();
        this.setMode(key as SearchType);
      };
    }
  }

  setMode(newMode: SearchType) {
    this.mode = newMode;
    // A mode switch is a hard boundary: drop the previous mode's async and
    // UI-only state before arming the next one.
    this.debouncedFetch?.cancel();
    this.timers.clear("layer-search");
    clearRevealHighlight(this);
    this.layerUnsubscribe?.();
    this.layerUnsubscribe = null;
    if (newMode === MODE.LAYER) {
      this.inp.placeholder = this.T("layer_placeholder");
    } else {
      this.inp.placeholder =
        newMode === MODE.COORD
          ? this.T("coord_placeholder")
          : this.T("addr_placeholder");
    }
    for (const [key, btn] of Object.entries(this.modeBtns)) {
      btn.setAttribute("aria-pressed", String(key === newMode));
    }
    this.inp.value = "";
    releaseMarkerLayers(this);
    if (this.suggestAbortController) this.suggestAbortController.abort();
    this._map.foliplus!.hint.clear(this.config.name);
    removePanel(this);
    if (newMode === MODE.LAYER) this.armLayerMode();
    this.inp.focus();
  }

  /** Rebuild the local index from the current public view. Every call carries
   *  a monotonic seq; a late call with a stale seq drops its results. */
  rebuildLayerResults(seq: number): void {
    if (this.mode !== MODE.LAYER || seq < this.layerSeq) return;
    this.layerSeq = seq;
    const api = this._map.foliplus?.LayerAPI;
    if (!api?.view || !api.intentVisible || !api.dispatch) {
      this._map.foliplus!.hint.set(this.config.name, "", this.T("layer_need_control"), {
        duration: 4000,
      });
      removePanel(this);
      return;
    }
    const view: LayerView = api.view();
    const matches = rankLayers(buildLayerIndex(view), this.inp.value.trim());
    const items = layerResultItems(this, matches);
    if (items.length === 0) {
      if (this.inp.value.trim().length === 0) {
        this._map.foliplus!.hint.set(this.config.name, "", this.T("layer_empty"), {
          duration: 4000,
        });
      }
      this._map.foliplus!.hint.set(this.config.name, "", this.T("layer_no_match"), {
        duration: 4000,
      });
      removePanel(this);
      this.announce?.(this.T("layer_no_match"));
      return;
    }
    renderResults(this, items);
    this.announce?.(`${items.length} ${this.T("layer_match_count")}`);
    if (view.rows.length > items.length) {
      this._map.foliplus!.hint.set(this.config.name, "", this.T("layer_more"), {
        duration: 4000,
      });
    }
  }

  /** Subscribe once; every view change rebuilds from the new public view. */
  armLayerMode(): void {
    const api = this._map.foliplus?.LayerAPI;
    if (!api?.view) {
      this._map.foliplus!.hint.set(this.config.name, "", this.T("layer_need_control"), {
        duration: 4000,
      });
      return;
    }
    this.layerUnsubscribe = subscribeLayerView(this, seq =>
      this.rebuildLayerResults(seq),
    );
    this.layerSeq = 0;
    this.rebuildLayerResults(0);
  }

  /** 100 ms local debounce: no network, no suggestSeq, no AbortController. */
  searchLayers(): void {
    this.timers.timeout(
      "layer-search",
      () => {
        this.rebuildLayerResults(this.layerSeq + 1);
      },
      LAYER.DEBOUNCE_MS,
    );
  }
}

new SearchControl({ position: CONFIG.position }).addTo(map);
