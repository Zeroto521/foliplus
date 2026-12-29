// core/geocode/mapProvider — map-aware geocode provider wrapper, the single place where geocoding
// crosses the CRS boundary.
//
// Providers are pure WGS84 (URL builders + normalizers, no map knowledge).
// This wrapper adapts their input and output to the map's CRS:
//   - entry: suggest bias / reverse coordinates are map CRS coming in and are
//     converted to WGS84 before the API call (toProviderCoords);
//   - exit: coordinate-bearing results (normalizeSuggest / normalizeSearch)
//     are converted back to the map CRS (fromProviderCoords), so callers never
//     see provider CRS.
// All foliplus geocoding goes through this module — the runtime geocoder uses
// the helpers for cache keys/payloads, component paths use withMapCRS — so the
// conversion sites stay in one module instead of being repeated per consumer.
import type { GeocodeProvider } from "./type.js";
import { fromWgs84, toWgs84 } from "#core/geo/coord.js";

/** Map-CRS coordinates → provider WGS84, at the geocode boundary. */
const toProviderCoords = (map: L.Map, lng: number, lat: number): [number, number] => {
  const [wlng, wlat] = toWgs84(map, lng, lat);
  return [wlng, wlat];
};

/** Provider WGS84 coordinates → map CRS, at the geocode boundary. */
const fromProviderCoords = (map: L.Map, lng: number, lat: number): [number, number] => {
  const [mlng, mlat] = fromWgs84(map, lng, lat);
  return [mlng, mlat];
};

/** Wrap a WGS84 provider so its I/O coordinates adapt to the map CRS. */
const withMapCRS = (provider: GeocodeProvider, map: L.Map): GeocodeProvider => {
  const toMap = (lng: string, lat: string): { lng: string; lat: string } => {
    const [mlng, mlat] = fromProviderCoords(map, parseFloat(lng), parseFloat(lat));
    return { lng: String(mlng), lat: String(mlat) };
  };

  return {
    ...provider,
    suggest(q, limit, center, code) {
      if (!center) return provider.suggest(q, limit, null, code);
      const wgs = toProviderCoords(map, center[0], center[1]);
      return provider.suggest(q, limit, [wgs[0], wgs[1]], code);
    },
    reverse(lng, lat, code) {
      const wgs = toProviderCoords(map, lng, lat);
      return provider.reverse(wgs[0], wgs[1], code);
    },
    normalizeSuggest(response) {
      return provider.normalizeSuggest(response).map(item => ({
        ...item,
        ...toMap(item.lng, item.lat),
      }));
    },
    normalizeSearch(response) {
      const item = provider.normalizeSearch(response);
      if (!item) return null;
      return { ...item, ...toMap(item.lng, item.lat) };
    },
  };
};

export { fromProviderCoords, toProviderCoords, withMapCRS };
