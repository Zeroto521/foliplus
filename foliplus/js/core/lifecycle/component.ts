// core/lifecycle/component — canonical component name constants and resolver.
// The roster is a generated projection of the Python control set (see
// componentRegistry.ts); components use CONFIG.name (runtime, from Python) for
// self-reference, cross-component references use COMPONENTS.xxx.
import { COMPONENTS } from "./componentRegistry.js";
import { createLogger } from "#platform/log.js";
import { isString } from "#platform/string.js";

const log = createLogger("lifecycle");

/** Every shipped component's canonical name, for own-property membership. */
const COMPONENT_NAMES: ReadonlySet<string> = new Set(Object.keys(COMPONENTS));

/** How a component participates in the cross-component mode lock.
 *
 *  One record is the whole classification: the `satisfies` below makes the
 *  table exhaustive over the roster (a new component without a role is a
 *  typecheck error, a role naming an unregistered component too), so the
 *  three sets can be a projection instead of three hand-kept memberships. */
const MODE_ROLE_KIND = {
  OWNER: "owner",
  CONSUMER: "consumer",
  EXEMPT: "exempt",
} as const;
type ModeRole = (typeof MODE_ROLE_KIND)[keyof typeof MODE_ROLE_KIND];
const MODE_ROLE = {
  ExportControl: MODE_ROLE_KIND.OWNER,
  FullscreenControl: MODE_ROLE_KIND.EXEMPT,
  HeatmapControl: MODE_ROLE_KIND.EXEMPT,
  LayerControl: MODE_ROLE_KIND.OWNER,
  LocateControl: MODE_ROLE_KIND.CONSUMER,
  MeasureControl: MODE_ROLE_KIND.OWNER,
  ScaleControl: MODE_ROLE_KIND.EXEMPT,
  SearchControl: MODE_ROLE_KIND.CONSUMER,
} as const satisfies Record<keyof typeof COMPONENTS, ModeRole>;

/** The roster split by role. `owner` takes exclusive map ownership; a
 *  `consumer` is blocked by an owner; `exempt` has no map-facing primary
 *  action to guard. */
const componentsWithRole = (role: ModeRole): ReadonlySet<string> =>
  new Set(
    (Object.keys(MODE_ROLE) as Array<keyof typeof MODE_ROLE>).filter(
      name => MODE_ROLE[name] === role,
    ),
  );

/** A component in one of these modes takes exclusive ownership of the map. */
const MAP_OWNING_COMPONENTS = componentsWithRole(MODE_ROLE_KIND.OWNER);

/** Components whose primary map-facing action is blocked by a map owner. */
const MODE_CONSUMER_COMPONENTS = componentsWithRole(MODE_ROLE_KIND.CONSUMER);

/** Components with no map-facing primary action to guard (display or internal). */
const MODE_EXEMPT_COMPONENTS = componentsWithRole(MODE_ROLE_KIND.EXEMPT);

const MODE_PARTICIPANTS = new Set<string>([
  ...MAP_OWNING_COMPONENTS,
  ...MODE_CONSUMER_COMPONENTS,
]);

/** Every other participant is blocked while an owner holds the map. */
const blockedComponentsFor = (owner: string): string[] =>
  MAP_OWNING_COMPONENTS.has(owner)
    ? [...MODE_PARTICIPANTS].filter(
        name => name !== owner && !MODE_EXEMPT_COMPONENTS.has(name),
      )
    : [];

/** Generate a namespaced ID for an explicit multi-instance owner (the
 *  namespace is the instance id).
 *  e.g. generateId("foliplus_measure", "a") → "foliplus_measure_a". */
const generateId = (prefix: string, namespace?: string): string =>
  namespace ? `${prefix}_${namespace}` : prefix;

/** The payload name of a component that declared nothing and has no class
 *  name: an anonymous control is still reported as some component. */
const UNNAMED_COMPONENT = "anonymous";

/** What a payload producer can know about a component's identity: the runtime
 *  config name, an explicit class-level declaration, and the class itself. */
interface ComponentNameSource {
  readonly config?: { readonly name?: string };
  readonly constructor: {
    readonly name?: string;
    readonly componentName?: string;
  };
}

/** One non-empty trimmed name, or undefined for a missing/blank candidate. */
const declaredName = (candidate: string | undefined): string | undefined => {
  const name = candidate?.trim();
  return name ? name : undefined;
};

/**
 * The one component-name resolver for event payloads.
 *
 * Precedence: the runtime `CONFIG.name` (what `defineControl` installs on the
 * instance, and the key every per-map registry uses) → an explicit
 * `static componentName` on the class (the fallback for a control that does
 * not use `defineControl`, so it has no CONFIG.name) → `"anonymous"` when
 * nothing is named. The class name is deliberately not a source: the release
 * build minifies it (`keepNames` is dev-only), so it is not a stable identity.
 *
 * A string is a name the caller already resolved (the mode registry's
 * argument): it is trimmed, and a blank one reads as `"anonymous"` instead of
 * silently becoming an empty key.
 *
 * Pure: it reads only its argument. No DOM, no global state.
 */
const componentNameOf = (
  source: ComponentNameSource | string | null | undefined,
): string => {
  if (isString(source)) return declaredName(source) ?? UNNAMED_COMPONENT;
  if (source === null || source === undefined) return UNNAMED_COMPONENT;
  return (
    declaredName(source.config?.name) ??
    declaredName(source.constructor.componentName) ??
    UNNAMED_COMPONENT
  );
};

/** Runtime assertion that a CONFIG.name matches a known component.
 *  Call early in component initialization (constructor / onAdd). */
const assertComponentName = (name: string): void => {
  if (!COMPONENT_NAMES.has(name)) {
    log.error(`invalid component name: "${name}"`, {
      expected: [...COMPONENT_NAMES],
    });
  }
};

export {
  COMPONENTS,
  MAP_OWNING_COMPONENTS,
  blockedComponentsFor,
  assertComponentName,
  componentNameOf,
  generateId,
};
