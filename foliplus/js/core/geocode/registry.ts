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
 *  Insertion order follows the vocabulary (nominatim, photon, pelias), so
 *  construction order and instance identity are unchanged.
 *
 *  The table and the vocabulary are checked together at construction: a kind
 *  with no factory, or a factory for an unknown kind, throws instead of
 *  building a half table. The check is a pure function of the two injected
 *  tables so the test can prove both directions RED; typecheck alone would
 *  stop the first case but not a cast or a JS caller. */
const builtinProviders = (
  factories: Readonly<Record<string, ProviderFactory>> = BUILTIN_FACTORIES,
  kinds: readonly ProviderKind[] = Object.values(PROVIDER_KIND),
): Record<ProviderKind, GeocodeProvider> => {
  const keyed = new Set(Object.keys(factories));
  const declared = new Set<string>(kinds);
  const problems = [
    ...[...declared]
      .filter(kind => !keyed.has(kind))
      .map(kind => `missing factory: ${kind}`),
    ...[...keyed]
      .filter(kind => !declared.has(kind))
      .map(kind => `unknown kind: ${kind}`),
  ];
  if (problems.length > 0) {
    throw new Error(log.msg(`geocode registry: ${problems.join("; ")}`));
  }
  return Object.fromEntries(kinds.map(kind => [kind, factories[kind]!()])) as Record<
    ProviderKind,
    GeocodeProvider
  >;
};

const BUILTIN_PROVIDERS: Record<ProviderKind, GeocodeProvider> = builtinProviders();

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

export { builtinProviders, resolveProvider };
