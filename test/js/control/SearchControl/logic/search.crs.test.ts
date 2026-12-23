// test/js/control/SearchControl/logic/search.crs.test.ts
// CRS regression: every SearchControl path converts at the map boundary
// exactly once, and the history record always stores WGS84. Runs the real
// WGS84 <-> GCJ02 <-> BD09 math (the algorithm gcoord uses) so a second
// conversion is measurably wrong instead of merely an extra call.
import { flushMacrotask } from "#test/helpers/flush.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fromWgs84, toWgs84 } from "#core/geo/index.js";
import { type SuggestItem, markRequest, resolveProvider } from "#core/geocode/index.js";
import { Cache } from "#platform/cache.js";
import { createTimers } from "#platform/timer.js";
import { MODE } from "#control/SearchControl/const.js";
import { renderHistory } from "#control/SearchControl/logic/history.js";
import { fetchSuggestions, searchCoord } from "#control/SearchControl/logic/search.js";

// ── Faithful gcoord fixture ─────────────────────────────────────
// The conversion algorithm gcoord ships (Krasovsky ellipsoid offset). It is
// deliberately the real, nonlinear transform: a double application moves the
// point twice, which is exactly the defect these tests must catch.

const PI = Math.PI;
const KRASOVSKY_A = 6378245.0;
const KRASOVSKY_EE = 0.00669342162296594323;

const outOfChina = (lng: number, lat: number): boolean =>
  lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;

const transformLat = (x: number, y: number): number => {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y;
  ret += 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0;
  ret +=
    ((160.0 * Math.sin((y / 12.0) * PI) + 320 * Math.sin((y * PI) / 30.0)) * 2.0) / 3.0;
  return ret;
};

const transformLng = (x: number, y: number): number => {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y;
  ret += 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0;
  ret +=
    ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) /
    3.0;
  return ret;
};

/** GCJ02 offset (lng, lat) at a WGS84 point. */
const gcjDelta = (lng: number, lat: number): [number, number] => {
  let dLat = transformLat(lng - 105.0, lat - 35.0);
  let dLng = transformLng(lng - 105.0, lat - 35.0);
  const radLat = (lat / 180.0) * PI;
  let magic = Math.sin(radLat);
  magic = 1 - KRASOVSKY_EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat =
    (dLat * 180.0) / (((KRASOVSKY_A * (1 - KRASOVSKY_EE)) / (magic * sqrtMagic)) * PI);
  dLng = (dLng * 180.0) / ((KRASOVSKY_A / sqrtMagic) * Math.cos(radLat) * PI);
  return [dLng, dLat];
};

const wgs84ToGcj02 = ([lng, lat]: number[]): number[] => {
  if (outOfChina(lng, lat)) return [lng, lat];
  const [dLng, dLat] = gcjDelta(lng, lat);
  return [lng + dLng, lat + dLat];
};

const gcj02ToWgs84 = ([lng, lat]: number[]): number[] => {
  if (outOfChina(lng, lat)) return [lng, lat];
  const [dLng, dLat] = gcjDelta(lng, lat);
  return [lng - dLng, lat - dLat];
};

const gcj02ToBd09 = ([lng, lat]: number[]): number[] => {
  const z = Math.sqrt(lng * lng + lat * lat) + 0.00002 * Math.sin(lat * PI);
  const theta = Math.atan2(lat, lng) + 0.000003 * Math.cos(lng * PI);
  return [z * Math.cos(theta) + 0.0065, z * Math.sin(theta) + 0.006];
};

const bd09ToGcj02 = ([lng, lat]: number[]): number[] => {
  const x = lng - 0.0065;
  const y = lat - 0.006;
  const z = Math.sqrt(x * x + y * y) - 0.00002 * Math.sin(y * PI);
  const theta = Math.atan2(y, x) - 0.000003 * Math.cos(x * PI);
  return [z * Math.cos(theta), z * Math.sin(theta)];
};

// gcoord's CRS constants (the numeric order is irrelevant to the code under
// test, which only compares them and passes them back to transform).
const G = { BD09: 0, GCJ02: 1, WGS84: 2 } as const;

type CrsKind = "WGS84" | "GCJ02" | "BD09";

const installGcoord = (): void => {
  globalThis.gcoord = {
    ...G,
    transform: (coords: number[], from: number, to: number): number[] => {
      if (from === to) return [...coords];
      if (from === G.WGS84 && to === G.GCJ02) return wgs84ToGcj02(coords);
      if (from === G.GCJ02 && to === G.WGS84) return gcj02ToWgs84(coords);
      if (from === G.GCJ02 && to === G.BD09) return gcj02ToBd09(coords);
      if (from === G.BD09 && to === G.GCJ02) return bd09ToGcj02(coords);
      if (from === G.WGS84 && to === G.BD09) return gcj02ToBd09(wgs84ToGcj02(coords));
      if (from === G.BD09 && to === G.WGS84) return gcj02ToWgs84(bd09ToGcj02(coords));
      throw new Error(`gcoord fixture: unsupported transform ${from} -> ${to}`);
    },
  };
};

/** Point the shared map mock at a given display CRS. */
const useMapCrs = (kind: CrsKind): void => {
  const target = window.map as unknown as Record<string, unknown>;
  target._layers = {};
  if (kind === "WGS84") {
    delete target.options;
  } else if (kind === "GCJ02") {
    target.options = { crs: { code: "EPSG:3857 GCJ02" } };
  } else {
    target.options = { crs: { code: "baidu" } };
  }
};

// ── Control fixture ─────────────────────────────────────────────

const SHANGHAI: readonly [number, number] = [121.47, 31.23]; // provider WGS84

const ctx = () => ({
  config: { name: "SearchControl", locale_code: "en", zoom: 16 },
  T: (k: string) => `SearchControl.${k}`,
  _: (k: string) => k,
  log: { msg: (m: string) => m, warn: (): void => {}, error: vi.fn() },
  _map: window.map,
});

const makeCtrl = (extra: Record<string, unknown> = {}): any => ({
  ...ctx(),
  mode: MODE.ADDR,
  cachedSuggestions: new Cache<string, SuggestItem[]>(50),
  panelWrap: null,
  panelFloating: null,
  timers: createTimers(),
  selectedIdx: -1,
  currentItems: [],
  lastSuggestFetch: 0,
  suggestSeq: 0,
  suggestAbortController: null,
  ctrl: { getBoundingClientRect: () => ({ left: 0, bottom: 50, width: 100 }) },
  inp: { value: "shanghai", focus: vi.fn() },
  marker: null,
  delIcon: null,
  searchHistory: [],
  ...extra,
});

const mockSuggestFetch = ([lng, lat]: readonly [number, number]): void => {
  globalThis.fetch = vi.fn(() =>
    Promise.resolve({
      json: () =>
        Promise.resolve([
          { lat: String(lat), lon: String(lng), display_name: "Shanghai, China" },
        ]),
    }),
  ) as unknown as typeof fetch;
};

/** The [lat, lng] of the latest map.flyTo call. */
const lastFlyTo = (): [number, number] => {
  const calls = (
    map.flyTo as unknown as {
      mock: { calls: Array<[[number, number], number]> };
    }
  ).mock.calls;
  return calls[calls.length - 1][0];
};

/** Fetch one suggestion, then activate its panel row like a mouse pick. */
const pickSuggestion = async (ctrl: any, query = "shanghai"): Promise<void> => {
  fetchSuggestions(ctrl, query);
  await flushMacrotask();
  const row = ctrl.panelWrap.querySelector("[data-index='0']");
  expect(row).not.toBeNull();
  row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
};

/** Re-open the history panel for a mode and activate its first row. */
const pickHistory = (ctrl: any, mode: "addr" | "coord"): void => {
  renderHistory(ctrl, mode);
  const row = ctrl.panelWrap.querySelector("[data-index='0']");
  expect(row).not.toBeNull();
  row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
};

beforeEach(() => {
  // Shared provider request clock: a prior test's request must not throttle.
  markRequest(resolveProvider().id, 0);
  installGcoord();
});

afterEach(() => {
  delete (globalThis as { gcoord?: unknown }).gcoord;
  delete (window.map as unknown as Record<string, unknown>).options;
});

describe("SearchControl CRS boundary", () => {
  describe.each<CrsKind>(["GCJ02", "BD09"])("%s map", kind => {
    it("places a picked suggestion at the once-converted map position", async () => {
      useMapCrs(kind);
      mockSuggestFetch(SHANGHAI);
      const ctrl = makeCtrl();

      await pickSuggestion(ctrl);

      const [lng, lat] = fromWgs84(map, SHANGHAI[0], SHANGHAI[1]);
      expect(lastFlyTo()[1]).toBeCloseTo(lng, 6);
      expect(lastFlyTo()[0]).toBeCloseTo(lat, 6);
      // The pin is created from the same map coordinates as the flyTo.
      expect(window.L.marker).toHaveBeenLastCalledWith(
        [expect.closeTo(lat, 6), expect.closeTo(lng, 6)],
        expect.anything(),
      );
    });

    it("stores a picked suggestion's history in WGS84 and re-enters it without drift", async () => {
      useMapCrs(kind);
      mockSuggestFetch(SHANGHAI);
      const ctrl = makeCtrl();

      await pickSuggestion(ctrl);
      expect(ctrl.searchHistory).toHaveLength(1);
      const entry = ctrl.searchHistory[0];
      // Provider WGS84 is the canonical stored value.
      expect(entry.lng).toBeCloseTo(SHANGHAI[0], 9);
      expect(entry.lat).toBeCloseTo(SHANGHAI[1], 9);

      pickHistory(ctrl, MODE.ADDR);
      // Replaying the entry lands on the same map position as the original
      // pick: no second offset, and no drift on reuse.
      const [lng, lat] = fromWgs84(map, SHANGHAI[0], SHANGHAI[1]);
      expect(lastFlyTo()[1]).toBeCloseTo(lng, 9);
      expect(lastFlyTo()[0]).toBeCloseTo(lat, 9);
    });

    it("stores coordinate-search history in WGS84 and re-enters it without drift", async () => {
      useMapCrs(kind);
      globalThis.fetch = vi.fn(() =>
        Promise.reject(new Error("offline")),
      ) as unknown as typeof fetch;
      const ctrl = makeCtrl({
        mode: MODE.COORD,
        inp: { value: "121.47,31.23", focus: vi.fn() },
      });

      searchCoord(ctrl, "121.47,31.23");
      await flushMacrotask();

      // The input is map CRS: the map flies to it as typed.
      expect(lastFlyTo()[1]).toBeCloseTo(SHANGHAI[0], 6);
      expect(lastFlyTo()[0]).toBeCloseTo(SHANGHAI[1], 6);
      expect(ctrl.searchHistory).toHaveLength(1);
      const [wlng, wlat] = toWgs84(map, SHANGHAI[0], SHANGHAI[1]);
      expect(ctrl.searchHistory[0].lng).toBeCloseTo(wlng, 9);
      expect(ctrl.searchHistory[0].lat).toBeCloseTo(wlat, 9);

      pickHistory(ctrl, MODE.COORD);
      // gcoord's inverse is approximate, so the round trip is bounded by the
      // transform's own error (well under 1e-4 deg); a raw map-CRS value fed
      // through the WGS84 path drifts by the full offset (~5e-3 deg).
      expect(lastFlyTo()[1]).toBeCloseTo(SHANGHAI[0], 4);
      expect(lastFlyTo()[0]).toBeCloseTo(SHANGHAI[1], 4);
    });
  });

  describe("WGS84 map", () => {
    it("keeps suggestion pick, history and re-entry on the identity path", async () => {
      useMapCrs("WGS84");
      mockSuggestFetch(SHANGHAI);
      const ctrl = makeCtrl();

      await pickSuggestion(ctrl);
      expect(lastFlyTo()[1]).toBeCloseTo(SHANGHAI[0], 9);
      expect(lastFlyTo()[0]).toBeCloseTo(SHANGHAI[1], 9);
      expect(ctrl.searchHistory[0].lng).toBeCloseTo(SHANGHAI[0], 9);
      expect(ctrl.searchHistory[0].lat).toBeCloseTo(SHANGHAI[1], 9);

      pickHistory(ctrl, MODE.ADDR);
      expect(lastFlyTo()[1]).toBeCloseTo(SHANGHAI[0], 9);
      expect(lastFlyTo()[0]).toBeCloseTo(SHANGHAI[1], 9);
    });
  });
});
