// core/geocode/nominatim — Nominatim URL building, address formatting, and the built-in Nominatim
// geocode provider. NOMINATIM / formatAddress are exported pure helpers;
// nominatimUrl is the internal URL builder
// imported statically by components; createNominatim builds the provider
// (URL builder + response normalizer) consumed by the registry.
import { PROVIDER_KIND } from "./kind.js";
import type { GeocodeProvider, SuggestItem } from "./type.js";
import { normalizeBaseUrl, providerIdentity } from "./util.js";
import { CRS_TYPE, getMapCrsType } from "#core/geo/coord.js";
import { isString } from "#core/value/index.js";

// ── Geocode constants ───────────────────────────────────────────
const NOMINATIM = {
  URL: "https://nominatim.openstreetmap.org",
  FORMAT: "jsonv2",
  THROTTLE_MS: 1000,
  ZOOM: 18,
};

const DEFAULT_BASE_URL = NOMINATIM.URL;

/**
 * Build a Nominatim API URL with shared parameters.
 * @param endpoint - Path like "/search", "/reverse", or "" for search
 * @param params - Additional query parameters
 * @param code - Locale code for accept-language (e.g. "en"/"zh")
 * @param base - API base URL (overridable for self-hosted instances)
 * @returns Full URL
 */
const nominatimUrl = (
  endpoint: string,
  params: Record<string, string | number | boolean> = {},
  code = "en",
  base = NOMINATIM.URL,
): string => {
  const url = new URL(endpoint || "", base);
  url.searchParams.set("format", NOMINATIM.FORMAT);
  for (const [k, v] of Object.entries(params)) {
    if (v != null) url.searchParams.set(k, String(v));
  }

  if (!url.searchParams.has("accept-language")) {
    url.searchParams.set("accept-language", code);
  }

  return url.toString();
};

/**
 * Format a Nominatim display_name into a concise address string.
 * Used by both reverseGeocode and SearchControl search results to ensure
 * consistent address formatting across the codebase.
 *
 * @param displayName - Nominatim display_name string
 * @param map - Leaflet map instance; if provided, detects
 *              domestic vs foreign CRS to determine ordering
 * @param code - Locale code (e.g. "en"/"zh"); defaults to "en"
 * @returns Formatted address
 */
const formatAddress = (displayName: string, map?: L.Map, code = "en"): string => {
  if (!displayName) return "";
  const parts = displayName
    .split(",")
    .map(s => s.trim())
    .filter(s => {
      if (!s) return false;
      // Remove pure numeric tokens (postal codes, house numbers)
      if (/^\d+$/.test(s)) return false;
      // Remove ZIP+4 and similar (12345-6789, 12345 6789)
      if (/^\d{3,}([-–—]\d{2,}|\s+\d{2,})?$/.test(s)) return false;
      // Remove short numeric+letter combos that look like postal codes (e.g. "EC1A 1BB", "10001")
      if (
        /^[A-Z0-9]{2,10}(\s+[A-Z0-9]{2,10})?$/i.test(s) &&
        s.length <= 10 &&
        /[A-Z]/.test(s) === /[0-9]/.test(s)
      ) {
        return false;
      }
      return true;
    });
  if (parts.length === 0) return "";
  // Domestic (Chinese) maps OR locale=zh: reverse order (small → large → large → small)
  // Foreign maps: keep original order
  const isChinese = (map && getMapCrsType(map) !== CRS_TYPE.WGS84) || code === "zh"; // eslint-disable-line @typescript-eslint/prefer-nullish-coalescing -- left side can be false
  if (isChinese) return parts.reverse().join(",");
  return parts.join(",");
};

/** Map a raw Nominatim element to a normalized item (returns null if invalid). */
const toItem = (r: Record<string, unknown> | null | undefined): SuggestItem | null => {
  if (!r || (r.lon ?? r.lng) == null || r.lat == null) return null;
  return {
    lng: String(r.lon ?? r.lng),
    lat: String(r.lat),
    name: isString(r.name) ? r.name : undefined,
    displayName: isString(r.display_name) ? r.display_name : "",
  };
};

/** Build the built-in Nominatim provider (URL builder + normalizer). */
const createNominatim = (baseUrl: string = DEFAULT_BASE_URL): GeocodeProvider => ({
  kind: PROVIDER_KIND.NOMINATIM,
  baseUrl: normalizeBaseUrl(baseUrl),
  id: providerIdentity(PROVIDER_KIND.NOMINATIM, baseUrl),
  throttleMs: NOMINATIM.THROTTLE_MS,
  headers: {},
  suggest(q, limit, center, code) {
    const params: Record<string, string | number> = { q, limit };
    if (center) {
      params.lon = center[0];
      params.lat = center[1];
    }
    return nominatimUrl("/search", params, code || "en", baseUrl);
  },
  search(q, code) {
    return nominatimUrl("/search", { q, limit: 1 }, code || "en", baseUrl);
  },
  reverse(lng, lat, code) {
    return nominatimUrl(
      "/reverse",
      { lon: lng, lat, zoom: NOMINATIM.ZOOM },
      code || "en",
      baseUrl,
    );
  },
  normalizeSuggest(response) {
    if (!Array.isArray(response)) return [];
    return response.map(toItem).filter((x): x is SuggestItem => x != null);
  },
  normalizeSearch(response) {
    const first = Array.isArray(response) ? response[0] : null;
    return toItem(first);
  },
  normalizeReverse(response) {
    const d = response as { display_name?: unknown } | null;
    return isString(d?.display_name) ? d.display_name : "";
  },
});

export { createNominatim, formatAddress, NOMINATIM };
