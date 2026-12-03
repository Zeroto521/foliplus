// core/geocode/registry — Geocode provider registry: resolves a provider spec (built-in id, built-in
// id + overrides, or a declarative custom provider) to a concrete
// `GeocodeProvider`. Pure lookup — no mutable global state.
import { createNominatim } from "./nominatim.js";
import { createPelias } from "./pelias.js";
import { createPhoton } from "./photon.js";
import { providerFromConfig } from "./providerConfig.js";
import type { GeocodeProvider } from "./type.js";
import type { ProviderConfig } from "#foliplus/config-schema.js";
import { createLogger } from "#platform/log.js";

const log = createLogger("foliplus");

type ProviderFactory = (baseUrl: string) => GeocodeProvider;

const BUILTIN_FACTORIES: Record<string, ProviderFactory> = {
  nominatim: createNominatim,
  photon: createPhoton,
  pelias: createPelias,
};

const BUILTIN_PROVIDERS: Record<string, GeocodeProvider> = {
  nominatim: createNominatim(),
  photon: createPhoton(),
  pelias: createPelias(),
};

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
 * Rate limiting is shared **per provider id, page-globally**: all callers of
 * the same id (across maps and across the geocoder / suggestion paths) go
 * through one throttle queue and one request-timestamp clock. The queue
 * honors the largest `throttle_ms` ever declared for the id, so configuring
 * the same id with different values is safe but should not be relied on —
 * give each distinct API instance (different `base_url`/throttle) its own id.
 */
const resolveProvider = (
  provider?: string | ProviderConfig,
  config?: Record<string, unknown> | null,
): GeocodeProvider => {
  if (typeof provider === "string") {
    const factory = BUILTIN_FACTORIES[provider];
    if (!factory) {
      throw new Error(log.msg(`unknown geocode provider: ${provider}`));
    }
    return config && Object.keys(config).length
      ? applyConfig(BUILTIN_PROVIDERS[provider], factory, config)
      : BUILTIN_PROVIDERS[provider];
  }
  if (provider && typeof provider === "object") return providerFromConfig(provider);
  return BUILTIN_PROVIDERS.nominatim;
};

export { BUILTIN_PROVIDERS, resolveProvider };
