// core/geocode/providerConfig — builds a custom geocode provider from JSON config.
import type { GeocodeProvider } from "./type.js";
import {
  interpolate,
  joinUrl,
  normalizeBaseUrl,
  providerIdentity,
  safeEval,
  toItems,
  withParams,
} from "./util.js";
import type { ProviderConfig } from "#foliplus/config-schema.js";
import { createLogger } from "#platform/log.js";

const log = createLogger("foliplus");

/**
 * Build a `GeocodeProvider` from a declarative (JSON-serializable) config.
 * Normalizer sources are eval'd via `safeEval`, which throws on malformed input.
 */
const providerFromConfig = (config: ProviderConfig): GeocodeProvider => {
  if (!config.id) throw new Error(log.msg("custom provider requires an id"));

  const norm = config.normalize ?? {};
  const normalizeSuggestFn = norm.suggest ? safeEval(norm.suggest) : null;
  const normalizeSearchFn = norm.search ? safeEval(norm.search) : null;
  const normalizeReverseFn = norm.reverse ? safeEval(norm.reverse) : null;

  const buildUrl = (
    op?: ProviderConfig["suggest"],
    vars?: Record<string, string | number>,
  ): string => {
    if (!op?.url) return "";
    const template = joinUrl(baseUrl, op.url);
    // An empty vars table leaves placeholders untouched → same as the template.
    const interpolated = interpolate(template, vars ?? {});
    return withParams(interpolated, op.params);
  };

  const baseUrl = normalizeBaseUrl(config.base_url ?? "");

  return {
    kind: config.id,
    baseUrl,
    id: providerIdentity(config.id, baseUrl),
    throttleMs: config.throttle_ms ?? 1000,
    headers: config.headers ?? {},
    // Template placeholders use the API-conventional `lon`/`lat` names (the
    // config author mirrors the geocoding API's docs); foliplus' own internal
    // signatures use `lng` consistently — the two are kept distinct on purpose.
    suggest(q, limit, center, code) {
      return buildUrl(config.suggest, {
        q,
        limit,
        lon: center ? center[0] : "",
        lat: center ? center[1] : "",
        code,
        lang: code,
      });
    },
    search(q, code) {
      return buildUrl(config.search, { q, limit: 1, code, lang: code });
    },
    reverse(lng, lat, code) {
      return buildUrl(config.reverse, { lon: lng, lat, code, lang: code });
    },
    normalizeSuggest(data) {
      if (!normalizeSuggestFn) return [];
      const out = normalizeSuggestFn(data);
      // A suggest normalizer may return a single item or an array of items.
      return toItems(Array.isArray(out) ? out : [out]);
    },
    normalizeSearch(data) {
      if (!normalizeSearchFn) return null;
      const out = normalizeSearchFn(data);
      // A search normalizer may return a single item or an array of items.
      const items = toItems(Array.isArray(out) ? out : [out]);
      return items[0] ?? null;
    },
    normalizeReverse(data) {
      if (!normalizeReverseFn) return "";
      const out = normalizeReverseFn(data);
      return typeof out === "string" ? out : "";
    },
  };
};

export { providerFromConfig };
