// Shared fixtures for MeasureManager aspect tests. Mocks (vi.mock / vi.hoisted)
// stay in each test file: those are compile-time directives the fixture cannot
// register on the caller's behalf. This module owns only pure builders/readers.
import { makeControlEnv } from "#test/control/fixture.js";
import {
  configureTestFilterStore,
  readTestFilterRecord,
} from "#test/filterStore.fixture.js";
import { mockLayerApi } from "../fixture.js";
import { beforeEach, vi } from "vitest";
import {
  FILTER_SOURCE,
  type FilterRecord,
  type LayerFilter,
  type LayerFilterModel,
  layerDocKeyOf,
} from "#core/layer/index.js";
import * as CONST from "#control/MeasureControl/const.js";
import { MeasureManager } from "#control/MeasureControl/manager/index.js";

export { makeControlEnv };

/** The LayerApi option bag the manager registered at construction. */
type LayersProbe = {
  foliplus: { layerApi: { createLayers: { mock: { calls: unknown[][] } } } };
};
type CreatedLayersOpts = {
  filterSetter: (v: LayerFilter | undefined) => void;
  filterProvider: () => LayerFilterModel;
  styleProvider: () => { labelShow: boolean; labelCollide: boolean };
  styleApply: (patch: { label?: { show?: boolean; collide?: boolean } }) => boolean;
  styleDefaultsProvider: () => { labelShow: boolean; labelCollide: boolean };
};
const createLayersOpts = (map: LayersProbe): CreatedLayersOpts =>
  (
    map.foliplus.layerApi.createLayers.mock.calls as unknown[][]
  )[0][0] as CreatedLayersOpts;

/** Three measurements, one per type, so a declared subset has something to keep. */
const addMeasurements = (manager: MeasureManager): void => {
  manager.store.add({ id: "m1", type: CONST.MEASURE_MODE.MARKER });
  manager.store.add({ id: "m2", type: CONST.MEASURE_MODE.DISTANCE });
  manager.store.add({ id: "m3", type: CONST.MEASURE_MODE.POLYGON });
};

/** The enum filter shape the Measure panel writes. */
const filter = (values: string[]): LayerFilter => ({
  kind: "enum",
  field: CONST.FILTER.FIELD,
  values,
});

/** Finalize one distance measurement so its surface stays registered. */
const finalizeDistance = (manager: MeasureManager): void => {
  const finalPoly = { _finalizedDistancePoly: true };
  manager.layers.registerItemLayers("d1", [finalPoly]);
};

/** Read the shared filter store record for a manager's map. */
const readStoreRecord = (manager: MeasureManager) =>
  readTestFilterRecord(manager.map) ?? null;

/** Read one layer's measure source from the shared store record. */
type MeasureSourceSlot = { value: NonNullable<LayerFilter> | null; touched: boolean };
const measureSourceOf = (
  record: FilterRecord | null | undefined,
  layerId: string,
): MeasureSourceSlot | undefined => {
  const slot = record?.[layerId]?.[FILTER_SOURCE.MEASURE];
  return slot ? { value: slot.value, touched: slot.touched } : undefined;
};

/** The per-surface storage key is gone: the record is scoped to the map container. */
const filterStorageKey = (manager: MeasureManager): string =>
  layerDocKeyOf(manager.map);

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
    window.CONFIG = { name: "MeasureControl", localeCode: "en", ...config };
    const env = makeControlEnv();
    const layers = mockLayerApi();
    const container = document.createElement("div");
    container.id = "test-map";
    const map = {
      getContainer: () => container,
      on: vi.fn(),
      off: vi.fn(),
      eachLayer: vi.fn(),
      foliplus: {
        hint: { set: vi.fn(), clear: vi.fn(), registerIcon: vi.fn() },
        layerApi: {
          notifyDataChanged: vi.fn(),
          createLayers: vi.fn(() => layers),
          clearPersisted: vi.fn(() => true),
        },
      },
    };
    configureTestFilterStore(map);
    const manager = new MeasureManager(map, env, {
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
    window.CONFIG.isLabelCollisionAvoided = undefined;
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

/** The (single, enum) dimension's options — narrowed by kind, no assertion. */
const enumOptionsOf = (
  model: LayerFilterModel,
): Array<{ value: string; label: string }> => {
  const dim = model.dimensions[0];
  return dim && dim.kind === "enum" ? [...dim.options] : [];
};

export {
  createLayersOpts,
  enumOptionsOf,
  addMeasurements,
  filter,
  finalizeDistance,
  readStoreRecord,
  measureSourceOf,
  filterStorageKey,
};
