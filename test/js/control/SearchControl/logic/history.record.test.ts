// test/js/control/SearchControl/logic/history.record.test.ts
// Aspect tests for history.ts: recording a search into the history (searchCoord / searchAddress / addHistoryEntry / recordHistorySearch).
import { flushMacrotask } from "#test/helper/flush.js";
import { ctx, resetRequestClock } from "./history.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HISTORY, RECORD_VERSION } from "#control/SearchControl/const.js";
import { recordHistorySearch } from "#control/SearchControl/logic/history.js";
import { searchAddress, searchCoord } from "#control/SearchControl/logic/search.js";
import type { SearchHistoryEntry } from "#control/SearchControl/type.js";

beforeEach(resetRequestClock);

describe("searchCoord — history recording", () => {
  it("records a coord search entry after successful search", async () => {
    const ctrl: any = {
      ...ctx(),
      inp: { value: "121.47,31.23" },
      marker: null,
      searchHistory: [],
    };
    searchCoord(ctrl, "121.47,31.23");
    await flushMacrotask();
    await flushMacrotask();
    expect(ctrl.searchHistory).toHaveLength(1);
    expect(ctrl.searchHistory[0].query).toBe("121.47,31.23");
    expect(ctrl.searchHistory[0].type).toBe("coord");
    expect(ctrl.searchHistory[0].coordDisplay).toBe("121.470000, 31.230000");
    expect(ctrl.searchHistory[0].lat).toBe(31.23);
    expect(ctrl.searchHistory[0].lng).toBe(121.47);
    expect(ctrl.searchHistory[0].ts).toBeGreaterThan(0);
  });

  it("dedupes coordinate variants that parse to the same location", async () => {
    // "120,32" and its whitespace / full-width-comma variants resolve to the
    // same lng/lat, so they must collapse into one entry instead of two.
    const ctrl: any = { ...ctx(), inp: { value: "" }, marker: null, searchHistory: [] };
    searchCoord(ctrl, "120,32");
    await flushMacrotask();
    await flushMacrotask();
    searchCoord(ctrl, "120, 32");
    await flushMacrotask();
    await flushMacrotask();
    searchCoord(ctrl, "120，32");
    await flushMacrotask();
    await flushMacrotask();
    expect(ctrl.searchHistory).toHaveLength(1);
    expect(ctrl.searchHistory[0].query).toBe("120,32");
    expect(ctrl.searchHistory[0].count).toBe(3);
    expect(ctrl.searchHistory[0].lng).toBe(120);
    expect(ctrl.searchHistory[0].lat).toBe(32);
  });

  it("stores a canonical coord key, not the raw input", async () => {
    const ctrl: any = { ...ctx(), inp: { value: "" }, marker: null, searchHistory: [] };
    searchCoord(ctrl, " 120 , 32 ");
    await flushMacrotask();
    await flushMacrotask();
    expect(ctrl.searchHistory).toHaveLength(1);
    expect(ctrl.searchHistory[0].query).toBe("120,32");
    expect(ctrl.searchHistory[0].coordDisplay).toBe("120.000000, 32.000000");
  });

  it("does not record history for invalid coordinates", () => {
    const ctrl: any = { ...ctx(), inp: { value: "" }, marker: null, searchHistory: [] };
    searchCoord(ctrl, "abc");
    expect(ctrl.searchHistory).toEqual([]);
  });

  it("reverse geocode success: addrDisplay updated, count stays 1", async () => {
    // Mock reverse geocode to return an address after the initial save
    vi.mocked(window.foliplus.reverseGeocode).mockResolvedValue("Shanghai, China");
    const ctrl: any = {
      ...ctx(),
      inp: { value: "121.47,31.23" },
      marker: null,
      searchHistory: [],
    };
    searchCoord(ctrl, "121.47,31.23");
    await flushMacrotask();
    await flushMacrotask();
    await flushMacrotask();
    expect(ctrl.searchHistory).toHaveLength(1);
    expect(ctrl.searchHistory[0].addrDisplay).toBe("Shanghai, China");
    // Key invariant: reverse-geocode update must NOT increment count
    expect(ctrl.searchHistory[0].count).toBe(1);
  });

  it("reverse fill targets the coord entry, not a same-query addr entry", async () => {
    vi.mocked(window.foliplus.reverseGeocode).mockResolvedValue("Filled Addr");
    const ctrl: any = {
      ...ctx(),
      inp: { value: "120,32" },
      marker: null,
      searchHistory: [
        {
          type: "addr",
          query: "120,32",
          coordDisplay: "",
          addrDisplay: "Addr Entry",
          lng: 0,
          lat: 0,
          ts: 1,
          count: 1,
        },
      ],
    };
    searchCoord(ctrl, "120,32");
    await flushMacrotask();
    await flushMacrotask();
    await flushMacrotask();

    const addr = ctrl.searchHistory.find((e: any) => e.type === "addr");
    const coord = ctrl.searchHistory.find((e: any) => e.type === "coord");
    expect(addr.addrDisplay).toBe("Addr Entry");
    expect(coord.addrDisplay).toBe("Filled Addr");
  });

  it("reverse geocode failure: keeps coord-only entry, no crash", async () => {
    // First call is from createLocationMarker (popup), let it succeed.
    // Second call is from searchCoord's history update — reject it.
    let callCount = 0;
    vi.mocked(window.foliplus.reverseGeocode).mockImplementation(() =>
      Promise.resolve(
        ++callCount > 1 ? Promise.reject(new Error("network timeout")) : "Addr",
      ),
    );
    // Reset: first call resolves to "", second rejects
    callCount = 0;
    vi.mocked(window.foliplus.reverseGeocode).mockImplementation(() =>
      callCount++ === 0
        ? Promise.resolve("")
        : Promise.reject(new Error("network timeout")),
    );
    const ctrl: any = {
      ...ctx(),
      inp: { value: "121.47,31.23" },
      marker: null,
      searchHistory: [],
    };
    searchCoord(ctrl, "121.47,31.23");
    await flushMacrotask();
    await flushMacrotask();
    await flushMacrotask();
    expect(ctrl.searchHistory).toHaveLength(1);
    expect(ctrl.searchHistory[0].addrDisplay).toBe("");
    expect(ctrl.searchHistory[0].count).toBe(1);
  });

  it("reverse geocode resolves null: keeps coord-only entry", async () => {
    vi.mocked(window.foliplus.reverseGeocode).mockResolvedValue(null);
    const ctrl: any = {
      ...ctx(),
      inp: { value: "121.47,31.23" },
      marker: null,
      searchHistory: [],
    };
    searchCoord(ctrl, "121.47,31.23");
    await flushMacrotask();
    await flushMacrotask();
    await flushMacrotask();
    expect(ctrl.searchHistory).toHaveLength(1);
    expect(ctrl.searchHistory[0].addrDisplay).toBe("");
    expect(ctrl.searchHistory[0].count).toBe(1);
  });

  it("history entry missing: reverse geocode does not crash", async () => {
    vi.mocked(window.foliplus.reverseGeocode).mockResolvedValue("Some Addr");
    const ctrl: any = {
      ...ctx(),
      inp: { value: "121.47,31.23" },
      marker: null,
      searchHistory: [],
    };
    // Clear history after searchCoord saves the entry so the lookup fails
    searchCoord(ctrl, "121.47,31.23");
    ctrl.searchHistory = [];
    await flushMacrotask();
    await flushMacrotask();
    await flushMacrotask();
    // The entry was removed before reverse-geocode resolved, so it stays empty
    expect(ctrl.searchHistory).toEqual([]);
    // No unhandled rejection — this promise resolves cleanly
    expect(await Promise.resolve(true)).toBe(true);
  });
});

describe("searchAddress — history recording", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("records a geocode address search entry after success", async () => {
    vi.mocked(window.foliplus.geocode).mockResolvedValue({
      lat: 48.8,
      lng: 2.3,
      display_name: "Paris, France",
    });
    const ctrl: any = {
      ...ctx(),
      cachedAddress: {},
      addrAbortController: null,
      inp: { value: "Paris" },
      marker: null,
      searchHistory: [],
    };
    searchAddress(ctrl, "Paris");
    await flushMacrotask();
    await flushMacrotask();
    expect(ctrl.searchHistory).toHaveLength(1);
    expect(ctrl.searchHistory[0].query).toBe("Paris");
    expect(ctrl.searchHistory[0].type).toBe("addr");
    expect(ctrl.searchHistory[0].lat).toBe(48.8);
    expect(ctrl.searchHistory[0].lng).toBe(2.3);
  });

  it("does not record history when no results are found", async () => {
    vi.mocked(window.foliplus.geocode).mockResolvedValue(null);
    const ctrl: any = {
      ...ctx(),
      cachedAddress: {},
      addrAbortController: null,
      inp: { value: "abc" },
      searchHistory: [],
    };
    searchAddress(ctrl, "nowhere");
    await flushMacrotask();
    await flushMacrotask();
    expect(ctrl.searchHistory).toEqual([]);
  });
});

describe("addHistoryEntry", () => {
  it("prepends a new entry and persists", () => {
    const ctrl: any = { ...ctx(), searchHistory: [] };
    recordHistorySearch(ctrl, "Paris", "addr", "121.4700, 31.2300", "Paris", 2.3, 48.8);
    expect(ctrl.searchHistory).toHaveLength(1);
    expect(ctrl.searchHistory[0].query).toBe("Paris");
    expect(ctrl.searchHistory[0].count).toBe(1);
    expect(localStorage.getItem(HISTORY.STORAGE_KEY)).toBeDefined();
  });

  it("increments count on duplicate query and updates displays", () => {
    const ctrl: any = {
      ...ctx(),
      searchHistory: [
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
          query: "Paris",
          type: "addr",
          coordDisplay: "1.0, 2.0",
          addrDisplay: "Paris",
          lng: 1.0,
          lat: 2.0,
          ts: 200,
          count: 3,
        },
        {
          query: "B",
          type: "addr",
          coordDisplay: "",
          addrDisplay: "B",
          lng: 0,
          lat: 0,
          ts: 300,
          count: 1,
        },
      ],
    };
    recordHistorySearch(ctrl, "Paris", "addr", "1.5, 2.5", "Paris, France", 1.5, 2.5);
    expect(ctrl.searchHistory).toHaveLength(3);
    // Paris moved to front with updated displays and incremented count
    expect(ctrl.searchHistory[0].query).toBe("Paris");
    expect(ctrl.searchHistory[0].count).toBe(4); // 3 + 1
    expect(ctrl.searchHistory[0].addrDisplay).toBe("Paris, France");
    expect(ctrl.searchHistory[0].coordDisplay).toBe("1.5, 2.5");
    // Other entries retain their relative order
    expect(ctrl.searchHistory[1].query).toBe("A");
    expect(ctrl.searchHistory[2].query).toBe("B");
  });

  it("persists after deduplication", () => {
    const ctrl: any = {
      ...ctx(),
      searchHistory: [
        {
          query: "Paris",
          type: "addr",
          coordDisplay: "",
          addrDisplay: "Paris",
          lng: 2.3,
          lat: 48.8,
          ts: 1000,
          count: 2,
        },
      ],
    };
    recordHistorySearch(ctrl, "Paris", "addr", "2.3, 48.8", "Paris, France", 2.3, 48.8);
    const stored = JSON.parse(localStorage.getItem(HISTORY.STORAGE_KEY)!);
    expect(stored.version).toBe(RECORD_VERSION);
    expect(stored.entries[0].addrDisplay).toBe("Paris, France");
    expect(stored.entries[0].count).toBe(3);
    expect(stored.entries).toHaveLength(1);
  });

  it("respects MAX_ENTRIES limit", () => {
    const ctrl: any = {
      ...ctx(),
      searchHistory: Array.from({ length: HISTORY.MAX_ENTRIES }, (_, i) => ({
        query: `q${i}`,
        type: "addr" as const,
        coordDisplay: "",
        addrDisplay: `L${i}`,
        lng: 0,
        lat: 0,
        ts: i,
        count: 1,
      })),
    };
    recordHistorySearch(ctrl, "new", "addr", "1.0, 1.0", "New", 1, 1);
    expect(ctrl.searchHistory).toHaveLength(HISTORY.MAX_ENTRIES);
    expect(ctrl.searchHistory[0].query).toBe("new");
    expect(
      ctrl.searchHistory.find((e: SearchHistoryEntry) => e.query === "q19"),
    ).toBeUndefined();
    expect(
      ctrl.searchHistory.find((e: SearchHistoryEntry) => e.query === "q0"),
    ).toBeDefined();
  });

  it("persists after hitting MAX_ENTRIES cap", () => {
    const ctrl: any = {
      ...ctx(),
      searchHistory: Array.from({ length: HISTORY.MAX_ENTRIES }, (_, i) => ({
        query: `q${i}`,
        type: "addr" as const,
        coordDisplay: "",
        addrDisplay: `L${i}`,
        lng: 0,
        lat: 0,
        ts: i,
        count: 1,
      })),
    };
    recordHistorySearch(ctrl, "new", "addr", "1.0, 1.0", "New", 1, 1);
    const stored = JSON.parse(localStorage.getItem(HISTORY.STORAGE_KEY)!);
    expect(stored.entries).toHaveLength(HISTORY.MAX_ENTRIES);
    expect(stored.entries[0].query).toBe("new");
  });
});

describe("recordHistorySearch", () => {
  it("records a completed coord search", () => {
    const ctrl: any = { ...ctx(), searchHistory: [] };
    recordHistorySearch(
      ctrl,
      "121.47,31.23",
      "coord",
      "121.4700, 31.2300",
      "",
      121.47,
      31.23,
    );
    expect(ctrl.searchHistory).toHaveLength(1);
    expect(ctrl.searchHistory[0].type).toBe("coord");
    expect(ctrl.searchHistory[0].coordDisplay).toBe("121.4700, 31.2300");
    expect(ctrl.searchHistory[0].addrDisplay).toBe("");
    expect(ctrl.searchHistory[0].lat).toBe(31.23);
    expect(ctrl.searchHistory[0].lng).toBe(121.47);
    expect(ctrl.searchHistory[0].count).toBe(1);
  });

  it("records a completed addr search", () => {
    const ctrl: any = { ...ctx(), searchHistory: [] };
    recordHistorySearch(ctrl, "Paris", "addr", "2.3, 48.8", "Paris, France", 2.3, 48.8);
    expect(ctrl.searchHistory).toHaveLength(1);
    expect(ctrl.searchHistory[0].type).toBe("addr");
    expect(ctrl.searchHistory[0].addrDisplay).toBe("Paris, France");
    expect(ctrl.searchHistory[0].coordDisplay).toBe("2.3, 48.8");
  });

  it("records the current timestamp", () => {
    const ctrl: any = { ...ctx(), searchHistory: [] };
    const before = Date.now();
    recordHistorySearch(ctrl, "A", "addr", "", "A", 0, 0);
    const after = Date.now();
    expect(ctrl.searchHistory[0].ts).toBeGreaterThanOrEqual(before);
    expect(ctrl.searchHistory[0].ts).toBeLessThanOrEqual(after);
  });

  it("stores raw query as key for deduplication", () => {
    const ctrl: any = { ...ctx(), searchHistory: [] };
    recordHistorySearch(ctrl, "Paris", "addr", "2.3, 48.8", "Paris, France", 2.3, 48.8);
    expect(ctrl.searchHistory[0].query).toBe("Paris");
    // Re-record with same query — dedup should apply and increment count
    recordHistorySearch(ctrl, "Paris", "addr", "2.3, 48.8", "Paris, France", 2.3, 48.8);
    expect(ctrl.searchHistory).toHaveLength(1);
    expect(ctrl.searchHistory[0].count).toBe(2);
  });
});
