// Shared setup for ui/*.test.ts — pure utility helpers.
// Each test file owns its own vi.hoisted/vi.mock/beforeEach; those are
// compile-time directives that cannot be factored out.
import { configFactoryFor } from "#test/fixture.js";
import { vi } from "vitest";
import { createScopedTranslator } from "#platform/locale.js";
import type { MeasureManager } from "#control/MeasureControl/manager/index.js";

/** A CONFIG for the measure UI with the delete-icon locale the UI renders
 *  (ComponentName-prefixed keys, like the Python bridge emits). The schema
 *  defaults come from the generated config fixture; only the locale tables
 *  are test-specific overrides. */
const makeConfig = configFactoryFor("MeasureControl", {
  locale_tables: {
    en: {
      "MeasureControl.del_all": "Delete measurement",
      "MeasureControl.del_node": "Delete point",
    },
  },
});

/** MeasureManager-shaped fake carrying its own `config` and a translator bound
 *  to it — mirroring the real manager (which binds `this.T = T` in its
 *  constructor) so the UI reads delete-icon titles through the per-instance
 *  translator, never an ambient module-level one. */
const makeMgr = (config: ComponentConfig = makeConfig()) => {
  const translator = createScopedTranslator(config);
  const T = vi.fn((key: string) => translator(key));
  const fake = {
    map: {
      on: vi.fn(),
      off: vi.fn(),
      mouseEventToContainerPoint: vi.fn(() => ({ x: 0, y: 0 })),
      dragging: { enable: vi.fn(), disable: vi.fn() },
    },
    isEditMode: true,
    config,
    T,
    registerEditOverlayCloser: vi.fn((_close: () => void, _id?: string) => () => {}),
    registerEditDragToggle: vi.fn(
      (_toggle: (enabled: boolean) => void, _id?: string) => () => {},
    ),
    registerFinalized: vi.fn((_cleanup: () => void, _id?: string) => () => {}),
    addItemLeaves: vi.fn(),
    removeItemLeaves: vi.fn(),
    refreshItemVisibility: vi.fn(),
    registerLabel: vi.fn((_marker: L.Marker, _priority: number) => () => {}),
    closeOtherEditOverlays: vi.fn(),
  };
  return fake as unknown as MeasureManager & typeof fake;
};

/** Complete `CreateLayersAPI` fake typed against the production contract, so
 *  UI attach opts can be built without per-call assertions. */
const makeFakeLayers = (): CreateLayersAPI => ({
  mainLayer: {
    addLayer: vi.fn((l: unknown) => l),
  } as unknown as L.LayerGroup,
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
