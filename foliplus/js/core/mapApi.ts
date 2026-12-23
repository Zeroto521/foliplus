// core/mapApi — the single owner of the per-map `map.foliplus` namespace seed.
//
// Four factories build that namespace piecemeal (ensureHint / ensureEvents /
// ensureLayerAPI / ensureInteraction... modes/interaction are WeakMap-only and
// never mounted), each adding only its own
// member, yet the rest of the codebase calls `map.foliplus!.hint.set(...)`
// without narrowing. Keeping the interface's members required is what makes
// those call sites sound — making them optional would turn every one into a
// TS2722. This module is where the one necessary lie lives, and it is a leaf:
// nothing else in core imports it, so all five factories can share the seed
// without introducing a cycle.

import { createLogger } from "#platform/log.js";

const log = createLogger("mapApi");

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
 *  - DATA: a plain data field owned by one control.
 *  Core-internal managers (modes, interaction) are NOT mounts at all: they
 *  live in core WeakMaps and are reachable only through core action imports. */
type MapApiFace = "CONTRACT" | "PUBLIC_READ" | "PUBLIC_ACTION" | "DATA";

/** Members `MapFoliplus` declares that no factory mounts: the host injects
 *  them (an embedding page or a test assigns them directly). The guard in
 *  test/js/guard/map-api-mount-registry asserts `MapFoliplus`'s members are
 *  exactly the mount table's fields plus this union, so a new member must be
 *  classified one way or the other. `onError` is the per-map diagnostic hook
 *  documented in layer-api.md; it is not a mount and must not become one.
 *
 *  Type-only on purpose: the classification is a compile-time fact, so a
 *  runtime value would be dead weight in every bundle (and a value only the
 *  guard reads is a dead export). */
type HostInjectedField = "onError";

/** The one owner table for `map.foliplus` fields. Every mount and unmount goes
 *  through the helpers below, which consult this table; a new factory must add
 *  its field here or the static guard fails. `face` is the public-exposure
 *  classification the guard checks (see test/js/guard/map-api-mount-registry).
 *  The field type excludes the host-injected members at compile time, so a
 *  hook like `onError` can never be mounted by accident. */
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
    doc: "doc/source/guide/layer-api.md#hint-actions",
  },
  {
    field: "events",
    owners: ["core/event/eventBus.ts"],
    face: "PUBLIC_READ",
    reason: "third parties subscribe only; emit/publish stay on the internal bus",
  },
  {
    field: "registerOwner",
    owners: ["core/controlIdentity.ts"],
    face: "PUBLIC_ACTION",
    reason:
      "third-party event owners register a namespace and receive a typed capability",
    doc: "doc/source/guide/event-bus.md#registering-an-event-owner",
  },
  {
    field: "geocodeProvider",
    owners: ["control/SearchControl/index.ts"],
    face: "DATA",
    reason: "provider spec owned by SearchControl",
  },
] as const satisfies ReadonlyArray<{
  field: Exclude<keyof MapFoliplus, HostInjectedField>;
  owners: readonly string[];
  face: MapApiFace;
  reason: string;
  doc?: string;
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
    throw new Error(log.msg(`unregistered map API field: ${field}`));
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
    throw new Error(log.msg(`unregistered map API field: ${field}`));
  }
  if (replacement === undefined) Reflect.deleteProperty(ensureMapFoliplus(map), field);
  else Object.assign(ensureMapFoliplus(map), { [field]: replacement });
};

export { mountMapApi, unmountMapApi };
