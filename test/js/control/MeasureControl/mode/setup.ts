// Shared Leaflet + turf mock setup for MeasureControl mode tests.
// Each test file imports initMocks and calls it inside beforeEach.
import { asDouble } from "#test/fixture.js";
import { makeControlEnv } from "../fixture.js";
import { vi } from "vitest";
import type { ControlEnv } from "#core/lifecycle/index.js";
import { createTimers } from "#platform/timer.js";
import { isDragSyntheticClick } from "#control/MeasureControl/edit.js";
import type { MeasureManager } from "#control/MeasureControl/manager/index.js";

/** Standalone env for tests that hit static mode methods (toGeoFeature,
 * getNameLabel) or call Util helpers that read env directly. */
export function makeEnv(): ControlEnv {
  window.CONFIG = { ...window.CONFIG, name: "MeasureControl", localeCode: "en" };
  return makeControlEnv();
}

export function initMocks() {
  // Consume any pending drag-synthetic-click flag so a prior test's drag end
  // doesn't leak into the next test's click handler.
  isDragSyntheticClick();

  window.L.circleMarker = vi.fn(() => ({
    bringToFront: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    setLatLng: vi.fn(),
    getLatLng: vi.fn(() => ({ lat: 31, lng: 121 })),
    getElement: vi.fn(() => null),
  }));

  window.L.polyline = vi.fn(() => ({
    addLatLng: vi.fn(),
    setLatLngs: vi.fn(),
    getElement: vi.fn(() => null),
    on: vi.fn(),
    off: vi.fn(),
  }));

  window.L.polygon = vi.fn(() => ({
    setLatLngs: vi.fn(),
    getElement: vi.fn(() => null),
    on: vi.fn(),
    off: vi.fn(),
  }));

  window.L.circle = vi.fn(() => ({
    setRadius: vi.fn(),
    getRadius: vi.fn(() => 1000),
    setLatLng: vi.fn(),
    getLatLng: vi.fn(() => ({ lat: 31, lng: 121 })),
    getElement: vi.fn(() => null),
    on: vi.fn(),
    off: vi.fn(),
  }));

  const markerFactory = vi.fn(() => {
    const m: {
      setLatLng: ReturnType<typeof vi.fn>;
      setIcon: ReturnType<typeof vi.fn>;
      bringToFront: ReturnType<typeof vi.fn>;
      getElement: ReturnType<typeof vi.fn>;
      setZIndexOffset: ReturnType<typeof vi.fn>;
      bindPopup: ReturnType<typeof vi.fn>;
      openPopup: ReturnType<typeof vi.fn>;
      closePopup: ReturnType<typeof vi.fn>;
      getPopup: ReturnType<typeof vi.fn>;
      setPopupContent: ReturnType<typeof vi.fn>;
      addTo: ReturnType<typeof vi.fn>;
      getLatLng: ReturnType<typeof vi.fn>;
      on?: ReturnType<typeof vi.fn>;
      off?: ReturnType<typeof vi.fn>;
    } = {
      setLatLng: vi.fn(),
      setIcon: vi.fn(),
      bringToFront: vi.fn(),
      getElement: vi.fn(() => null),
      setZIndexOffset: vi.fn(),
      bindPopup: vi.fn(() => ({})),
      openPopup: vi.fn(),
      closePopup: vi.fn(),
      getPopup: vi.fn(() => null),
      setPopupContent: vi.fn(),
      addTo: vi.fn(() => m),
      getLatLng: vi.fn(() => ({ lat: 0, lng: 0 })),
    };
    m.on = vi.fn(() => m);
    m.off = vi.fn(() => m);
    return m;
  });
  window.L.marker = markerFactory;

  window.L.divIcon = vi.fn(opts => ({ _mockDivIconHtml: opts?.html }));

  globalThis.turf = {
    point: (coords: unknown) => ({ coords }),
    distance: vi.fn(() => 100),
    bearing: vi.fn(() => 45),
    midpoint: vi.fn(() => ({ geometry: { coordinates: [0, 0] } })),
    area: vi.fn(() => 1000),
    destination: vi.fn((coord, _, bearing) => ({
      geometry: { coordinates: [coord[0] + bearing, coord[1] + bearing] },
    })),
    polygon: vi.fn(rings => ({
      type: "Feature",
      geometry: { type: "Polygon", coordinates: rings },
    })),
    circle: vi.fn(() => ({
      geometry: {
        coordinates: [
          [
            [121.0, 31.0],
            [121.001, 31.0],
            [121.002, 31.0],
            [121.001, 31.001],
            [121.0, 31.002],
            [120.999, 31.001],
            [120.998, 31.0],
            [120.999, 31.0],
            [121.0, 31.0],
          ],
        ],
      },
    })),
  };
}

export function makeManagerMock(): MeasureManager {
  const editHandles: Map<string, { dispose?: () => void }> = new Map();
  // Backing array so add/remove/update mutate the same live list the tests
  // assert against via manager.store.all() (compatibility getter path).
  const measurements: MeasureData[] = [];
  const env = makeEnv();
  return asDouble<MeasureManager>({
    timers: createTimers(),
    config: env.config,
    translate: env.translate,
    _: env._,
    log: env.log,
    map: {
      on: vi.fn(),
      off: vi.fn(),
      removeLayer: vi.fn(),
      // Present on the real map: the reverse-geocode liveness guard reads it to
      // skip writing an address onto a marker that was removed mid-lookup.
      // True here = the mocked marker is alive (these tests assert the live path).
      hasLayer: vi.fn(() => true),
      getContainer: () => document.createElement("div"),
      mouseEventToContainerPoint: vi.fn(
        (raw: { clientX: number; clientY: number }) => ({
          x: raw.clientX,
          y: raw.clientY,
        }),
      ),
      dragging: { disable: vi.fn(), enable: vi.fn() },
      foliplus: { hint: { set: vi.fn(), clear: vi.fn(), registerIcon: vi.fn() } },
    },
    layers: {
      addLayer: vi.fn(l => l),
      removeLayer: vi.fn(),
      unregister: vi.fn(),
      mainLayer: { addLayer: vi.fn(l => l) },
    },
    nextMeasurementId: vi.fn(() => "test-id"),
    clearActiveMode: vi.fn(),
    cleanMapEvents: vi.fn(),
    registerEditOverlayCloser: vi.fn(() => () => {}),
    registerEditDragToggle: vi.fn(() => () => {}),
    // Label collision wiring is exercised by collision.test.ts; the mode/UI
    // tests only need the registration to be a no-op that can be unregistered.
    registerLabel: vi.fn(() => () => {}),
    // The filter capability tracks each measurement's rendered leaves; mode
    // tests only need the registration to be a no-op.
    registerItemLayers: vi.fn(),
    addItemLeaves: vi.fn(),
    removeItemLeaves: vi.fn(),
    refreshItemVisibility: vi.fn(),
    forgetItemLayers: vi.fn(),
    registerFinalized: vi.fn((dispose: () => void, id?: string) => {
      const key = id ?? "";
      editHandles.set(key, { ...editHandles.get(key), dispose: dispose });
      return () => editHandles.delete(key);
    }),
    clearAll: vi.fn(() => {
      editHandles.forEach(h => h.dispose?.());
      editHandles.clear();
    }),
    store: (() => {
      const persist = vi.fn();
      return {
        all: () => measurements,
        count: () => measurements.length,
        add: vi.fn((data: MeasureData) => {
          measurements.push(data);
        }),
        remove: vi.fn((id: string) => {
          measurements.splice(
            0,
            measurements.length,
            ...measurements.filter(m => m.id !== id),
          );
        }),
        update: vi.fn((id: string, patch: Partial<MeasureData>) => {
          const m = measurements.find(x => x.id === id);
          if (m) Object.assign(m, patch);
        }),
        mutate: vi.fn((id: string, fn: (m: MeasureData) => void) => {
          const m = measurements.find(x => x.id === id);
          if (m) fn(m);
        }),
        mutateAndPersist: vi.fn((id: string, fn: (m: MeasureData) => void) => {
          const m = measurements.find(x => x.id === id);
          if (m) {
            fn(m);
            persist();
          }
        }),
        load: vi.fn(() => measurements),
        hydrate: vi.fn((data: MeasureData[]) => {
          measurements.length = 0;
          measurements.push(...data);
        }),
        persist,
        emitCount: vi.fn(),
        nextId: vi.fn(() => "test-id"),
        clear: vi.fn(() => {
          measurements.length = 0;
        }),
      };
    })(),
    currentMode: null,
    isEditMode: false,
    editHandles,
  });
}
