// test/js/control/SearchControl/interaction.layer — LAYER-mode input and
// keyboard wiring stays local and dispatches the reveal payload on Enter.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureModes } from "#core/lifecycle/index.js";
import { dom } from "#foliplus/platform/dom.js";
import { createTimers } from "#platform/timer.js";
import { SEARCH_MODE } from "#control/SearchControl/const.js";
import { bindEvents } from "#control/SearchControl/interaction.js";

const makeCtrl = (): any => {
  const ctrlDiv = document.createElement("div");
  ctrlDiv.className = "foliplus-search foliplus-is-expanded";
  const inp = document.createElement("input");
  const ac = new AbortController();
  const cleanup: Array<() => void> = [];
  const dispatch = vi.fn(() => true);
  const api = {
    isLayerControl: true,
    view: () => ({ rows: [], version: 0 }),
    getLayer: (id: any) => ({
      id,
      name: id,
      role: "overlay",
      parentKey: null,
      path: [],
    }),
    intentVisible: () => false,
    dispatch,
    setVisible: vi.fn(() => true),
  };
  map.foliplus = {
    ...(map.foliplus ?? {}),
    LayerAPI: api,
    hint: { set: vi.fn(), clear: vi.fn() },
  };
  return {
    config: { name: "SearchControl", locale_code: "en", zoom: 16 },
    T: (key: any) => `T:${key}`,
    _: (key: any) => key,
    log: { msg: (m: any) => m, warn: vi.fn(), error: vi.fn() },
    _map: window.map,
    ctrl: ctrlDiv,
    toggleBtn: document.createElement("button"),
    clearBtn: document.createElement("button"),
    inp,
    mode: SEARCH_MODE.LAYER,
    marker: null,
    delIcon: null,
    debouncedFetch: Object.assign(vi.fn(), { cancel: vi.fn() }),
    panelWrap: null,
    timers: createTimers(),
    selectedIdx: -1,
    currentItems: [],
    cachedSuggestions: new Map(),
    searchHistory: [],
    searchLayers: vi.fn(),
    layerSeq: 0,
    setMode: vi.fn(),
    get signal() {
      return ac.signal;
    },
    on(target: any, type: any, fn: any, options: any) {
      target.addEventListener(type, fn, { ...options, signal: ac.signal });
      return () => target.removeEventListener(type, fn, options?.capture ?? false);
    },
    effect(setup: any) {
      const r = setup();
      if (typeof r === "function") cleanup.push(r);
    },
    dispatch,
  };
};

beforeEach(() => {
  window.L.DomEvent.on = vi.fn((el, event, fn) => el.addEventListener(event, fn));
  window.L.DomEvent.off = vi.fn((el, event, fn) => el.removeEventListener(event, fn));
  window.L.DomEvent.stop = vi.fn();
});
afterEach(() => {
  Reflect.deleteProperty(globalThis, "fetch");
  document.body.innerHTML = "";
  const modes = ensureModes(window.map);
  for (const comp of ["MeasureControl", "ExportControl", "LayerControl"]) {
    if (modes.getMode(comp)) modes.setMode(comp, null);
  }
});

describe("LAYER mode interaction", () => {
  it("keeps input local: no geocode fetch, one debounce, layer placeholder", () => {
    globalThis.fetch = vi.fn();
    const ctrl = makeCtrl();
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(new Event("input", { bubbles: true }));
    expect(ctrl.debouncedFetch.cancel).toHaveBeenCalledTimes(1);
    expect(ctrl.searchLayers).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(ctrl.inp.placeholder).toBe("T:layer_placeholder");
  });

  it("ArrowDown then Enter reveals the highlighted layer with the payload", () => {
    globalThis.fetch = vi.fn();
    const ctrl = makeCtrl();
    ctrl.panelWrap = dom.el("div");
    const mk = (id: any, text: any) =>
      dom.el(
        "div",
        { class: "foliplus-search-result-item", "data-query": id },
        dom.el("span", { class: "foliplus-search-result-text" }, text),
      );
    ctrl.panelWrap.append(mk("a", "Alpha"), mk("b", "Beta"));
    ctrl.currentItems = [
      { id: "a", source: "layer", primaryText: "Alpha", onClick: () => false },
      { id: "b", source: "layer", primaryText: "Beta", onClick: () => false },
    ];
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(ctrl.selectedIdx).toBe(0);
    expect(ctrl.dispatch).toHaveBeenCalledWith({
      kind: "visibility",
      id: "a",
      visible: true,
      uiIntent: "reveal",
      source: "search",
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("arrow keys keep the user's query instead of copying the item id", () => {
    const ctrl = makeCtrl();
    ctrl.inp.value = "Bridge";
    ctrl.panelWrap = dom.el("div");
    ctrl.panelWrap.append(
      dom.el("div", { class: "foliplus-search-result-item", "data-query": "a" }),
    );
    ctrl.currentItems = [
      { id: "a", source: "layer", primaryText: "Alpha", onClick: () => false },
    ];
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(ctrl.selectedIdx).toBe(0);
    expect(ctrl.inp.value).toBe("Bridge");
  });
});
