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

/** The face a mounted field exposes to consumers.
 *  - CONTRACT: the public contract itself (LayerAPI);
 *  - PUBLIC_READ: read-only query/data face - no mutating member;
 *  - PUBLIC_ACTION: a documented, validated action API;
 *  - FIRST_PARTY_INTERNAL: core runtime only; plugins must not reach it;
 *  - DATA: a plain data field owned by one control. */
type MapApiFace =
  "CONTRACT" | "PUBLIC_READ" | "PUBLIC_ACTION" | "FIRST_PARTY_INTERNAL" | "DATA";

/** The one owner table for `map.foliplus` fields. Every mount and unmount goes
 *  through the helpers below, which consult this table; a new factory must add
 *  its field here or the static guard fails. `face` is the public-exposure
 *  classification the guard checks (see test/js/guard/map-api-mount-registry). */
const MAP_API_MOUNTS = [
  {
    field: "LayerAPI",
    owners: ["core/layer/api.ts", "control/LayerControl/ui/lifecycle.ts"],
    face: "CONTRACT",
    reason: "the public layer contract itself",
  },
  {
    field: "hint",
    owners: ["core/overlay/hint.ts"],
    face: "PUBLIC_ACTION",
    reason: "UI hint actions first-party controls call",
  },
  {
    field: "events",
    owners: ["core/event/eventBus.ts"],
    face: "PUBLIC_ACTION",
    reason: "transitional full bus; the read-only facade is the target",
  },
  {
    field: "modes",
    owners: ["core/lifecycle/mode.ts"],
    face: "FIRST_PARTY_INTERNAL",
    reason: "mode coordination is core-internal",
  },
  {
    field: "interaction",
    owners: ["core/interaction/interactionManager.ts"],
    face: "FIRST_PARTY_INTERNAL",
    reason: "the shortcut registry is core-internal",
  },
  {
    field: "filterStore",
    owners: ["core/layer/runtime/filterStore.ts"],
    face: "PUBLIC_READ",
    reason: "reader projection; writes stay in the first-party runtime",
  },
  {
    field: "geocodeProvider",
    owners: ["control/SearchControl/index.ts"],
    face: "DATA",
    reason: "provider spec owned by SearchControl",
  },
] as const satisfies ReadonlyArray<{
  field: keyof MapFoliplus;
  owners: readonly string[];
  face: MapApiFace;
  reason: string;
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

export { mountMapApi, unmountMapApi };
