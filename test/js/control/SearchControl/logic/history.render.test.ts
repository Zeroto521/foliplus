// test/js/control/SearchControl/logic/history.render.test.ts
// Aspect tests for history.ts: rendering the history panel and the mode-lock guard.
import { asDouble } from "#test/fixture.js";
import { ctx, resetRequestClock } from "./history.fixture.js";
import { describe, expect, it, vi } from "vitest";
import { ensureModes } from "#core/lifecycle/index.js";
import { createTimers } from "#platform/timer.js";
import { MODE } from "#control/SearchControl/const.js";
import { renderHistory } from "#control/SearchControl/logic/history.js";
import { fetchSuggestions } from "#control/SearchControl/logic/search.js";
import type { SearchHistoryEntry } from "#control/SearchControl/type.js";

beforeEach(resetRequestClock);

describe("renderHistory", () => {
  const makeHistoryCtrl = (searchHistory: SearchHistoryEntry[]): any => {
    return {
      ...ctx(),
      searchHistory,
      panelWrap: null,
      timers: createTimers(),
      selectedIdx: -1,
      ctrl: {
        getBoundingClientRect: () => ({ left: 0, bottom: 50, width: 100 }),
      },
      inp: { value: "" },
    };
  };

  it("removes suggestions when history is empty", () => {
    const ctrl = makeHistoryCtrl([]);
    renderHistory(ctrl, "addr");
    expect(ctrl.panelWrap).toBeNull();
  });

  it("renders address history in addr mode", () => {
    const ctrl = makeHistoryCtrl([
      {
        query: "Paris",
        type: "addr",
        coordDisplay: "2.3, 48.8",
        addrDisplay: "Paris, France",
        lng: 2.3,
        lat: 48.8,
        ts: 1000,
        count: 1,
      },
      {
        query: "121.47,31.23",
        type: "coord",
        coordDisplay: "121.4700, 31.2300",
        addrDisplay: "",
        lng: 121.47,
        lat: 31.23,
        ts: 2000,
        count: 1,
      },
    ]);
    renderHistory(ctrl, "addr");
    expect(ctrl.panelWrap).not.toBeNull();
    expect(ctrl.panelWrap.innerHTML).toContain("Paris, France");
    // Only addr items shown, coord items filtered out
    expect(ctrl.panelWrap.innerHTML).not.toContain("121.4700, 31.2300");
    const items = ctrl.panelWrap.querySelectorAll(".foliplus-search-result-item");
    expect(items).toHaveLength(1);
    expect(items[0].querySelector(".foliplus-search-result-coord")).not.toBeNull();
    expect(items[0].querySelector(".foliplus-search-result-coord")?.textContent).toBe(
      "2.3, 48.8",
    );
  });

  it("renders coordinate history in coord mode", () => {
    const ctrl = makeHistoryCtrl([
      {
        query: "Paris",
        type: "addr",
        coordDisplay: "2.3, 48.8",
        addrDisplay: "Paris, France",
        lng: 2.3,
        lat: 48.8,
        ts: 1000,
        count: 1,
      },
      {
        query: "121.47,31.23",
        type: "coord",
        coordDisplay: "121.4700, 31.2300",
        addrDisplay: "",
        lng: 121.47,
        lat: 31.23,
        ts: 2000,
        count: 1,
      },
    ]);
    renderHistory(ctrl, "coord");
    expect(ctrl.panelWrap).not.toBeNull();
    expect(ctrl.panelWrap.innerHTML).toContain("121.4700, 31.2300");
    // Only coord items shown, addr items filtered out
    expect(ctrl.panelWrap.innerHTML).not.toContain("Paris, France");
    const items = ctrl.panelWrap.querySelectorAll(".foliplus-search-result-item");
    expect(items).toHaveLength(1);
    // Coord entries also show coord-display for consistent two-line layout
    expect(items[0].querySelector(".foliplus-search-result-coord")).not.toBeNull();
    expect(items[0].querySelector(".foliplus-search-result-coord")?.textContent).toBe(
      "121.4700, 31.2300",
    );
  });

  it("sorts by count desc then ts desc", () => {
    const ctrl = makeHistoryCtrl([
      {
        query: "A",
        type: "addr",
        coordDisplay: "",
        addrDisplay: "A",
        lng: 0,
        lat: 0,
        ts: 100,
        count: 1,
      },
      {
        query: "B",
        type: "addr",
        coordDisplay: "",
        addrDisplay: "B",
        lng: 0,
        lat: 0,
        ts: 200,
        count: 5,
      },
      {
        query: "C",
        type: "addr",
        coordDisplay: "",
        addrDisplay: "C",
        lng: 0,
        lat: 0,
        ts: 300,
        count: 5,
      },
    ]);
    renderHistory(ctrl, "addr");
    const items = ctrl.panelWrap.querySelectorAll(".foliplus-search-result-text");
    expect(items[0].textContent).toBe("C");
    expect(items[1].textContent).toBe("B");
    expect(items[2].textContent).toBe("A");
  });

  it("clicking a history entry navigates to the saved coordinates", () => {
    // CONFIG.zoom is read directly; the flyTo target proves it reaches the map.
    const ctrl = makeHistoryCtrl([
      {
        query: "Paris",
        type: "addr",
        coordDisplay: "2.3, 48.8",
        addrDisplay: "Paris, France",
        lng: 2.3,
        lat: 48.8,
        ts: 1000,
        count: 1,
      },
    ]);
    ctrl.config = { ...ctrl.config, zoom: 14 };
    renderHistory(ctrl, "addr");
    const item = ctrl.panelWrap.querySelector(".foliplus-search-result-item")!;
    item.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
    );
    expect(map.flyTo).toHaveBeenCalledWith([48.8, 2.3], 14);
    // The input gets the panel's display so the input matches the entry
    // the user clicked (addrDisplay), not the original keyword.
    expect(ctrl.inp.value).toBe("Paris, France");
    // The addr entry carries its display for keyboard nav too.
    expect(item.getAttribute("data-query")).toBe("Paris, France");
  });

  it("clicking a coord entry with an address restores the coord display, not the address", () => {
    const ctrl = makeHistoryCtrl([
      {
        query: "121.47,31.23",
        type: "coord",
        coordDisplay: "121.4700, 31.2300",
        addrDisplay: "Shanghai, China",
        lng: 121.47,
        lat: 31.23,
        ts: 1000,
        count: 1,
      },
    ]);
    renderHistory(ctrl, "coord");
    // The item displays the reverse-geocoded address as its primary text...
    expect(
      ctrl.panelWrap.querySelector(".foliplus-search-result-text")?.textContent,
    ).toBe("Shanghai, China");
    // ...and the coord display rides along as data-query for keyboard nav.
    expect(
      ctrl.panelWrap
        .querySelector(".foliplus-search-result-item")
        ?.getAttribute("data-query"),
    ).toBe("121.4700, 31.2300");
    ctrl.panelWrap
      .querySelector(".foliplus-search-result-item")!
      .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    // The input is filled with the coord display so it matches the panel
    // and a follow-up Enter re-searches the same point.
    expect(ctrl.inp.value).toBe("121.4700, 31.2300");
  });

  it("clicking an entry with no display falls back to the stored query", () => {
    const ctrl = makeHistoryCtrl([
      {
        query: "121.47,31.23",
        type: "coord",
        coordDisplay: "",
        addrDisplay: "",
        lng: 121.47,
        lat: 31.23,
        ts: 1000,
        count: 1,
      },
    ]);
    renderHistory(ctrl, "coord");
    // With both displays empty, data-query falls back to entry.query.
    expect(
      ctrl.panelWrap
        .querySelector(".foliplus-search-result-item")
        ?.getAttribute("data-query"),
    ).toBe("121.47,31.23");
    ctrl.panelWrap
      .querySelector(".foliplus-search-result-item")!
      .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(ctrl.inp.value).toBe("121.47,31.23");
  });

  it("renders only coord entries in coord mode", () => {
    const ctrl = makeHistoryCtrl([
      {
        query: "121.47,31.23",
        type: "coord",
        coordDisplay: "121.4700, 31.2300",
        addrDisplay: "",
        lng: 121.47,
        lat: 31.23,
        ts: 1000,
        count: 1,
      },
    ]);
    renderHistory(ctrl, "coord");
    const items = ctrl.panelWrap.querySelectorAll(".foliplus-search-result-text");
    expect(items).toHaveLength(1);
    expect(items[0].textContent).toBe("121.4700, 31.2300");
  });

  it("shows nothing when no history matches the current mode", () => {
    const ctrl = makeHistoryCtrl([
      {
        query: "Paris",
        type: "addr",
        coordDisplay: "2.3, 48.8",
        addrDisplay: "Paris, France",
        lng: 2.3,
        lat: 48.8,
        ts: 1000,
        count: 1,
      },
    ]);
    renderHistory(ctrl, "coord");
    expect(ctrl.panelWrap).toBeNull();
  });

  it("limits display to 5 entries per type group", () => {
    const entries = Array.from({ length: 10 }, (_, i) => ({
      query: `q${i}`,
      type: "addr" as const,
      coordDisplay: `${i}.0, ${i}.0`,
      addrDisplay: `Addr ${i}`,
      lng: i,
      lat: i,
      ts: i,
      count: 1,
    }));
    const ctrl = makeHistoryCtrl(entries);
    renderHistory(ctrl, "addr");
    const items = ctrl.panelWrap.querySelectorAll(".foliplus-search-result-item");
    expect(items.length).toBeLessThanOrEqual(5);
  });

  it("coord entry with reverse-geocoded address: primary=address, coord=coords", () => {
    const ctrl = makeHistoryCtrl([
      {
        query: "121.47,31.23",
        type: "coord",
        coordDisplay: "121.4700, 31.2300",
        addrDisplay: "Shanghai, China",
        lng: 121.47,
        lat: 31.23,
        ts: 1000,
        count: 1,
      },
    ]);
    renderHistory(ctrl, "coord");
    const items = ctrl.panelWrap.querySelectorAll(".foliplus-search-result-text");
    // Primary (title) shows address when available
    expect(items[0].textContent).toBe("Shanghai, China");
    const coord = ctrl.panelWrap.querySelector(".foliplus-search-result-coord");
    expect(coord?.textContent).toBe("121.4700, 31.2300");
  });

  it("coord entry without address: primary=coordDisplay", () => {
    const ctrl = makeHistoryCtrl([
      {
        query: "121.47,31.23",
        type: "coord",
        coordDisplay: "121.4700, 31.2300",
        addrDisplay: "",
        lat: 31.23,
        lng: 121.47,
        ts: 1000,
        count: 1,
      },
    ]);
    renderHistory(ctrl, "coord");
    const items = ctrl.panelWrap.querySelectorAll(".foliplus-search-result-text");
    // No address → primary falls back to coord display
    expect(items[0].textContent).toBe("121.4700, 31.2300");
  });

  it("addr entry: primary=addrDisplay, secondary=coordDisplay", () => {
    const ctrl = makeHistoryCtrl([
      {
        query: "Paris",
        type: "addr",
        coordDisplay: "2.3, 48.8",
        addrDisplay: "Paris, France",
        lng: 2.3,
        lat: 48.8,
        ts: 1000,
        count: 1,
      },
    ]);
    renderHistory(ctrl, "addr");
    const items = ctrl.panelWrap.querySelectorAll(".foliplus-search-result-text");
    expect(items[0].textContent).toBe("Paris, France");
    const coord = ctrl.panelWrap.querySelector(".foliplus-search-result-coord");
    expect(coord?.textContent).toBe("2.3, 48.8");
  });
});

describe("mode-lock guard: history entry click when a mode is held", () => {
  it("history entry click is blocked and panel stays open when a mode is held", () => {
    const ctrl: any = {
      ...ctx(),
      mode: "coord",
      panelWrap: null,
      timers: createTimers(),
      selectedIdx: -1,
      inp: { value: "" },
      marker: null,
      searchHistory: [
        {
          query: "121.47,31.23",
          type: MODE.COORD,
          coordDisplay: "121.4700, 31.2300",
          addrDisplay: "",
          lng: 121.47,
          lat: 31.23,
          ts: 1000,
          count: 1,
        },
      ],
      ctrl: {
        getBoundingClientRect: () => ({ left: 0, bottom: 50, width: 100 }),
      },
    };
    // Render the history panel first without a held mode.
    fetchSuggestions(ctrl, "");
    const item = ctrl.panelWrap.querySelector("[data-index='0']");
    expect(item).not.toBeNull();

    // Now hold a mode and click — the click should be blocked.
    ensureModes(window.map).setMode("MeasureControl", "distance");
    const evt = { stopPropagation: vi.fn(), preventDefault: vi.fn() };
    (item as HTMLElement).onmousedown!(asDouble<MouseEvent>(evt));
    expect(ctrl.panelWrap).not.toBeNull();
    expect(map.flyTo).not.toHaveBeenCalled();
    expect(ctrl.marker).toBeNull();
    expect(ctrl.inp.value).toBe("");
    expect(window.map.foliplus.hint.set).toHaveBeenCalledWith(
      "SearchControl",
      "",
      "SearchControl.blocked",
      { duration: expect.any(Number) },
    );
    ensureModes(window.map).setMode("MeasureControl", null);
  });
});
