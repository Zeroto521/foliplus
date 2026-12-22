// core/geocode/util — Pure helpers for the geocode provider layer (URL templates,
// normalizers and the provider identity key).
import type { SuggestItem } from "./type.js";

const TEMPLATE_RE = /\{(\w+)\}/g;

/** Interpolate {q}/{limit}/{lon}/{lat} placeholders in a URL template. */
const interpolate = (template: string, vars: Record<string, string | number>): string =>
  template.replace(TEMPLATE_RE, (match, key: string) =>
    Object.hasOwn(vars, key) && vars[key] !== ""
      ? encodeURIComponent(String(vars[key]))
      : match,
  );

/** The page URL that relative provider URLs resolve against. Outside a DOM
 *  (unit tests in a node environment, SSR) there is no page to resolve
 *  against, so the primitive reports the URL as unusable instead of inventing
 *  an origin. */
const pageUrl = (): string =>
  typeof window === "undefined" ? "" : (window.location?.href ?? "");

/**
 * The single URL primitive of the provider layer: parse `url` as an absolute
 * URL, or resolve it against `baseUrl` when that is given and the input is
 * relative, and finally against the page URL. Returns null instead of
 * throwing for an empty/unparsable URL or an unusable explicit base, so a
 * bad provider config degrades through the caller's error path instead of
 * crashing it (and never falls through to fetching the current page).
 */
const resolveUrl = (url: string, baseUrl?: string): URL | null => {
  if (!url) return null;
  try {
    return new URL(url);
  } catch {
    // Relative (or malformed) input: resolution needs a base.
  }
  try {
    // An empty base is no base: fall back to the page URL. Spelled as an
    // explicit empty check instead of `baseUrl || pageUrl()` so the fallback
    // stays intentional rather than looking like a nullish-coalescing slip.
    const base = baseUrl === undefined || baseUrl === "" ? pageUrl() : baseUrl;
    return new URL(url, base);
  } catch {
    return null;
  }
};

/** Resolve an operation URL against an optional base URL prefix. A relative
 *  URL with no base resolves against the page URL; an unusable one yields "". */
const joinUrl = (baseUrl: string | undefined, url: string): string => {
  if (!url) return "";
  const base = baseUrl ? normalizeBaseUrl(baseUrl) : "";
  const joined = base && !resolveUrl(url) ? `${base}/${url.replace(/^\/+/, "")}` : url;
  return resolveUrl(joined, base === "" ? undefined : base)?.toString() ?? "";
};

/** Trim a base URL and strip trailing slashes so two spellings of the same
 *  endpoint ("https://x.example.com" and "https://x.example.com/") hash to one
 *  identity. Case is preserved: an API host is case-insensitive, but the path
 *  of a self-hosted base URL is not, so folding case would merge two
 *  genuinely different instances. */
const normalizeBaseUrl = (baseUrl: string): string =>
  baseUrl.trim().replace(/\/+$/, "");

/** Identity key for a provider instance: kind + normalized base URL. The
 *  geocoder cache and the rate-limit queue are keyed by this string, so a
 *  built-in provider pointed at `base_url` gets its own bucket instead of
 *  sharing the public instance's cache and throttle clock. Pure and total —
 *  the empty base URL (absolute-URL custom provider) still yields a stable
 *  key (`kind@`). */
const providerIdentity = (kind: string, baseUrl: string): string =>
  `${kind}@${normalizeBaseUrl(baseUrl)}`;

/** Append static params to a URL (null/undefined values are skipped). The URL
 *  is resolved to absolute first (page URL as base); "" means it was empty or
 *  unusable, so callers must never fetch the result. */
const withParams = (url: string, params?: Record<string, string | number>): string => {
  const parsed = resolveUrl(url);
  if (!parsed) return "";
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v != null) parsed.searchParams.set(k, String(v));
  }
  return parsed.toString();
};

/** The error reported when a provider operation cannot produce a request URL
 *  (operation not configured, or its endpoint unparsable). Shared by the
 *  runtime geocoder and SearchControl so both degrade with one diagnosis. */
const noRequestUrlError = (providerKind: string): Error =>
  new Error(`[foliplus] geocode provider "${providerKind}" produced no request URL`);

/** Coerce an arbitrary value into a `SuggestItem[]` (drops non-array results
 *  and entries whose coordinate strings are not numeric — a malformed custom
 *  normalizer must not poison downstream CRS conversion with NaN). */
const toItems = (value: unknown): SuggestItem[] => {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (v): v is SuggestItem =>
      v != null &&
      typeof v === "object" &&
      Object.hasOwn(v, "lng") &&
      Object.hasOwn(v, "lat") &&
      Object.hasOwn(v, "display_name") &&
      !Number.isNaN(parseFloat(v.lng as string)) &&
      !Number.isNaN(parseFloat(v.lat as string)),
  );
};

/**
 * Map a GeoJSON FeatureCollection (Photon/Pelias both return one) to
 * `SuggestItem[]`. `displayNameOf` builds the display string from the
 * feature's `properties`.
 */
const featuresToItems = (
  data: unknown,
  displayNameOf: (props: Record<string, unknown>) => string,
): SuggestItem[] => {
  const features = (data as { features?: unknown })?.features;
  if (!Array.isArray(features)) return [];
  const out: SuggestItem[] = [];
  for (const f of features as Array<{
    geometry?: { coordinates?: unknown };
    properties?: Record<string, unknown>;
  }>) {
    const coords = f?.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;
    const props = f?.properties ?? {};
    out.push({
      lng: String(coords[0]),
      lat: String(coords[1]),
      name: typeof props.name === "string" ? props.name : undefined,
      display_name: displayNameOf(props),
    });
  }
  return out;
};

export {
  featuresToItems,
  interpolate,
  joinUrl,
  noRequestUrlError,
  normalizeBaseUrl,
  providerIdentity,
  toItems,
  withParams,
};
