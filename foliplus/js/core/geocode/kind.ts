// core/geocode/kind — the one vocabulary for built-in geocode provider kinds.
// The registry keys, every built-in factory's `kind`, and the identity key
// (`kind@normalizedBaseUrl`) all derive from PROVIDER_KIND, and the union type
// derives from the same table, so a kind cannot be added in a second spelling.
import type { GeocodeProvider } from "./type.js";

const PROVIDER_KIND = {
  NOMINATIM: "nominatim",
  PHOTON: "photon",
  PELIAS: "pelias",
} as const;

type ProviderKind = (typeof PROVIDER_KIND)[keyof typeof PROVIDER_KIND];

/** Narrow an arbitrary provider spec to a built-in kind (the registry throws on
 *  anything else; a declarative custom provider is an object, not a string). */
const isProviderKind = (value: string): value is ProviderKind =>
  Object.values(PROVIDER_KIND).some(kind => kind === value);

/** One instance per declared kind, built from a factory table. The table and
 *  the vocabulary are checked together: a kind with no factory, or a factory
 *  for an unknown kind, throws instead of building a half table. Pure over the
 *  injected tables so both directions are RED in the test; typecheck alone
 *  would stop the first case in TS but not a cast or a JS caller. */
const builtinProviders = (
  factories: Readonly<Record<string, (baseUrl?: string) => GeocodeProvider>>,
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
    throw new Error(`geocode registry: ${problems.join("; ")}`);
  }
  return Object.fromEntries(kinds.map(kind => [kind, factories[kind]!()])) as Record<
    ProviderKind,
    GeocodeProvider
  >;
};

export { PROVIDER_KIND, builtinProviders, isProviderKind };
export type { ProviderKind };
