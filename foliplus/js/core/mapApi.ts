// core/mapApi — the single owner of the per-map `map.foliplus` namespace seed.
//
// Five factories build that namespace piecemeal (ensureHint / ensureEvents /
// ensureModes / ensureLayerAPI / ensureInteraction), each adding only its own
// member, yet the rest of the codebase calls `map.foliplus!.hint.set(...)`
// without narrowing. Keeping the interface's members required is what makes
// those call sites sound — making them optional would turn every one into a
// TS2722. This module is where the one necessary lie lives, and it is a leaf:
// nothing else in core imports it, so all five factories can share the seed
// without introducing a cycle.

/**
 * Seed the per-map namespace when absent and return it.
 *
 * The `LayerAPI: null` entry exists only so the empty object typechecks. Every
 * real caller reaches `LayerAPI` through `ensureLayerAPI`, which replaces the
 * null — nothing reads the seed value. See `MapFoliplus` in type/global.d.ts.
 */
const ensureMapFoliplus = (map: L.Map): MapFoliplus => {
  map.foliplus ??= {
    LayerAPI: null!,
    // Inert until `ensureHint` replaces it: a hint call before the control
    // bootstrap (or on a map whose control never ran) is a no-op, not a crash.
    hint: {
      set: () => void 0,
      clear: () => void 0,
      registerIcon: () => void 0,
    },
  } as unknown as MapFoliplus;
  return map.foliplus;
};

/** The one owner table for `map.foliplus` fields. Every mount and unmount goes
 *  through the helpers below, which consult this table; a new factory must add
 *  its field here or the static guard fails. */
const MAP_API_MOUNTS = [
  {
    field: "LayerAPI",
    owners: ["core/layer/api.ts", "control/LayerControl/controller.ts"],
  },
  { field: "hint", owners: ["core/overlay/hint.ts"] },
  { field: "events", owners: ["core/event/eventBus.ts"] },
  { field: "modes", owners: ["core/lifecycle/mode.ts"] },
  { field: "interaction", owners: ["core/interaction/interactionManager.ts"] },
  { field: "filterStore", owners: ["core/layer/filterStore.ts"] },
  { field: "geocodeProvider", owners: ["control/SearchControl/index.ts"] },
  { field: "debug", owners: ["control/LayerControl/controller.ts"] },
] as const satisfies ReadonlyArray<{
  field: keyof MapFoliplus;
  owners: readonly string[];
}>;

type MapApiField = (typeof MAP_API_MOUNTS)[number]["field"];

const isMapApiField = (field: string): field is MapApiField =>
  MAP_API_MOUNTS.some(entry => entry.field === field);

/** Mount one registered field. The runtime check is guard teeth for callers
 *  that bypass the type (the static guard catches source-level bypasses). */
const mountMapApi = <K extends MapApiField>(
  map: L.Map,
  field: K,
  value: MapFoliplus[K],
): MapFoliplus[K] => {
  if (!isMapApiField(field)) {
    throw new Error(`unregistered map API field: ${field}`);
  }
  Object.assign(ensureMapFoliplus(map), { [field]: value });
  return value;
};

/** Unmount one registered field, optionally restoring a seed/replacement. */
const unmountMapApi = <K extends MapApiField>(
  map: L.Map,
  field: K,
  replacement?: MapFoliplus[K],
): void => {
  if (!isMapApiField(field)) {
    throw new Error(`unregistered map API field: ${field}`);
  }
  if (replacement === undefined) Reflect.deleteProperty(ensureMapFoliplus(map), field);
  else Object.assign(ensureMapFoliplus(map), { [field]: replacement });
};

export { ensureMapFoliplus, mountMapApi, unmountMapApi };
