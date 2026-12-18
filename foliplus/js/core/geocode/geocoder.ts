// core/geocode/geocoder — Geocoding (stateful singleton) for the foliplus runtime.
// Bidirectional global cache: address -> coordinates (forward) and
// coordinates -> address (reverse). Keys live in provider WGS84 space and
// values keep the raw provider display_name; the reading map derives its CRS
// coordinates and locale-formatted address. Cache keys and throttle queues are
// bucketed per provider identity (kind + base URL, GeocodeProvider.id), so a
// self-hosted instance never shares entries or the throttle clock with the
// public one.
// Providers are pure WGS84 (registry.ts / nominatim.ts); this module wraps
// them map-aware via mapProvider helpers (the single CRS boundary), owns
// caching and rate limiting. Callers may pass an explicit provider spec (e.g. SearchControl
// forwards its configured provider so cache keys stay consistent); components
// that omit it fall back to the map-default provider (map.foliplus.geocodeProvider,
// set by provider-aware controls) and finally to Nominatim.
//
// Singleton scope is intentional: foliplus.geocode / reverseGeocode /
// cacheSuggestion are page-level. Every map shares one provider registry, one
// bounded 24h FIFO cache (geoCache) and the per-provider throttle queues, so
// several maps do not multiply upstream quota use. map.foliplus.geocodeProvider
// only selects that map's default provider — it is NOT instance isolation, and
// there is no per-map cache/queue escape hatch today. If isolation is ever
// needed it must be added deliberately (recorded in the 2026-12-05 core audit).
import { fromProviderCoords, toProviderCoords, withMapCRS } from "./mapProvider.js";
import { NOMINATIM, formatAddress } from "./nominatim.js";
import { createThrottleQueue } from "./rateLimit.js";
import { resolveProvider, warnInvalidProvider } from "./registry.js";
import type { GeocodeProvider, GeocodeResult } from "./type.js";
import type { ProviderConfig } from "#foliplus/config-schema.js";
import { Cache } from "#platform/cache.js";
import { GEOCODE_TIMEOUT_MS, fetchWithTimeout } from "#platform/fetch.js";

// FIFO cache shared by both directions, bounded to bound memory.
// Entries expire after 24h so upstream result changes are not served stale.
const GEO_CACHE_MAX = 500;
const GEO_TTL_MS = 24 * 60 * 60 * 1000;
const geoCache = new Cache<string, string>(GEO_CACHE_MAX, GEO_TTL_MS);

// Cache record separator. U+0001 never appears in addresses or coordinate
// strings, so it cannot collide with payload content.
const SEP = String.fromCodePoint(1);

// Cache keys describe a request shape, not a physical place. Reverse answers
// vary with locale and zoom; forward answers vary with locale and result limit.
const forwardKey = (providerId: string, address: string, code: string): string =>
  `forward:${providerId}:${address.trim()}:${code}:1`;

const reverseKey = (
  providerId: string,
  lng: number,
  lat: number,
  code: string,
): string => `reverse:${providerId}:${lng},${lat}:${code}:${NOMINATIM.ZOOM}`;

// Per-identity strictly-serialized throttle queues (Nominatim 1 req/s).
const queues = new Map<string, ReturnType<typeof createThrottleQueue>>();

const queueOf = (provider: GeocodeProvider) => {
  let queue = queues.get(provider.id);
  if (!queue) {
    queue = createThrottleQueue(provider.id, provider.throttleMs);
    queues.set(provider.id, queue);
  }
  return queue;
};

const throttled = <T>(provider: GeocodeProvider, fn: () => Promise<T>): Promise<T> =>
  queueOf(provider)(fn);

const localeFallback = (code: string, key: string, fallback: string) => {
  const foliplus = window.foliplus || {};
  const common = (foliplus?.localeTables?.[code] ?? {}) as Record<string, string>;
  return common[key] ?? fallback;
};

const requestJson = (provider: GeocodeProvider, url: string): Promise<unknown> =>
  fetchWithTimeout(url, {
    timeoutMs: GEOCODE_TIMEOUT_MS,
    headers: provider.headers,
  }).then(r => r.json());

/**
 * Resolve a provider spec for a map, defensively. Priority: explicit spec >
 * map default (`map.foliplus.geocodeProvider`, registered by provider-aware
 * controls) > Nominatim. Unknown ids fall back to Nominatim so a misconfigured
 * spec degrades gracefully instead of throwing mid-search. The result pairs
 * the raw provider (cache owner, WGS84) with its map-aware wrapper (request
 * coordinates, map CRS), so callers pass map-CRS coordinates and receive
 * map-CRS results regardless of the underlying API. The raw provider's `id`
 * is identity (kind + base URL) and keys every cache/queue bucket.
 */
type ResolvedProvider = { raw: GeocodeProvider; mapAware: GeocodeProvider };

const safeResolve = (
  map: L.Map,
  provider?: string | ProviderConfig,
  providerConfig?: Record<string, unknown> | null,
): ResolvedProvider => {
  const spec = provider ?? map.foliplus?.geocodeProvider;
  try {
    const raw = resolveProvider(spec, providerConfig);
    return { raw, mapAware: withMapCRS(raw, map) };
  } catch (error) {
    warnInvalidProvider(spec, error);
    const raw = resolveProvider();
    return { raw, mapAware: withMapCRS(raw, map) };
  }
};

/** Reverse geocode coordinates to an address via the given provider (cached, throttled). */
const reverseGeocode = (
  map: L.Map,
  lng: number | string,
  lat: number | string,
  code = "en",
  provider?: string | ProviderConfig,
  providerConfig?: Record<string, unknown> | null,
): Promise<string> => {
  const resolved = safeResolve(map, provider, providerConfig);
  const [wlng, wlat] = toProviderCoords(
    map,
    parseFloat(String(lng)),
    parseFloat(String(lat)),
  );
  const key = reverseKey(resolved.raw.id, wlng, wlat, code);
  const cached = geoCache.get(key);
  const notFound = localeFallback(code, "foliplus.addr_not_found", "Address not found");
  const fail = localeFallback(code, "foliplus.geo_fail", "Lookup failed");
  if (cached) return Promise.resolve(formatAddress(cached, map, code) || notFound);

  // Request coordinates stay in map CRS; the wrapper converts at the provider boundary.
  const url = resolved.mapAware.reverse(
    parseFloat(String(lng)),
    parseFloat(String(lat)),
    code,
  );

  return throttled(resolved.mapAware, () =>
    requestJson(resolved.mapAware, url)
      .then(data => {
        const raw = resolved.raw.normalizeReverse(data);
        geoCache.set(key, raw);
        return formatAddress(raw, map, code) || notFound;
      })
      .catch(() => fail),
  );
};

/** Forward geocode an address to coordinates via the given provider (cached, throttled). */
const geocode = (
  map: L.Map,
  address: string,
  code = "en",
  provider?: string | ProviderConfig,
  providerConfig?: Record<string, unknown> | null,
): Promise<GeocodeResult | null> => {
  const resolved = safeResolve(map, provider, providerConfig);
  // Request-shape key: two maps with different CRS share one cached answer.
  const key = forwardKey(resolved.raw.id, address, code);
  const cached = geoCache.get(key);
  if (cached) {
    const [lng, lat, ...name] = cached.split(SEP);
    if (name.length) {
      const [mlng, mlat] = fromProviderCoords(map, Number(lng), Number(lat));
      return Promise.resolve({
        lng: mlng,
        lat: mlat,
        display_name: formatAddress(name.join(SEP), map, code),
      });
    }
  }

  const url = resolved.mapAware.search(address, code);

  return throttled(resolved.mapAware, () =>
    requestJson(resolved.mapAware, url)
      .then(data => {
        // Raw normalizer keeps WGS84 coordinates and the original display_name.
        const item = resolved.raw.normalizeSearch(data);
        if (!item) return null;
        const raw = item.display_name;
        geoCache.set(key, `${item.lng}${SEP}${item.lat}${SEP}${raw}`);
        const [mlng, mlat] = fromProviderCoords(
          map,
          parseFloat(item.lng),
          parseFloat(item.lat),
        );
        const result: GeocodeResult = {
          lng: mlng,
          lat: mlat,
          display_name: formatAddress(raw, map, code),
        };
        return result;
      })
      .catch(() => null),
  );
};

/**
 * Cache a suggestion result so searchAddress can serve it from geoCache.
 * Public coordinates stay in map CRS; displayName is the provider's raw
 * display_name, formatted on read for the requesting map/locale. Only the
 * forward request shape is written — never a reverse entry.
 */
const cacheSuggestion = (
  map: L.Map,
  address: string,
  lng: number,
  lat: number,
  displayName: string,
  provider?: string | ProviderConfig,
  providerConfig?: Record<string, unknown> | null,
  code = "en",
) => {
  const resolved = safeResolve(map, provider, providerConfig);
  const [wlng, wlat] = toProviderCoords(map, lng, lat);
  const key = forwardKey(resolved.raw.id, address, code);
  geoCache.set(key, `${wlng}${SEP}${wlat}${SEP}${displayName}`);
};

export { geocode, reverseGeocode, cacheSuggestion };
