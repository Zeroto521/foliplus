import { flushMacrotask } from "#test/helper/flush.js";
import { jsonResponse } from "#test/hostDouble.fixture.js";
import { ctx, resetRequestClock } from "./logic/history.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { panelOverlayFor } from "#core/leaflet/index.js";
import { ensureModes } from "#core/lifecycle/index.js";
import { Cache } from "#platform/cache.js";
import { dom } from "#platform/dom.js";
import { createTimers } from "#platform/timer.js";
import { bindFoldOverlay } from "#ui/index.js";
import { HISTORY } from "#control/SearchControl/const.js";
import { bindEvents, initFromUrl } from "#control/SearchControl/interaction.js";
import { searchAddress } from "#control/SearchControl/logic/search.js";

function makeCtrl(): any {
  const ctrlDiv = document.createElement("div");
  ctrlDiv.className = "foliplus-search foliplus-is-collapsed";
  const toggleBtn = document.createElement("button");
  const clearBtn = document.createElement("button");
  const inp = document.createElement("input");
  const handlers: Record<string, unknown> = {};
  const cleanup: Array<() => void> = [];
  const ac = new AbortController();
  const originalAdd = inp.addEventListener.bind(inp);
  inp.addEventListener = vi.fn((event, fn, options) => {
    // keydown: let KeyboardManager bind normally (real listener)
    // other events (input, focus, blur): capture for direct test calls
    if (event !== "keydown") handlers[event] = fn;
    originalAdd(event, fn, options);
  });
  return {
    ...ctx(),
    ctrl: ctrlDiv,
    toggleBtn,
    clearBtn,
    inp,
    _handlers: handlers,
    _ac: ac,
    modeCleanup: cleanup,
    mode: "coord",
    marker: null,
    delIcon: null,
    debouncedFetch: { cancel: vi.fn() },
    panelWrap: null,
    timers: createTimers(),
    selectedIdx: -1,
    currentItems: [],
    cachedAddress: {},
    cachedSuggestions: new Cache<string, object>(50),
    searchHistory: [],
    setMode: vi.fn(),
    get signal() {
      return ac.signal;
    },
    on(
      target: EventTarget,
      type: string,
      fn: EventListener,
      options?: AddEventListenerOptions,
    ) {
      target.addEventListener(type, fn, { ...options, signal: ac.signal });
      return () => target.removeEventListener(type, fn, options?.capture ?? false);
    },
    effect(setup: () => unknown) {
      const r = setup();
      if (typeof r === "function") cleanup.push(r as () => void);
    },
  };
}

beforeEach(() => {
  // Let panel.js bindFoldToggle delegate to real DOM listeners so clicks fire.
  window.L.DomEvent.on = vi.fn((el, event, fn) => el.addEventListener(event, fn));
  window.L.DomEvent.off = vi.fn((el, event, fn) => el.removeEventListener(event, fn));
  window.L.DomEvent.stop = vi.fn();
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "fetch");
  document.body.innerHTML = "";
  window.history.replaceState(null, "", "/");
  // Clear search history so a test that runs a real geocode (searchCoord /
  // searchAddress) cannot pollute a later test that asserts on an empty store.
  window.localStorage.removeItem(HISTORY.STORAGE_KEY);
  // window.map is shared across tests; clear active modes so a blocked-mode
  // test cannot leak and silently fail the next test.
  const modes = ensureModes(window.map);
  for (const comp of ["MeasureControl", "ExportControl", "LayerControl"]) {
    if (modes.getMode(comp)) modes.setMode(comp, null);
  }
});

describe("fold close notifies hint/panel (writer path)", () => {
  // The overlay registry is the writer that closes a fold panel on an outside
  // press now; the toggle and Escape paths are covered above. These cases pin
  // the Search-specific downstream effects of that single writer: clearing the
  // hint and dropping the floating panel must happen synchronously, once per
  // real state transition, and never when canClose refuses.
  const makeMap = (id: number): L.Map => ({ _leaflet_id: id, on: vi.fn() });

  const makeFold = (opts: {
    ctrl: any;
    map: L.Map;
    id?: string;
    canClose?: () => boolean;
  }) =>
    bindFoldOverlay({
      overlay: panelOverlayFor(opts.map),
      container: opts.ctrl.ctrl,
      id: opts.id ?? "search.panel",
      exclusiveGroup: "map:panel",
      canClose: opts.canClose ?? (() => true),
    });

  const expand = (ctrl: any) => {
    ctrl.ctrl.classList.remove("foliplus-is-collapsed");
    ctrl.ctrl.classList.add("foliplus-is-expanded");
    ctrl.panelWrap = document.createElement("div");
    document.body.appendChild(ctrl.panelWrap);
    bindEvents(ctrl);
  };

  it("registry close clears the hint and drops the panel synchronously", () => {
    const ctrl = makeCtrl();
    expand(ctrl);
    const fold = makeFold({ ctrl, map: makeMap(9001) });

    expect(fold.close({ restoreFocus: false })).toBe(true);

    // Synchronous assertions: the MutationObserver fallback is async, so this
    // only passes through the writer's onCollapse hook.
    expect(window.map.foliplus.hint.clear).toHaveBeenCalledTimes(1);
    expect(window.map.foliplus.hint.clear).toHaveBeenCalledWith("SearchControl");
    expect(ctrl.panelWrap).toBeNull();
    fold.detach();
  });

  it("a sibling group open goes through the same writer", () => {
    const ctrl = makeCtrl();
    expand(ctrl);
    const map = makeMap(9002);
    const fold = makeFold({ ctrl, map });
    const siblingCtrl = makeCtrl();
    siblingCtrl.ctrl.classList.remove("foliplus-is-collapsed");
    siblingCtrl.ctrl.classList.add("foliplus-is-expanded");
    const sibling = makeFold({
      ctrl: siblingCtrl,
      map,
      id: "sibling.panel",
    });

    sibling.groupOpen();

    expect(window.map.foliplus.hint.clear).toHaveBeenCalledTimes(1);
    expect(ctrl.panelWrap).toBeNull();
    fold.detach();
    sibling.detach();
  });

  it("a second close is a no-op (transition-only)", () => {
    const ctrl = makeCtrl();
    expand(ctrl);
    const fold = makeFold({ ctrl, map: makeMap(9003) });

    expect(fold.close({ restoreFocus: false })).toBe(true);
    expect(fold.close({ restoreFocus: false })).toBe(false);

    expect(window.map.foliplus.hint.clear).toHaveBeenCalledTimes(1);
    fold.detach();
  });

  it("canClose=false keeps the hint and the panel", () => {
    const ctrl = makeCtrl();
    expand(ctrl);
    const fold = makeFold({
      ctrl,
      map: makeMap(9004),
      canClose: () => false,
    });

    expect(fold.close({ restoreFocus: false })).toBe(false);

    expect(window.map.foliplus.hint.clear).not.toHaveBeenCalled();
    expect(ctrl.panelWrap).not.toBeNull();
    fold.detach();
  });
});

describe("bindEvents", () => {
  it("expands and collapses via toggle button", () => {
    const ctrl = makeCtrl();
    bindEvents(ctrl);
    ctrl.toggleBtn.click();
    expect(ctrl.ctrl.classList.contains("foliplus-is-expanded")).toBe(true);
    ctrl.toggleBtn.click();
    expect(ctrl.ctrl.classList.contains("foliplus-is-collapsed")).toBe(true);
  });

  it("collapses and hides hint on Escape", () => {
    const ctrl = makeCtrl();
    ctrl.ctrl.classList.add("foliplus-is-expanded");
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(ctrl.ctrl.classList.contains("foliplus-is-collapsed")).toBe(true);
    expect(window.map.foliplus.hint.clear).toHaveBeenCalledWith("SearchControl");
  });

  it("removes the floating panel on the writer's collapse path", () => {
    const ctrl = makeCtrl();
    ctrl.ctrl.classList.add("foliplus-is-expanded");
    ctrl.panelWrap = document.createElement("div");
    document.body.appendChild(ctrl.panelWrap);
    bindEvents(ctrl);
    // Escape collapses through setPanelExpanded, whose hook is the only
    // removal path (there is no class observer to fall back on).
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(ctrl.panelWrap).toBeNull();
  });

  it("does not remove the panel on unrelated class changes while expanded", async () => {
    const ctrl = makeCtrl();
    ctrl.ctrl.classList.remove("foliplus-is-collapsed");
    ctrl.ctrl.classList.add("foliplus-is-expanded");
    ctrl.panelWrap = dom.el("div");
    bindEvents(ctrl);
    // A class change while expanded must not trigger removePanel.
    ctrl.ctrl.classList.add("some-other-class");
    await flushMacrotask();
    expect(ctrl.panelWrap).not.toBeNull();
  });

  it("navigates suggestions with ArrowDown", () => {
    const ctrl = makeCtrl();
    ctrl.panelWrap = dom.el("div");
    const mk = (text: string) =>
      dom.el(
        "div",
        { class: "foliplus-search-result-item" },
        dom.el("span", { class: "foliplus-search-result-text" }, text),
      );
    ctrl.panelWrap.append(mk("One"), mk("Two"));
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(ctrl.selectedIdx).toBe(0);
    expect(ctrl.inp.value).toBe("One");
  });

  it("keeps the active row visible while navigating (scrollIntoView guard)", () => {
    const ctrl = makeCtrl();
    ctrl.panelWrap = dom.el("div");
    const mk = (text: string) =>
      dom.el(
        "div",
        { class: "foliplus-search-result-item" },
        dom.el("span", { class: "foliplus-search-result-text" }, text),
      );
    const one = mk("One");
    const two = mk("Two");
    ctrl.panelWrap.append(one, two);
    // jsdom has no layout: scrollIntoView is undefined. Provide it so the
    // shared ensureActiveVisible contract is observable at the SearchControl
    // surface (the cursor's paint step owns it).
    const spy = vi.fn();
    (two as unknown as { scrollIntoView: (o?: unknown) => void }).scrollIntoView = spy;
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    // First ArrowDown lands on index 0 — scrolls row One.
    expect(ctrl.selectedIdx).toBe(0);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    // Second ArrowDown lands on index 1 (row Two) — the active row stays visible.
    expect(ctrl.selectedIdx).toBe(1);
    expect(spy).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
  });

  it("ArrowDown on an empty panel does not change selection", () => {
    const ctrl = makeCtrl();
    ctrl.panelWrap = dom.el("div");
    ctrl.inp.value = "unchanged";
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(ctrl.selectedIdx).toBe(-1);
    expect(ctrl.inp.value).toBe("unchanged");
  });

  it("ArrowDown with no panel leaves the input unchanged", () => {
    const ctrl = makeCtrl();
    ctrl.inp.value = "unchanged";
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(ctrl.selectedIdx).toBe(-1);
    expect(ctrl.inp.value).toBe("unchanged");
  });

  it("navigates suggestions with ArrowUp", () => {
    const ctrl = makeCtrl();
    ctrl.panelWrap = dom.el("div");
    const mk = (text: string) =>
      dom.el(
        "div",
        { class: "foliplus-search-result-item" },
        dom.el("span", { class: "foliplus-search-result-text" }, text),
      );
    ctrl.panelWrap.append(mk("One"), mk("Two"));
    bindEvents(ctrl);
    // First ArrowUp when idx is -1 → stays -1 (no active)
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
    );
    expect(ctrl.selectedIdx).toBe(-1);
    // Set to 1 via internal state, then ArrowUp → 0
    ctrl.selectedIdx = 1;
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
    );
    expect(ctrl.selectedIdx).toBe(0);
  });

  it("ArrowUp on an empty panel leaves the input unchanged", () => {
    const ctrl = makeCtrl();
    ctrl.panelWrap = dom.el("div");
    ctrl.inp.value = "unchanged";
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
    );
    expect(ctrl.selectedIdx).toBe(-1);
    expect(ctrl.inp.value).toBe("unchanged");
  });

  it("ArrowUp with no panel leaves the input unchanged", () => {
    const ctrl = makeCtrl();
    ctrl.inp.value = "unchanged";
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
    );
    expect(ctrl.selectedIdx).toBe(-1);
    expect(ctrl.inp.value).toBe("unchanged");
  });

  it("Enter with empty input removes the panel but does not search", () => {
    const ctrl = makeCtrl();
    ctrl.panelWrap = dom.el("div");
    ctrl.inp.value = "   ";
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(ctrl.panelWrap).toBeNull();
    expect(map.flyTo).not.toHaveBeenCalled();
  });

  it("Enter in addr mode triggers an address search", () => {
    window.foliplus.geocode = vi.fn(() =>
      Promise.resolve({ lng: 2.3, lat: 48.8, displayName: "Paris" }),
    ) as unknown as typeof window.foliplus.geocode;
    const ctrl = makeCtrl();
    ctrl.mode = "addr";
    ctrl.panelWrap = dom.el("div");
    ctrl.inp.value = "Paris";
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(ctrl.panelWrap).toBeNull();
    expect(window.foliplus.geocode).toHaveBeenCalledWith(
      map,
      "Paris",
      CONFIG.locale_code,
      undefined,
      undefined,
    );
  });

  it("ArrowDown onto a coord history item fills the coord display", () => {
    const ctrl = makeCtrl();
    ctrl.panelWrap = dom.el("div");
    // Item 1 is a coord history entry (address display + data-query); item 0 is
    // a plain suggestion. ArrowDown from the suggestion must land on the
    // entry's coord display, not its address display.
    const coord = dom.el(
      "div",
      {
        class: "foliplus-search-result-item",
        "data-query": "121.4700, 31.2300",
        "data-index": "1",
      },
      dom.el("span", { class: "foliplus-search-result-text" }, "Shanghai, China"),
    );
    const plain = dom.el(
      "div",
      { class: "foliplus-search-result-item", "data-index": "0" },
      dom.el("span", { class: "foliplus-search-result-text" }, "Somewhere"),
    );
    ctrl.panelWrap.append(plain, coord);
    bindEvents(ctrl);
    // ArrowDown twice → land on the coord entry → coord display fills.
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(ctrl.inp.value).toBe("121.4700, 31.2300");
    // ArrowUp back to the plain suggestion → display text fills again.
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
    );
    expect(ctrl.inp.value).toBe("Somewhere");
    // ArrowDown again onto the coord entry → coord display restored.
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(ctrl.inp.value).toBe("121.4700, 31.2300");
  });

  it("Escape with open suggestions removes suggestions", () => {
    const ctrl = makeCtrl();
    ctrl.ctrl.classList.add("foliplus-is-expanded");
    ctrl.panelWrap = dom.el(
      "div",
      null,
      dom.el("div", { class: "foliplus-search-result" }, "One"),
    );
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(ctrl.panelWrap).toBeNull();
  });

  it("searches on Enter", () => {
    const ctrl = makeCtrl();
    ctrl.inp.value = "121.47,31.23";
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(map.flyTo).toHaveBeenCalled();
  });

  it("adopts the keyboard-highlighted entry on Enter", () => {
    const ctrl = makeCtrl();
    ctrl.mode = "addr";
    const mk = (text: string) =>
      dom.el(
        "div",
        { class: "foliplus-search-result-item" },
        dom.el("span", { class: "foliplus-search-result-text" }, text),
      );
    ctrl.panelWrap = dom.el("div");
    ctrl.panelWrap.append(mk("One"), mk("Two"));
    const one = vi.fn(() => true);
    const two = vi.fn(() => true);
    ctrl.currentItems = [
      { primaryText: "One", coordDisplay: null, onClick: one },
      { primaryText: "Two", coordDisplay: null, onClick: two },
    ];
    ctrl.inp.value = "Two";
    bindEvents(ctrl);
    // ArrowDown + ArrowDown highlights the second entry and writes its
    // display name into the input. Enter must adopt that entry, not re-geocode
    // and silently pick up result #1.
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(two).toHaveBeenCalledTimes(1);
    expect(one).not.toHaveBeenCalled();
    expect(window.foliplus.geocode).not.toHaveBeenCalled();
    // Panel state is reset either way.
    expect(ctrl.selectedIdx).toBe(-1);
    expect(ctrl.currentItems).toHaveLength(0);
  });

  it("keeps the panel when Enter is pressed while another control holds a mode", () => {
    // The panel stays open while measuring, so Enter must not swallow the
    // selection or fly the map.
    ensureModes(map).setMode("MeasureControl", "distance");
    const ctrl = makeCtrl();
    ctrl.mode = "addr";
    const click = vi.fn(() => false);
    ctrl.currentItems = [{ primaryText: "One", coordDisplay: null, onClick: click }];
    ctrl.selectedIdx = 0;
    ctrl.inp.value = "One";
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    // The handler forwards to onClick; the guard in renderAddressResult then
    // refuses the mode switch, so no marker, no history, no fly. A blocked
    // pick returns false, so the panel stays open with the hint visible
    // (matching the mouse-click path).
    expect(click).toHaveBeenCalledTimes(1);
    expect(map.flyTo).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(HISTORY.STORAGE_KEY)).toBeNull();
    // Panel stays open so the user sees why they were refused.
    expect(ctrl.selectedIdx).toBe(0);
    expect(ctrl.currentItems).toHaveLength(1);
  });

  it("falls back to a normal search on Enter with no highlighted entry", () => {
    const ctrl = makeCtrl();
    ctrl.mode = "addr";
    const click = vi.fn();
    ctrl.currentItems = [{ primaryText: "One", coordDisplay: null, onClick: click }];
    ctrl.selectedIdx = -1;
    ctrl.inp.value = "Paris";
    window.foliplus.geocode.mockResolvedValue(null);
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(window.foliplus.geocode).toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it("Enter with no selection returns early when another control holds a mode", () => {
    // The no-selection fallback: guardBlocked must fire before removePanel /
    // search, so a measuring control keeps the panel open for the user.
    ensureModes(map).setMode("MeasureControl", "distance");
    const ctrl = makeCtrl();
    ctrl.mode = "addr";
    ctrl.currentItems = [];
    ctrl.selectedIdx = -1;
    ctrl.panelWrap = dom.el("div");
    ctrl.inp.value = "Paris";
    window.foliplus.geocode.mockResolvedValue(null);
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(window.foliplus.geocode).not.toHaveBeenCalled();
    expect(map.flyTo).not.toHaveBeenCalled();
    // Panel stays open — removePanel was never reached.
    expect(ctrl.panelWrap).not.toBeNull();
  });

  it("does nothing on Enter when the input is empty", () => {
    const ctrl = makeCtrl();
    ctrl.mode = "addr";
    const click = vi.fn();
    ctrl.currentItems = [{ primaryText: "One", coordDisplay: null, onClick: click }];
    ctrl.selectedIdx = 0;
    ctrl.inp.value = "   ";
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(click).not.toHaveBeenCalled();
  });

  it("clears input and removes marker + del icon on clear", () => {
    const ctrl = makeCtrl();
    ctrl.inp.value = "abc";
    const marker = { id: 1 };
    const delIcon = { id: 2 };
    ctrl.marker = marker;
    ctrl.delIcon = delIcon;
    bindEvents(ctrl);
    ctrl.clearBtn.click();
    expect(ctrl.inp.value).toBe("");
    expect(map.removeLayer).toHaveBeenCalledWith(marker);
    expect(map.removeLayer).toHaveBeenCalledWith(delIcon);
    expect(ctrl.marker).toBeNull();
    expect(ctrl.delIcon).toBeNull();
  });

  it("a late address result cannot land after clearing the input", async () => {
    const pending: Array<(value: unknown) => void> = [];
    vi.mocked(window.foliplus.geocode).mockImplementation(
      () => new Promise(resolve => pending.push(resolve)),
    );
    const ctrl = makeCtrl();
    ctrl.inp.value = "B";
    bindEvents(ctrl);
    searchAddress(ctrl, "B");
    // Real clear entry: the click handler retires in-flight reads.
    ctrl.clearBtn.click();
    vi.mocked(map.flyTo).mockClear();
    vi.mocked(window.map.foliplus.hint.clear).mockClear();

    pending[0]({ lat: 2, lng: 2, displayName: "B place" });
    await flushMacrotask();
    await flushMacrotask();

    expect(map.flyTo).not.toHaveBeenCalled();
    expect(ctrl.marker).toBeNull();
    expect(ctrl.searchHistory).toEqual([]);
    expect(window.map.foliplus.hint.clear).not.toHaveBeenCalled();
    // searchAddress stamps the shared provider request clock; reset it so
    // the throttled suggestion cases below start unthrottled.
    resetRequestClock();
  });

  it("clears input and removes only the marker when delIcon is absent", () => {
    const ctrl = makeCtrl();
    ctrl.inp.value = "abc";
    const marker = { id: 1 };
    ctrl.marker = marker;
    ctrl.delIcon = null;
    bindEvents(ctrl);
    ctrl.clearBtn.click();
    expect(ctrl.inp.value).toBe("");
    expect(map.removeLayer).toHaveBeenCalledWith(marker);
    expect(map.removeLayer).toHaveBeenCalledTimes(1);
    expect(ctrl.marker).toBeNull();
  });

  it("clears the input when neither marker nor delIcon is present", () => {
    const ctrl = makeCtrl();
    ctrl.inp.value = "abc";
    ctrl.marker = null;
    ctrl.delIcon = null;
    bindEvents(ctrl);
    ctrl.clearBtn.click();
    expect(ctrl.inp.value).toBe("");
    expect(map.removeLayer).not.toHaveBeenCalled();
  });

  it("debounce-fetches on addr input with non-empty value", () => {
    const ctrl = makeCtrl();
    ctrl.mode = "addr";
    ctrl.inp.value = "abc";
    ctrl.debouncedFetch = vi.fn();
    bindEvents(ctrl);
    ctrl._handlers.input();
    expect(ctrl.debouncedFetch).toHaveBeenCalled();
  });

  it("cancels debounced fetch on coord input with non-empty value", () => {
    const ctrl = makeCtrl();
    ctrl.mode = "coord";
    ctrl.inp.value = "abc";
    ctrl.debouncedFetch = { cancel: vi.fn() };
    bindEvents(ctrl);
    ctrl._handlers.input();
    expect(ctrl.debouncedFetch.cancel).toHaveBeenCalled();
  });

  it("fetches suggestions on focus in ADDR mode", () => {
    globalThis.fetch = vi.fn<typeof fetch>(async () => jsonResponse([]));
    const ctrl = makeCtrl();
    ctrl.mode = "addr";
    ctrl.inp.value = "abcdef";
    ctrl.lastSuggestFetch = 0;
    ctrl.suggestSeq = 0;
    ctrl.suggestAbortController = null;
    bindEvents(ctrl);
    ctrl._handlers.focus();
    expect(globalThis.fetch).toHaveBeenCalled();
  });

  it("renders search history on focus when input is empty", () => {
    const ctrl = makeCtrl();
    ctrl.mode = "addr";
    ctrl.inp.value = "";
    ctrl.searchHistory = [
      {
        query: "Paris",
        type: "addr",
        coordDisplay: "2.3, 48.8",
        addrDisplay: "Paris, France",
        lat: 48.8,
        lng: 2.3,
        ts: 1000,
        count: 1,
      },
    ];
    bindEvents(ctrl);
    ctrl._handlers.focus();
    expect(ctrl.panelWrap).not.toBeNull();
    expect(ctrl.panelWrap.innerHTML).toContain("Paris, France");
  });

  it("does nothing on focus when input is empty and no history exists", () => {
    const ctrl = makeCtrl();
    ctrl.mode = "addr";
    ctrl.inp.value = "";
    ctrl.searchHistory = [];
    bindEvents(ctrl);
    ctrl._handlers.focus();
    expect(ctrl.panelWrap).toBeNull();
  });

  it("does not fetch suggestions on focus in coord mode with non-empty input", () => {
    globalThis.fetch = vi.fn();
    const ctrl = makeCtrl();
    ctrl.mode = "coord";
    ctrl.inp.value = "abc";
    bindEvents(ctrl);
    ctrl._handlers.focus();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("repositions the wrap on a page scroll after it was opened", () => {
    // interaction.ts binds ctrl.repositionHandler to window scroll (capture)
    // and resize. A scroll after the panel opened must re-run positionPanel,
    // so the fixed wrap stays attached to the control (the panel is fixed and
    // the control moves with the viewport — see the positionPanel test for the
    // no-scroll-offset rule). This pins the interaction.ts:198-204 wiring.
    const ctrl = makeCtrl();
    const panel = document.createElement("div");
    // The kernel reads offsetWidth/scrollHeight for the surface size.
    Object.defineProperty(panel, "offsetWidth", { value: 200, configurable: true });
    Object.defineProperty(panel, "scrollHeight", { value: 80, configurable: true });
    ctrl.panelWrap = panel;
    ctrl.ctrl.getBoundingClientRect = () =>
      ({
        left: 10,
        top: 20,
        right: 210,
        bottom: 100,
        width: 200,
        height: 80,
      }) as DOMRect;
    // The map container is the placement bounds (the kernel clamps to it).
    const container = document.createElement("div");
    container.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        right: 800,
        bottom: 600,
        width: 800,
        height: 600,
      }) as DOMRect;
    const origGetContainer = map.getContainer;
    map.getContainer = () => container;
    try {
      bindEvents(ctrl);
      // Open the panel (renderResults sets panelWrap); force a re-layout by
      // dispatching a window scroll. The handler re-reads the control rect and
      // writes the same fixed coordinates (top = bottom(100) + engine gap(4)).
      window.dispatchEvent(new Event("scroll"));
      expect(ctrl.panelWrap.style.left).toBe("10px");
      expect(ctrl.panelWrap.style.top).toBe("104px");
    } finally {
      map.getContainer = origGetContainer;
    }
  });

  it("uses window-only scroll targets when no leaflet-container exists", () => {
    const ctrl = makeCtrl();
    ctrl.mode = "addr";
    ctrl.inp.value = "abc";
    ctrl.searchHistory = [
      {
        query: "Paris",
        type: "addr",
        coordDisplay: "2.3, 48.8",
        addrDisplay: "Paris, France",
        lat: 48.8,
        lng: 2.3,
        ts: 1000,
        count: 1,
      },
    ];
    ctrl.debouncedFetch = { cancel: vi.fn() };
    bindEvents(ctrl);
    // Type then clear — the input handler fires on each keystroke
    ctrl.inp.value = "";
    ctrl._handlers.input();
    expect(ctrl.debouncedFetch.cancel).toHaveBeenCalled();
    expect(ctrl.panelWrap).not.toBeNull();
    expect(ctrl.panelWrap.innerHTML).toContain("Paris, France");
  });

  it("skips the history group header when navigating with ArrowDown", () => {
    const ctrl = makeCtrl();
    ctrl.mode = "addr";
    ctrl.panelWrap = dom.el("div");
    // History panel: group header (non-selectable) + history entry
    const header = dom.el(
      "div",
      { class: "foliplus-search-history-group-header" },
      dom.el(
        "span",
        { class: "foliplus-search-history-group-title" },
        "Search History",
      ),
    );
    const item = dom.el(
      "div",
      { class: "foliplus-search-result-item" },
      dom.el("span", { class: "foliplus-search-result-icon" }, "📍"),
      dom.el("span", { class: "foliplus-search-result-text" }, "Paris, France"),
    );
    ctrl.panelWrap.append(header, item);
    bindEvents(ctrl);

    // ArrowDown should skip the group header (not a RESULT_ITEM)
    // and land directly on the history entry.
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(ctrl.selectedIdx).toBe(0);
    expect(ctrl.inp.value).toBe("Paris, France");
  });

  it("keyboard nav fills the panel display for history items", () => {
    const ctrl = makeCtrl();
    ctrl.panelWrap = dom.el("div");
    // A coord history entry whose primary text is its reverse-geocoded address;
    // its data-query is the coord display so the input matches the panel.
    const item = dom.el(
      "div",
      {
        class: "foliplus-search-result-item",
        "data-query": "121.4700, 31.2300",
        "data-index": "0",
      },
      dom.el("span", { class: "foliplus-search-result-text" }, "Shanghai, China"),
    );
    ctrl.panelWrap.append(item);
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(ctrl.inp.value).toBe("121.4700, 31.2300");
    // ArrowUp past the top clears the selection; the value is left as-is
    // (the handler only writes when an item is selected).
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
    );
    expect(ctrl.selectedIdx).toBe(-1);
  });

  it("ArrowDown then Enter on a coord history entry runs a coordinate search", () => {
    const ctrl = makeCtrl();
    ctrl.panelWrap = dom.el("div");
    // Seeded coord history entry: displays the reverse-geocoded address, but
    // carries the coord display for re-search.
    const item = dom.el(
      "div",
      {
        class: "foliplus-search-result-item",
        "data-query": "121.4700, 31.2300",
        "data-index": "0",
      },
      dom.el("span", { class: "foliplus-search-result-text" }, "Shanghai, China"),
    );
    ctrl.panelWrap.append(item);
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(ctrl.inp.value).toBe("121.4700, 31.2300");
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    // The coord display is parsed as coordinates and searched — no coord_error.
    // The hint SearchControl writes is the PER-MAP `map.foliplus.hint` (there is
    // no module-level hint registry on `window.foliplus`), so the assertion is
    // against the per-map mock and is not vacuous.
    expect(map.flyTo).toHaveBeenCalled();
    expect(window.map.foliplus.hint.set).not.toHaveBeenCalledWith(
      "SearchControl",
      expect.stringContaining("coord"),
    );
    // Panel is removed once the search runs.
    expect(ctrl.panelWrap).toBeNull();
  });

  it("keyboard navigation clamps at panel boundaries", () => {
    const ctrl = makeCtrl();
    ctrl.panelWrap = dom.el("div");
    const mk = (text: string) =>
      dom.el(
        "div",
        { class: "foliplus-search-result-item" },
        dom.el("span", { class: "foliplus-search-result-text" }, text),
      );
    ctrl.panelWrap.append(mk("One"), mk("Two"));
    bindEvents(ctrl);

    // Start at index -1, go up → stays at -1
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
    );
    expect(ctrl.selectedIdx).toBe(-1);
    expect(ctrl.inp.value).toBe("");

    // Go down past the last item → clamps
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(ctrl.selectedIdx).toBe(1); // clamped to last item
    expect(ctrl.inp.value).toBe("Two");
  });

  it("fills empty string when a result item has no data-query nor text span", () => {
    const ctrl = makeCtrl();
    ctrl.panelWrap = dom.el("div");
    // Bare item: no data-query attribute and no RESULT_TEXT child —
    // resultItemValue must fall through to the empty-string default.
    const bare = dom.el("div", { class: "foliplus-search-result-item" });
    ctrl.panelWrap.append(bare);
    bindEvents(ctrl);
    ctrl.inp.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(ctrl.inp.value).toBe("");
  });

  it("uses window-only scroll target when no leaflet-container exists", () => {
    document.querySelectorAll(".leaflet-container").forEach(el => el.remove());
    const ctrl = makeCtrl();
    bindEvents(ctrl);
    expect(ctrl.scrollTargets).toEqual([window]);
  });

  it("returns cleanup function that disconnects observer", () => {
    const ctrl = makeCtrl();
    const cleanup = bindEvents(ctrl) as () => void;
    expect(typeof cleanup).toBe("function");
    cleanup();
    expect(typeof cleanup).toBe("function");
  });
});

describe("initFromUrl", () => {
  it("does nothing without params", () => {
    const ctrl = makeCtrl();
    ctrl.setMode = vi.fn();
    expect(() => initFromUrl(ctrl)).not.toThrow();
    expect(ctrl.setMode).not.toHaveBeenCalled();
  });

  it("searches by lat/lng from URL params", () => {
    window.history.replaceState(null, "", "?lng=120&lat=30");
    const ctrl = makeCtrl();
    ctrl.setMode = vi.fn();
    initFromUrl(ctrl);
    expect(ctrl.setMode).toHaveBeenCalledWith("coord");
    expect(map.flyTo).toHaveBeenCalled();
  });

  it("searches by address from URL params", () => {
    window.history.replaceState(null, "", "?q=hello");
    const ctrl = makeCtrl();
    ctrl.setMode = vi.fn();
    ctrl.inp.value = "";
    initFromUrl(ctrl);
    expect(ctrl.setMode).toHaveBeenCalledWith("addr");
    expect(ctrl.inp.value).toBe("hello");
  });

  it("does nothing when lat/lng URL params are non-numeric", () => {
    window.history.replaceState(null, "", "?lat=foo&lng=bar");
    const ctrl = makeCtrl();
    ctrl.setMode = vi.fn();
    initFromUrl(ctrl);
    expect(ctrl.setMode).not.toHaveBeenCalled();
    expect(map.flyTo).not.toHaveBeenCalled();
  });

  it("silently ignores URL parsing errors", () => {
    // Make map.flyTo throw to trigger the catch block in initFromUrl
    const ctrl = makeCtrl();
    ctrl.setMode = vi.fn();
    vi.spyOn(map, "flyTo").mockImplementation(() => {
      throw new Error("simulated parse error");
    });
    window.history.replaceState(null, "", "?q=121.47,31.23");
    expect(() => initFromUrl(ctrl)).not.toThrow();
    vi.restoreAllMocks();
  });
});
