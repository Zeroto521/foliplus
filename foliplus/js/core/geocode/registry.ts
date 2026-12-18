// core/geocode/registry — Geocode provider registry: resolves a provider spec (built-in id, built-in
// id + overrides, or a declarative custom provider) to a concrete
// `GeocodeProvider`. Pure lookup — no mutable global state.
import { PROVIDER_KIND, type ProviderKind, isProviderKind } from "./kind.js";
import { createNominatim } from "./nominatim.js";
import { createPelias } from "./pelias.js";
import { createPhoton } from "./photon.js";
import { providerFromConfig } from "./providerConfig.js";
import type { GeocodeProvider } from "./type.js";
import type { ProviderConfig } from "#foliplus/config-schema.js";
import { createLogger } from "#platform/log.js";

const log = createLogger("foliplus");

/** The create functions default `baseUrl`, so a factory call with no argument is
 *  the built-in instance and a call with one is a configured override. */
type ProviderFactory = (baseUrl?: string) => GeocodeProvider;

const BUILTIN_FACTORIES: Record<ProviderKind, ProviderFactory> = {
  [PROVIDER_KIND.NOMINATIM]: createNominatim,
  [PROVIDER_KIND.PHOTON]: createPhoton,
  [PROVIDER_KIND.PELIAS]: createPelias,
};

/** One instance per kind, created once from the factory table: the factories
 *  are the single truth, so a kind cannot exist in one table and not the other.
 *  Insertion order matches the old literal (nominatim, photon, pelias), so
 *  construction order and instance identity are unchanged. */
const BUILTIN_PROVIDERS: Record<ProviderKind, GeocodeProvider> = Object.fromEntries(
  (Object.keys(BUILTIN_FACTORIES) as ProviderKind[]).map(kind => [
    kind,
    BUILTIN_FACTORIES[kind](),
  ]),
) as Record<ProviderKind, GeocodeProvider>;

/** Overrides a built-in provider's `base_url`/`throttle_ms`/`headers` from config. */
const applyConfig = (
  provider: GeocodeProvider,
  factory: ProviderFactory,
  config: Record<string, unknown>,
): GeocodeProvider => {
  const baseUrl =
    typeof config.base_url === "string" && config.base_url !== ""
      ? config.base_url
      : undefined;
  const next = baseUrl ? factory(baseUrl) : provider;
  return {
    ...next,
    throttleMs:
      typeof config.throttle_ms === "number" ? config.throttle_ms : next.throttleMs,
    headers: {
      ...next.headers,
      ...(config.headers && typeof config.headers === "object"
        ? (config.headers as Record<string, string>)
        : {}),
    },
  };
};

/**
 * Resolve a provider spec to a concrete `GeocodeProvider`.
 *
 * - `undefined` → the built-in Nominatim provider.
 * - string → a built-in provider id; unknown ids throw.
 * - object → a declarative custom provider via `providerFromConfig`.
 * - `config` overrides `base_url`/`throttle_ms`/`headers` on a string provider.
 *
 * Identity is `kind@normalizedBaseUrl` (`providerIdentity` in util.ts): a
 * `base_url` override is a *different instance* and therefore gets its own
 * cache and throttle bucket automatically, while the same kind on the same
 * base URL shares them page-globally. The queue honors the largest
 * `throttle_ms` ever declared for an identity, so configuring the same
 * identity with different values is safe but should not be relied on. Two
 * separate accounts/quotas on one endpoint still collide by design — model
 * those as a declarative custom provider with distinct `id`s.
 */
const resolveProvider = (
  provider?: string | ProviderConfig,
  config?: Record<string, unknown> | null,
): GeocodeProvider => {
  if (typeof provider === "string") {
    if (!isProviderKind(provider)) {
      throw new Error(log.msg(`unknown geocode provider: ${provider}`));
    }
    const factory = BUILTIN_FACTORIES[provider];
    return config && Object.keys(config).length
      ? applyConfig(BUILTIN_PROVIDERS[provider], factory, config)
      : BUILTIN_PROVIDERS[provider];
  }
  if (provider && typeof provider === "object") return providerFromConfig(provider);
  return BUILTIN_PROVIDERS[PROVIDER_KIND.NOMINATIM];
};

/** Bound on the fallback warnings kept for value specs: a broken CONFIG cannot
 *  flood the console, and each distinct spec warns once. */
const WARN_LIMIT = 20;

/** Invalid provider specs already reported by the fallback paths: object specs
 *  are tracked by identity (a WeakSet lets discarded CONFIGs be collected) and
 *  string ids by value (bounded by WARN_LIMIT), so a misconfigured provider
 *  warns once per spec. */
const warnedInvalidSpecs = new WeakSet<object>();
const warnedInvalidIds = new Set<string>();

/** Human-readable label for a provider spec in a warning. A cyclic or hostile
 *  object must not turn the fallback path into a second failure. */
const providerSpecLabel = (spec: unknown): string => {
  if (typeof spec === "string") return spec;
  if (spec && typeof spec === "object") {
    try {
      const id = (spec as { id?: unknown }).id;
      if (typeof id === "string" && id !== "") return id;
      return (JSON.stringify(spec) ?? String(spec)).slice(0, 120);
    } catch {
      return Object.prototype.toString.call(spec);
    }
  }
  return "default";
};

/** Report an invalid provider spec once when a caller falls back to the
 *  built-in Nominatim provider. The fallback stays graceful, but it is no
 *  longer silent: the warning names the provider and hands the compile error
 *  to the logger as an argument, so the original object is never flattened
 *  into the message. */
const warnInvalidProvider = (spec: unknown, error: unknown): void => {
  if (spec !== null && typeof spec === "object") {
    if (warnedInvalidSpecs.has(spec)) return;
    warnedInvalidSpecs.add(spec);
  } else {
    if (warnedInvalidIds.size >= WARN_LIMIT) return;
    const key = `${typeof spec}:${String(spec)}`;
    if (warnedInvalidIds.has(key)) return;
    warnedInvalidIds.add(key);
  }
  log.warn(
    `geocode provider "${providerSpecLabel(spec)}" is invalid; falling back to nominatim`,
    error,
  );
};

export { resolveProvider, warnInvalidProvider };
