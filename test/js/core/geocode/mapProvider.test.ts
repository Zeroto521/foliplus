import * as RealLeaflet from "leaflet";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type GeocodeProvider, withMapCRS } from "#core/geocode/index.js";

/** Genuine maps whose mounted tile layer carries the provider URL the CRS
 *  probe keys on (autonavi = domestic, OSM = foreign). */
const liveContainers: HTMLElement[] = [];
const makeTileMap = (url: string): RealLeaflet.Map => {
  const el = document.createElement("div");
  Object.defineProperties(el, {
    clientWidth: { value: 800, configurable: true },
    clientHeight: { value: 600, configurable: true },
  });
  el.getBoundingClientRect = () =>
    ({
      width: 800,
      height: 600,
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 800,
      bottom: 600,
      toJSON: () => ({}),
    }) as DOMRect;
  document.body.appendChild(el);
  liveContainers.push(el);
  const map = RealLeaflet.map(el, {
    zoomAnimation: false,
    fadeAnimation: false,
    markerZoomAnimation: false,
  }).setView([0, 0], 2);
  RealLeaflet.tileLayer(url).addTo(map);
  return map;
};
afterEach(() => {
  for (const el of liveContainers.splice(0)) el.remove();
});

const domesticMap = makeTileMap("https://webrd01.autonavi.com/tile");
const foreignMap = makeTileMap("https://tile.openstreetmap.org");

const makeProvider = (): GeocodeProvider => ({
  kind: "test",
  baseUrl: "https://geo.test",
  id: "test@https://geo.test",
  throttleMs: 0,
  headers: {},
  suggest: vi.fn(
    (q: string, limit: number, center: [number, number] | null) =>
      `s(${q},${String(center)})`,
  ),
  search: vi.fn(),
  reverse: vi.fn((lng: number, lat: number) => `r(${lng},${lat})`),
  normalizeSuggest: vi.fn(() => [{ lng: "100", lat: "20", display_name: "A" }]),
  normalizeSearch: vi.fn(() => ({ lng: "100", lat: "20", display_name: "A" })),
  normalizeReverse: vi.fn(() => "addr"),
});

describe("withMapCRS", () => {
  beforeEach(() => {
    // GCJ02 conversion stub with a fixed +1/+1 offset (see coord.test.ts).
    globalThis.gcoord = {
      BD09: 0,
      GCJ02: 1,
      WGS84: 2,
      transform: vi.fn(([lng, lat]: [number, number]) => [lng + 1, lat + 1]),
    };
  });

  it("converts the suggest bias center map → WGS84 before building the URL", () => {
    const suggest = vi.fn(
      (q: string, limit: number, center: [number, number] | null) =>
        `s(${q},${String(center)})`,
    );
    const wrapped = withMapCRS(
      { ...makeProvider(), suggest } as GeocodeProvider,
      domesticMap,
    );
    const url = wrapped.suggest("x", 5, [120, 30], "en");
    expect(url).toBe("s(x,121,31)");
    expect(suggest).toHaveBeenCalledWith("x", 5, [121, 31], "en");
  });

  it("converts reverse input map → WGS84 before building the URL", () => {
    const wrapped = withMapCRS(makeProvider(), domesticMap);
    expect(wrapped.reverse(120, 30, "en")).toBe("r(121,31)");
  });

  it("converts normalizeSuggest results WGS84 → map", () => {
    const wrapped = withMapCRS(makeProvider(), domesticMap);
    const items = wrapped.normalizeSuggest({});
    expect(items[0]).toMatchObject({ lng: "101", lat: "21", display_name: "A" });
  });

  it("converts normalizeSearch results WGS84 → map", () => {
    const wrapped = withMapCRS(makeProvider(), domesticMap);
    const item = wrapped.normalizeSearch({});
    expect(item).toMatchObject({ lng: "101", lat: "21" });
  });

  it("passes through on a WGS84 map and when center is null", () => {
    const suggest = vi.fn(
      (q: string, limit: number, center: [number, number] | null) =>
        `s(${q},${String(center)})`,
    );
    const wrapped = withMapCRS(
      { ...makeProvider(), suggest } as GeocodeProvider,
      foreignMap,
    );
    expect(wrapped.suggest("x", 5, [120, 30], "en")).toBe("s(x,120,30)");
    expect(wrapped.suggest("x", 5, null, "en")).toBe("s(x,null)");
    expect(suggest).toHaveBeenNthCalledWith(2, "x", 5, null, "en");
  });

  it("keeps normalizeReverse (address-only) untouched", () => {
    const wrapped = withMapCRS(makeProvider(), domesticMap);
    expect(wrapped.normalizeReverse({})).toBe("addr");
  });
});
