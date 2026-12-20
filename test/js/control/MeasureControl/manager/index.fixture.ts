// Shared fixtures for MeasureManager aspect tests. Mocks (vi.mock / vi.hoisted)
// stay in each test file: those are compile-time directives the fixture cannot
// register on the caller's behalf. This module owns only pure builders/readers.
import {
  configureTestFilterStore,
  readTestFilterRecord,
} from "#test/filter-store.fixture.js";
import { makeControlEnv } from "../../fixture.js";
import { mockLayerAPI } from "../fixture.js";
import { beforeEach, vi } from "vitest";
import { FILTER_SOURCE, layerDocKeyOf } from "#core/layer/index.js";
import * as CONST from "#control/MeasureControl/const.js";
import { MeasureManager } from "#control/MeasureControl/manager/index.js";

export { makeControlEnv };

/** The LayerAPI option bag the manager registered at construction. */
const createLayersOpts = (map: any): any =>
  (map.foliplus.LayerAPI.createLayers.mock.calls as unknown[][])[0][0];

/** Three measurements, one per type, so a declared subset has something to keep. */
const addMeasurements = (manager: any): void => {
  manager.store.add({ id: "m1", type: CONST.MEASURE_MODE.MARKER });
  manager.store.add({ id: "m2", type: CONST.MEASURE_MODE.DISTANCE });
  manager.store.add({ id: "m3", type: CONST.MEASURE_MODE.POLYGON });
};

/** The enum filter shape the Measure panel writes. */
const filter = (values: string[]): any => ({
  kind: "enum",
  field: CONST.FILTER.FIELD,
  values,
});

/** Finalize one distance measurement so its surface stays registered. */
const finalizeDistance = (manager: any): void => {
  const finalPoly = { _finalizedDistancePoly: true };
  manager.layers.registerItemLayers("d1", [finalPoly]);
};

/** Read the shared filter store record for a manager's map. */
const readStoreRecord = (manager: any): any =>
  readTestFilterRecord(manager.map) ?? null;

/** Read one layer's measure source from the shared store record. */
const measureSourceOf = (record: any, layerId: string): any =>
  record?.[layerId]?.[FILTER_SOURCE.MEASURE];

/** The per-surface storage key is gone: the record is scoped to the map container. */
const filterStorageKey = (manager: any): string => layerDocKeyOf(manager.map);

/** Label-collision fixture shared by the label and lifecycle aspect tests.
 *  The collision mock (placeLabels) is declared at module top of each consumer
 *  via vi.hoisted — compile-time directives cannot be registered by a fixture.
 *  Pass it in so the builder closes over the caller's spy. */
type CollidableLabel = { marker: L.Marker; priority: number };

const createLabelFixture = (placeLabels: ReturnType<typeof vi.fn>) => {
  const makeLabelMarker = (): L.Marker => {
    const chip = document.createElement("div");
    chip.className = "foliplus-measure-label";
    const icon = document.createElement("span");
    icon.appendChild(chip);
    const marker = {
      getElement: vi.fn(() => icon),
      on: vi.fn(),
      off: vi.fn(),
      setLatLng: vi.fn(),
    };
    return marker as unknown as L.Marker;
  };

  let labelRafQueue: Array<() => void> = [];
  const flushRaf = (): void => {
    while (labelRafQueue.length) {
      const q = labelRafQueue;
      labelRafQueue = [];
      q.forEach(cb => cb());
    }
  };

  const makeLabelManager = (config: Partial<typeof window.CONFIG> = {}) => {
    window.CONFIG = { name: "MeasureControl", locale_code: "en", ...config };
    const env = makeControlEnv();
    const layers = mockLayerAPI();
    const container = document.createElement("div");
    container.id = "test-map";
    const map = {
      getContainer: () => container,
      on: vi.fn(),
      off: vi.fn(),
      eachLayer: vi.fn(),
      foliplus: {
        hint: { set: vi.fn(), clear: vi.fn(), registerIcon: vi.fn() },
        LayerAPI: {
          dataChanged: vi.fn(),
          createLayers: vi.fn(() => layers),
          dropPersisted: vi.fn(() => true),
        },
      },
    };
    configureTestFilterStore(map);
    const manager = new MeasureManager(map as any, env, {
      filterFrame: {
        schedule: flush => {
          flush();
          return 0;
        },
        cancel: () => {},
      },
    });
    manager.init();
    return { manager, map, container, layers };
  };

  const resetLabelState = (): void => {
    document.body.innerHTML = "";
    window.L.marker = vi.fn(() => ({
      bindPopup: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
      getElement: vi.fn(() => null),
      setLatLng: vi.fn(),
    }));
    window.CONFIG.label_collide = undefined;
    labelRafQueue = [];
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
      labelRafQueue.push(cb);
      return 1;
    });
    placeLabels.mockReset();
  };

  /** Register the shared beforeEach so each consumer owns its own hook. */
  const install = (): void => beforeEach(resetLabelState);

  return { makeLabelMarker, flushRaf, makeLabelManager, resetLabelState, install };
};

export { createLabelFixture };
export type { CollidableLabel };

export {
  createLayersOpts,
  addMeasurements,
  filter,
  finalizeDistance,
  readStoreRecord,
  measureSourceOf,
  filterStorageKey,
};
