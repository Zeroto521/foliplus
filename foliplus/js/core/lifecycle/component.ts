// core/lifecycle/component — canonical component name constants and resolver.
// Single source of truth for every foliplus component identity.
// Components use CONFIG.name (runtime, from Python) for self-reference;
// cross-component references use COMPONENTS.xxx (compile-time constant).
import { createLogger } from "#platform/log.js";

const log = createLogger("foliplus");

const COMPONENTS = {
  MeasureControl: "MeasureControl",
  ExportControl: "ExportControl",
  SearchControl: "SearchControl",
  LocateControl: "LocateControl",
  FullscreenControl: "FullscreenControl",
  LayerController: "LayerController",
  LayerControl: "LayerControl",
  HeatmapControl: "HeatmapControl",
  ScaleControl: "ScaleControl",
} as const;

/** A component in one of these modes takes exclusive ownership of the map. */
const MAP_OWNING_COMPONENTS = new Set<string>([
  COMPONENTS.MeasureControl,
  COMPONENTS.ExportControl,
  COMPONENTS.LayerControl,
]);

/** Components whose primary map-facing action is blocked by a map owner. */
const MODE_CONSUMER_COMPONENTS = new Set<string>([
  COMPONENTS.SearchControl,
  COMPONENTS.LocateControl,
]);

/** Components with no map-facing primary action to guard (display or internal). */
const MODE_EXEMPT_COMPONENTS = new Set<string>([
  COMPONENTS.LayerController,
  COMPONENTS.HeatmapControl,
  COMPONENTS.ScaleControl,
  COMPONENTS.FullscreenControl,
]);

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

/** Generate a namespaced ID for multi-instance support.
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
 * Precedence: an explicit `static componentName` on the class (how a control
 * that does not use `defineControl` declares its name) → the runtime
 * `CONFIG.name` (what `defineControl` installs on the instance) → the class
 * name (`constructor.name`, which `defineControl` pins to `CONFIG.name`) →
 * `"anonymous"` when nothing is named.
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
  if (typeof source === "string") return declaredName(source) ?? UNNAMED_COMPONENT;
  if (source === null || source === undefined) return UNNAMED_COMPONENT;
  return (
    declaredName(source.constructor.componentName) ??
    declaredName(source.config?.name) ??
    declaredName(source.constructor.name) ??
    UNNAMED_COMPONENT
  );
};

/** Runtime assertion that a CONFIG.name matches a known component.
 *  Call early in component initialization (constructor / onAdd). */
const assertComponentName = (name: string): void => {
  if (!(Object.values(COMPONENTS) as string[]).includes(name)) {
    log.error(`invalid component name: "${name}"`, {
      expected: Object.keys(COMPONENTS),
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
