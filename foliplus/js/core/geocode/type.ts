// core/geocode/type — Geocode provider layer: shared type definitions.
// Pure types only (no runtime logic); imported by the runtime geocoder and
// by components (e.g. SearchControl) so the provider contract lives in one place.
import type { NormalizerSpec } from "./normalizer.js";

/** A normalized geocoding result, provider-agnostic (WGS84, strings for precision). */
interface SuggestItem {
  lng: string;
  lat: string;
  name?: string;
  displayName: string;
}

/**
 * A built-in or adapted geocode provider.
 *
 * Providers are **URL builders + response normalizers, not fetchers**: each
 * caller performs its own fetch. That is what lets SearchControl use a provider
 * for its debounced/abortable suggestions while the runtime geocoder uses the
 * same provider for throttled, cached address search — request control stays
 * with the caller, URL shape and response mapping stay per-provider.
 */
interface GeocodeProvider {
  /** The provider family as authored: a built-in kind (see PROVIDER_KIND in
   *  kind.ts) or a custom provider's config `id`. Stable across a base-URL
   *  override — it names the API *shape*, not the instance. */
  kind: string;
  /** The absolute API base URL this instance talks to (`""` when every
   *  operation URL in the config is already absolute). Normalized exactly as
   *  the identity key sees it: trimmed, trailing slashes removed, case kept. */
  baseUrl: string;
  /** Identity key for the two page-global buckets: `kind@normalizedBaseUrl`.
   *  The address cache and the rate-limit queue are keyed by it, so the same
   *  kind on two base URLs gets two caches and two throttle clocks, while the
   *  same kind + base URL shares one bucket across maps and call paths. */
  id: string;
  /** Minimum ms between requests to this provider — enforced **globally**
   *  (same identity across maps and across the geocoder / suggestion paths
   *  share one clock and queue). The strictest declaration for an identity
   *  wins. */
  throttleMs: number;
  /** Extra request headers sent with every call (e.g. Photon's X-User-Agent). */
  headers: Record<string, string>;
  /** Autocomplete URL for the given query (optionally biased to `center`).
   *  Always an absolute URL, or `""` when the operation is not configured or
   *  its endpoint cannot be resolved: callers must treat `""` as "no request"
   *  and never hand it to fetch (which would request the current page). */
  suggest(
    q: string,
    limit: number,
    center: [number, number] | null,
    code: string,
  ): string;
  /** Forward-geocode URL (first hit only). Same `""` contract as `suggest`. */
  search(q: string, code: string): string;
  /** Reverse-geocode URL. Same `""` contract as `suggest`. */
  reverse(lng: number, lat: number, code: string): string;
  /** Map a raw suggest response to normalized items. */
  normalizeSuggest(response: unknown): SuggestItem[];
  /** Map a raw search response to a single normalized item. */
  normalizeSearch(response: unknown): SuggestItem | null;
  /** Map a raw reverse response to a display-name string. */
  normalizeReverse(response: unknown): string;
}

/** A resolved forward-geocode result (already in the map's CRS). */
interface GeocodeResult {
  lng: number;
  lat: number;
  displayName: string;
}

/** Declarative custom geocode provider, serialized from Python CONFIG. */
interface CustomProvider {
  /** Unique provider id (required at runtime). */
  id: string;
  base_url?: string;
  throttle_ms?: number;
  headers?: Record<string, string>;
  suggest?: { url: string; params?: Record<string, string | number> };
  search?: { url: string; params?: Record<string, string | number> };
  reverse?: { url: string; params?: Record<string, string | number> };
  normalize?: NormalizerSpec;
}

export type { CustomProvider, GeocodeProvider, GeocodeResult, SuggestItem };
