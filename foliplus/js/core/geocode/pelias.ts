// core/geocode/pelias — Built-in Pelias provider (Mapzen-style geocoding API).
import { PROVIDER_KIND } from "./kind.js";
import type { GeocodeProvider, SuggestItem } from "./type.js";
import { featuresToItems, normalizeBaseUrl, providerIdentity } from "./util.js";
import { isNonEmptyString, isString } from "#core/value/index.js";

const DEFAULT_BASE_URL = "https://api.demo.pelias.io";

/** Pelias `properties.label` is the preferred display string. */
const peliasDisplayName = (props: Record<string, unknown>): string => {
  if (isNonEmptyString(props.label)) return props.label;
  if (isString(props.name)) return props.name;
  return "";
};

const createPelias = (baseUrl: string = DEFAULT_BASE_URL): GeocodeProvider => {
  const suggest = (
    q: string,
    limit: number,
    center: [number, number] | null,
    code: string,
  ): string => {
    const url = new URL("/v1/autocomplete", baseUrl);
    url.searchParams.set("text", q);
    url.searchParams.set("size", String(limit));
    if (center) {
      // Pelias autocomplete bias uses `focus.point`.
      url.searchParams.set("focus.point.lon", String(center[0]));
      url.searchParams.set("focus.point.lat", String(center[1]));
    }
    if (code) url.searchParams.set("lang", code);
    return url.toString();
  };

  const normalizeSuggest = (response: unknown): SuggestItem[] =>
    featuresToItems(response, peliasDisplayName);

  return {
    kind: PROVIDER_KIND.PELIAS,
    baseUrl: normalizeBaseUrl(baseUrl),
    id: providerIdentity(PROVIDER_KIND.PELIAS, baseUrl),
    throttleMs: 250,
    headers: {},
    suggest,
    search(q, code) {
      const url = new URL("/v1/search", baseUrl);
      url.searchParams.set("text", q);
      url.searchParams.set("size", "1");
      if (code) url.searchParams.set("lang", code);
      return url.toString();
    },
    reverse(lng, lat, code) {
      const url = new URL("/v1/reverse", baseUrl);
      url.searchParams.set("point.lon", String(lng));
      url.searchParams.set("point.lat", String(lat));
      if (code) url.searchParams.set("lang", code);
      return url.toString();
    },
    normalizeSuggest,
    normalizeSearch(response) {
      return normalizeSuggest(response)[0] ?? null;
    },
    normalizeReverse(response) {
      return normalizeSuggest(response)[0]?.displayName ?? "";
    },
  };
};

export { createPelias };
