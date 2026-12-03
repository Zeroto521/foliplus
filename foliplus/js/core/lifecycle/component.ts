// core/lifecycle/component — canonical component name constants.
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
  generateId,
};
