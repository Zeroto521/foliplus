// Shared setup for ui/*.test.ts — pure utility helpers.
// Each test file owns its own vi.hoisted/vi.mock/beforeEach; those are
// compile-time directives that cannot be factored out.
import { configFactoryFor, makeControlEnv } from "#test/fixture.js";
import { makeManager } from "../fixture.js";
import RealLeaflet from "leaflet";
import { vi } from "vitest";

/** A CONFIG for the measure UI with the delete-icon locale the UI renders
 *  (ComponentName-prefixed keys, like the Python bridge emits). The schema
 *  defaults come from the generated config fixture; only the locale tables
 *  are test-specific overrides. */
const makeConfig = configFactoryFor("MeasureControl", {
  localeTables: {
    en: {
      "MeasureControl.delete_all": "Delete measurement",
      "MeasureControl.delete_node": "Delete point",
    },
  },
});

/** Real MeasureManager carrying its own `config` and a translator bound to
 *  it — the constructor binds `this.translate = translate` from the env, so the UI reads
 *  delete-icon titles through the per-instance translator, never an ambient
 *  module-level one. The register* seams the UI tests assert on are replaced
 *  with signature-typed spies (matching the production method signatures);
 *  `map.on/off` are spied on the fixture map for the click-binding asserts. */
const makeMgr = (config: ComponentConfig = makeConfig()) => {
  const env = makeControlEnv(config);
  const { manager } = makeManager({ env });
  const translate = vi.spyOn(manager, "translate");
  const registerEditOverlayCloser = vi
    .spyOn(manager, "registerEditOverlayCloser")
    .mockReturnValue(() => {});
  const registerEditDragToggle = vi
    .spyOn(manager, "registerEditDragToggle")
    .mockReturnValue(() => {});
  const registerFinalized = vi
    .spyOn(manager, "registerFinalized")
    .mockReturnValue(() => {});
  const addItemLeaves = vi.spyOn(manager, "addItemLeaves");
  const removeItemLeaves = vi.spyOn(manager, "removeItemLeaves");
  const refreshItemVisibility = vi.spyOn(manager, "refreshItemVisibility");
  const registerLabel = vi.spyOn(manager, "registerLabel").mockReturnValue(() => {});
  const closeOtherEditOverlays = vi.spyOn(manager, "closeOtherEditOverlays");
  // The constructor already bound its own map handlers through these spies'
  // targets; wrap them so later attach-time registrations are recorded too.
  vi.spyOn(manager.map, "on");
  vi.spyOn(manager.map, "off");
  manager.isEditMode = true;
  // The root fixture's makeManager rewrites window.L's factories (marker/
  // circleMarker/…) for manager tests; the UI attach paths build nodes
  // through installStubs' versions, so restore them after construction.
  installStubs();
  return Object.assign(manager, {
    translate,
    registerEditOverlayCloser,
    registerEditDragToggle,
    registerFinalized,
    addItemLeaves,
    removeItemLeaves,
    refreshItemVisibility,
    registerLabel,
    closeOtherEditOverlays,
  });
};

/** Complete `LayersHandle` fake typed against the production contract, so
 *  UI attach opts can be built without per-call assertions. `mainLayer` is a
 *  real Leaflet `LayerGroup` — captured once at module load from the real
 *  library before `installStubs()` replaces `window.L` (whose stub has no
 *  such class) — so the factory stays synchronous with no cast. */
const realMainLayer = new RealLeaflet.LayerGroup();
const makeFakeLayers = (): LayersHandle => ({
  mainLayer: realMainLayer,
  addLayer: vi.fn((l: L.Layer) => l),
  removeLayer: vi.fn(),
  clearLayers: vi.fn(),
  register: vi.fn(),
  unregister: vi.fn(),
  registered: vi.fn(() => true),
  bringToFront: vi.fn(),
});

/** Install the window.L and globalThis.turf stubs every ui test needs.
 *  Call from beforeEach (after vi.clearAllMocks) — the mocks are fresh
 *  per test so each test can inspect `window.L.<factory>.mock.calls`. */
const installStubs = () => {
  window.L = {
    marker: vi.fn(() => ({
      getElement: vi.fn(() => null),
      on: vi.fn(),
      off: vi.fn(),
      setLatLng: vi.fn(),
    })),
    // buildNode builds L.CircleMarker nodes (shared with the edit-mode node
    // markers and the center dot); stub it so polygon-mode UI tests reach
    // rebuildCentroid.
    circleMarker: vi.fn(() => ({
      getElement: vi.fn(() => null),
      on: vi.fn(),
      off: vi.fn(),
      setLatLng: vi.fn(),
      getLatLng: vi.fn(() => ({ lat: 0, lng: 0 })),
    })),
    latLng: vi.fn((lat: number, lng: number) => ({ lat, lng })),
    divIcon: vi.fn(() => ({})),
    DomEvent: { stopPropagation: vi.fn() },
  };
  globalThis.turf = {
    point: (coords: unknown) => ({ coords }),
    distance: vi.fn(() => 100),
    bearing: vi.fn(() => 45),
    midpoint: vi.fn(() => ({
      geometry: { coordinates: [0, 0] },
    })),
    area: vi.fn(() => 1000),
    polygon: vi.fn(rings => ({
      type: "Feature",
      geometry: { type: "Polygon", coordinates: rings },
    })),
  };
};

export { installStubs, makeConfig, makeFakeLayers, makeMgr };
