// core/geocode/providerConfig — builds a custom geocode provider from JSON config.
import { type CompiledNormalizer, compileNormalizer } from "./normalizer.js";
import type { GeocodeProvider } from "./type.js";
import {
  interpolate,
  joinUrl,
  normalizeBaseUrl,
  providerIdentity,
  toItems,
  withParams,
} from "./util.js";
import type { ProviderConfig } from "#foliplus/config-schema.js";
import { createLogger } from "#platform/log.js";

const log = createLogger("foliplus");

/** Compile the declarative normalizer once per config object: the same CONFIG
 *  object is resolved on every operation, so a WeakMap keeps both the parse and
 *  the AST off the per-suggestion path. */
const compiledCache = new WeakMap<ProviderConfig, CompiledNormalizer>();
const compiledOf = (config: ProviderConfig): CompiledNormalizer => {
  const cached = compiledCache.get(config);
  // type-enforced: a valid ProviderConfig cannot throw between compiledOf and
  // providerCache.set, so the provider cache always answers a repeat call first.
  /* v8 ignore next */
  if (cached) return cached;
  const compiled = compileNormalizer(config.normalize ?? {}, config.id);
  compiledCache.set(config, compiled);
  return compiled;
};

/** One provider per config object. The provider owns the warn-once state for
 *  bad responses, so resolving the same CONFIG again must return the same
 *  instance instead of silently resetting the deduplication. */
const providerCache = new WeakMap<ProviderConfig, GeocodeProvider>();

/**
 * Build a `GeocodeProvider` from a declarative (JSON-serializable) config.
 * The normalizer is a closed declarative expression compiled by
 * `compileNormalizer`, which throws on malformed input.
 */
const providerFromConfig = (config: ProviderConfig): GeocodeProvider => {
  if (!config.id) throw new Error(log.msg("custom provider requires an id"));
  const cached = providerCache.get(config);
  if (cached) return cached;

  const normalizers = compiledOf(config);
  // One warning per provider and slot: a remote endpoint that keeps answering
  // a shape the spec cannot read must not flood the console on every keystroke.
  const warned = new Set<string>();
  const warnOnce = (slot: string, error: unknown): void => {
    if (warned.has(slot)) return;
    warned.add(slot);
    log.warn(`normalizer ${slot} failed for provider "${config.id}":`, error);
  };

  const buildUrl = (
    op?: ProviderConfig["suggest"],
    vars?: Record<string, string | number>,
  ): string => {
    if (!op?.url) return "";
    const template = joinUrl(baseUrl, op.url);
    // An empty vars table leaves placeholders untouched → same as the template.
    // unreachable: every provider method passes a vars table
    /* v8 ignore next */
    const interpolated = interpolate(template, vars ?? {});
    return withParams(interpolated, op.params);
  };

  const baseUrl = normalizeBaseUrl(config.base_url ?? "");

  const provider: GeocodeProvider = {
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
      const out = normalizers.suggest?.(data);
      if (!out) return [];
      if (!out.ok) {
        warnOnce("suggest", out.error);
        return [];
      }
      // A suggest normalizer may return a single item or an array of items.
      return toItems(Array.isArray(out.value) ? out.value : [out.value]);
    },
    normalizeSearch(data) {
      const out = normalizers.search?.(data);
      if (!out) return null;
      if (!out.ok) {
        warnOnce("search", out.error);
        return null;
      }
      // A search normalizer may return a single item or an array of items.
      const items = toItems(Array.isArray(out.value) ? out.value : [out.value]);
      return items[0] ?? null;
    },
    normalizeReverse(data) {
      const out = normalizers.reverse?.(data);
      if (!out) return "";
      if (!out.ok) {
        warnOnce("reverse", out.error);
        return "";
      }
      return typeof out.value === "string" ? out.value : "";
    },
  };
  providerCache.set(config, provider);
  return provider;
};

export { providerFromConfig };
