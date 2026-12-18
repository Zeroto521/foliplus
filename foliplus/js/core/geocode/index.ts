// core/geocode — pluggable geocode provider layer (pure) + the stateful
// geocoder singleton (cache + per-provider throttle queues). The singleton is
// page-wide by design; map.foliplus.geocodeProvider only picks a default, so
// see geocoder.ts head for the sharing/escape-hatch contract.
export type * from "./type.js";
export * from "./util.js";
export { withMapCRS } from "./mapProvider.js";
export { compileNormalizer } from "./normalizer.js";
export type { NormalizerSpec } from "./normalizer.js";
export { PROVIDER_KIND, isProviderKind } from "./kind.js";
export type { ProviderKind } from "./kind.js";
export { resolveProvider, warnInvalidProvider } from "./registry.js";
export { createNominatim, formatAddress } from "./nominatim.js";
export { createPhoton } from "./photon.js";
export { createPelias } from "./pelias.js";
export { createThrottleQueue } from "./rateLimit.js";
export { GeocodeRuntime, lastRequestAt, markRequest } from "./runtime.js";
export { cacheSuggestion, geocode, reverseGeocode } from "./geocoder.js";
