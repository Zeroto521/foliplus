// core/geocode/geocoder — Geocoding (stateful) for the foliplus runtime.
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
// Scope contract (decided 2026-12-18, option A): the state below is
// page/Figure-scoped, not per map. `foliplus.geocode` / `reverseGeocode` /
// `cacheSuggestion` come from the shared common runtime (injected once per
// page), and the one GeocodeRuntime (runtime.ts) is shared by every map on the
// page:
//   - ONE bounded cache for both directions: FIFO, 500 entries, 24h TTL,
//     bucketed by provider identity (`kind@normalizedBaseUrl`) and locale.
//   - ONE throttle clock per provider identity; the strictest throttle_ms ever
//     declared wins and requests are strictly serialized.
//   - `map.foliplus.geocodeProvider` only selects a map's DEFAULT provider; it
//     is NOT instance isolation. There is no per-map cache/queue escape hatch;
//     a test that needs isolation constructs its own GeocodeRuntime.
//   - Failures are not cached (a failed request is retried next time).
// Privacy/quota: the cache is shared across the page, so a request on one map
// can serve another; keys carry the provider identity and locale, values carry
// WGS84 coordinates and the provider's raw display name. All maps share the
// upstream quota (the reason the clock is shared). The cache is bounded; the
// per-provider tables are bounded by the number of provider identities a page
// declares. GeocodeRuntime.dispose() is the teardown seam (tests / page
// lifecycle), never a per-map action.
import { fromProviderCoords, toProviderCoords, withMapCRS } from "./mapProvider.js";
import { NOMINATIM, formatAddress } from "./nominatim.js";
import { resolveProvider } from "./registry.js";
import { type GeocodeRuntime, defaultGeocodeRuntime } from "./runtime.js";
import type { GeocodeProvider, GeocodeResult } from "./type.js";
import type { ProviderConfig } from "#foliplus/config-schema.js";
import { GEOCODE_TIMEOUT_MS, fetchWithTimeout } from "#platform/fetch.js";
import { createLogger } from "#platform/log.js";

const log = createLogger("foliplus");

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

/** Bound on the fallback warnings kept: a broken CONFIG cannot flood the
 *  console, and each distinct spec warns once. */
const WARN_LIMIT = 20;
const warnedProviderSpecs = new Set<string>();

/** A stable short label for a provider spec. A cyclic or hostile object must
 *  not turn the fallback path into a second failure. */
const describeSpec = (spec: unknown): string => {
  if (typeof spec === "string") return spec;
  try {
    return (JSON.stringify(spec) ?? String(spec)).slice(0, 120);
  } catch {
    return Object.prototype.toString.call(spec);
  }
};

/** Announce a provider spec that failed to resolve and is being replaced by
 *  the default. The fallback behaviour is unchanged; only its silence is. */
const warnProviderFallback = (spec: unknown): void => {
  if (warnedProviderSpecs.size >= WARN_LIMIT) return;
  const key = describeSpec(spec);
  if (warnedProviderSpecs.has(key)) return;
  warnedProviderSpecs.add(key);
  log.warn(`geocode provider could not be resolved (${key}); using Nominatim`);
};

/**
 * Resolve a provider spec for a map, defensively. Priority: explicit spec >
 * map default (`map.foliplus.geocodeProvider`, registered by provider-aware
 * controls) > Nominatim. Unknown ids fall back to Nominatim so a misconfigured
 * spec degrades gracefully instead of throwing mid-search, and the fallback is
 * announced once per spec. The result pairs the raw provider (cache owner,
 * WGS84) with its map-aware wrapper (request coordinates, map CRS), so callers
 * pass map-CRS coordinates and receive map-CRS results regardless of the
 * underlying API. The raw provider's `id` is identity (kind + base URL) and
 * keys every cache/queue bucket.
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
  } catch {
    warnProviderFallback(spec);
    const raw = resolveProvider();
    return { raw, mapAware: withMapCRS(raw, map) };
  }
};

/** Bind the geocoder's functions to one runtime. Not exported: the public
 *  module-level functions below are the only surface, and the runtime itself is
 *  the test seam (a test-only export would be a dead barrel export). */
const createGeocoder = (runtime: GeocodeRuntime) => {
  const throttled = <T>(provider: GeocodeProvider, fn: () => Promise<T>): Promise<T> =>
    runtime.queueOf(provider)(fn);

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
    const cached = runtime.cache.get(key);
    const notFound = localeFallback(
      code,
      "foliplus.addr_not_found",
      "Address not found",
    );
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
          runtime.cache.set(key, raw);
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
    const cached = runtime.cache.get(key);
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
          runtime.cache.set(key, `${item.lng}${SEP}${item.lat}${SEP}${raw}`);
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
   * Cache a suggestion result so searchAddress can serve it from the cache.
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
    runtime.cache.set(key, `${wlng}${SEP}${wlat}${SEP}${displayName}`);
  };

  return { cacheSuggestion, geocode, reverseGeocode };
};

// The page-level runtime is the one production binding; every map shares it.
const { cacheSuggestion, geocode, reverseGeocode } =
  createGeocoder(defaultGeocodeRuntime);

export { cacheSuggestion, geocode, reverseGeocode };
