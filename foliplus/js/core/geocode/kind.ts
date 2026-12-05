// core/geocode/kind — the one vocabulary for built-in geocode provider kinds.
// The registry keys, every built-in factory's `kind`, and the identity key
// (`kind@normalizedBaseUrl`) all derive from PROVIDER_KIND, and the union type
// derives from the same table, so a kind cannot be added in a second spelling.
const PROVIDER_KIND = {
  NOMINATIM: "nominatim",
  PHOTON: "photon",
  PELIAS: "pelias",
} as const;

type ProviderKind = (typeof PROVIDER_KIND)[keyof typeof PROVIDER_KIND];

/** Narrow an arbitrary provider spec to a built-in kind (the registry throws on
 *  anything else; a declarative custom provider is an object, not a string). */
const isProviderKind = (value: string): value is ProviderKind =>
  (Object.values(PROVIDER_KIND) as readonly string[]).includes(value);

export { PROVIDER_KIND, isProviderKind };
export type { ProviderKind };
