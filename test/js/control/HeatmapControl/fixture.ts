// Shared fixtures for HeatmapControl unit tests.
// makeManager mirrors the heatmap runtime globals (h3/chroma/ss/LayerApi);
// makeCtrl builds the HeatmapControlUI state object carrying its own CONFIG so
// the UI functions can be exercised with per-instance configuration.
import { makeConfig as makeControlConfig } from "#test/configFixture.js";
import {
  configureTestFilterStore,
  restoreTestFilter,
  testFilterRuntimeOf,
} from "#test/filterStore.fixture.js";
import { configFactoryFor } from "../fixture.js";
import { vi } from "vitest";
import { EVENTS, type ensureEvents } from "#core/event/index.js";
import {
  type LayerFilter,
  type LayerView,
  ensureLayerApi,
  snapshotFromFeatures,
} from "#core/layer/index.js";
import { isInternalProperty } from "#core/value/index.js";
import type { FrameScheduler } from "#platform/frameBatch.js";
import { createScopedTranslator, createTranslator } from "#platform/locale.js";
import { createTimers } from "#platform/timer.js";
import { HeatmapManager } from "#control/HeatmapControl/manager/index.js";
import type { HeatmapControlUI } from "#control/HeatmapControl/ui/index.js";

/** Test scheduler: write-through, so existing assertions read the model on return. */
const SYNC_FILTER_FRAME: FrameScheduler = {
  schedule: flush => {
    flush();
    return 0;
  },
  cancel: () => {},
};

// Re-export the shared GeoJSON readers so sibling tests import from the
// control's own fixture module instead of climbing to test/js.
export { loadFeature, loadGeoJSON, loadGeometry } from "../fixture.js";

/** A CONFIG for the heatmap UI in English. The schema defaults come from the
 *  generated config fixture; only the shortened scheme list and the locale
 *  tables are test-specific overrides. */
const makeConfig = configFactoryFor("HeatmapControl", {
  schemes: ["Reds", "Blues", "Greens"],
  // Locale tables normally arrive inside CONFIG from the Python bridge; provide
  // the keys the hint assertions rely on so the scoped translator resolves.
  localeTables: {
    en: {
      "HeatmapControl.no_layer": "No point layers found",
      "HeatmapControl.no_layercontrol": "HeatmapControl requires LayerControl",
      "HeatmapControl.needs_numeric_field":
        "Needs a numeric field to aggregate by value",
    },
  },
});

/** Install the process-wide HeatmapControl dependencies (CONFIG, h3, chroma,
 *  ss). Split from the manager builder so a test that supplies its own map
 *  (the LayerApi integration suite) gets the same globals without the stub
 *  map's LayerApi overwriting the real one for longer than construction.
 *
 *  NOTE: this writes a stub `window.map.foliplus.layerApi`. A caller that
 *  needs the global `map` to resolve a real LayerApi must restore it after
 *  construction — the manager's own reads go through `this.map`. */
function installHeatmapGlobals(confOverrides: Partial<ComponentConfig> = {}) {
  // Mutate in place — module-level `translate = createScopedTranslator(CONFIG)` captured
  // the setup-time object; replacing window.CONFIG would strand that reference
  // on SearchControl and meta keys would resolve to the wrong prefix.
  // `confOverrides` wins last so a test can omit/replace a key (including
  // setting it to undefined to simulate a CONFIG that never sent it).
  Object.assign(window.CONFIG, makeControlConfig("HeatmapControl"), confOverrides);

  globalThis.h3 = {
    latLngToCell: vi.fn(() => "abc123"),
    cellToLatLng: vi.fn(() => [26.08, 119.3]),
    cellToBoundary: vi.fn(() => [
      [26.08, 119.3],
      [26.09, 119.3],
      [26.09, 119.31],
      [26.08, 119.31],
      [26.08, 119.3],
    ]),
  };
  globalThis.chroma = {
    scale: vi.fn(() => ({
      mode: vi.fn(() => ({
        colors: vi.fn(() => ["#ff0000", "#00ff00", "#0000ff"]),
      })),
    })),
  };
  globalThis.ss = {
    ckmeans: vi.fn((data: any) => data.map((v: any) => [v])),
    quantileSorted: vi.fn((sorted, q) => sorted[Math.floor(q * (sorted.length - 1))]),
  };

  window.map.foliplus = {
    layerApi: {
      // Public View reads: the scan consumes rows + narrow lookups, never a
      // registry/DOM read-back. Stub defaults mirror the lightweight API.
      view: vi.fn(() => ({ rows: [], version: 0 })),
      getLayer: vi.fn(() => null),
      getVisibility: vi.fn(() => null),
      forEachFeature: vi.fn(() => {}),
      clearPersisted: vi.fn(() => true),
      markLayerUpdated: vi.fn(() => true),
      notifyDataChanged: vi.fn(),
      createCanvas: vi.fn(() => {
        const canvas = document.createElement("canvas");
        return {
          register: vi.fn(),
          unregister: vi.fn(),
          setVisible: vi.fn(),
          hooks: { before: [], after: [] },
          canvas,
          ctx: canvas.getContext("2d"),
        };
      }),
    },
  };
}

/** Publish a point-source set through the same public View reads the
 *  production scan uses: ordered rows, narrow kind lookup and visibility. */
export const stubPointLayers = (
  infos: Array<{
    id: string;
    name: string;
    kind?: string;
    visible?: boolean;
    extent?: unknown;
    count?: unknown;
  }>,
): void => {
  const api = window.map.foliplus!.layerApi;
  api.view = vi.fn((): LayerView => ({
    rows: infos.map((info, i) => ({
      key: info.id,
      id: info.id,
      kind: "layer",
      name: info.name,
      role: "overlay",
      parentKey: null,
      path: [],
      order: i,
    })),
    version: 1,
  }));
  api.getLayer = vi.fn((id: string) => {
    const info = infos.find(entry => entry.id === id);
    return info
      ? {
          id,
          name: info.name,
          kind: info.kind ?? "vector",
          role: "overlay",
          parentKey: null,
          path: [],
        }
      : null;
  });
  api.getVisibility = vi.fn((id: string) => {
    const visible = infos.find(info => info.id === id)?.visible !== false;
    return { visible, intentVisible: visible, reason: null };
  });
};

/** Build a real HeatmapManager with all external deps stubbed out. */
function makeManager(
  confOverrides: Partial<ComponentConfig> = {},
  filterFrame?: FrameScheduler,
  opts?: { pureStub?: boolean },
) {
  installHeatmapGlobals(confOverrides);
  const map = {
    getContainer: vi.fn(() => {
      const c = document.createElement("div");
      c.id = "heatmap-test-map";
      return c;
    }),
    getBounds: vi.fn(),
    getZoom: vi.fn(),
    getSize: vi.fn(() => ({ x: 800, y: 600 })),
    getPixelOrigin: vi.fn(() => ({ x: 0, y: 0 })),
    containerPointToLayerPoint: vi.fn(() => ({ x: 0, y: 0 })),
    on: vi.fn(),
    off: vi.fn(),
  };
  if (opts?.pureStub) ensureLayerApi(map);
  else configureTestFilterStore(map);
  const manager = new HeatmapManager(map, {
    translate: createScopedTranslator(window.CONFIG),
    log: { warn: () => {}, error: () => {}, debug: () => {}, msg: (m: string) => m },
    filterFrame: filterFrame ?? SYNC_FILTER_FRAME,
  });
  manager.init();
  manager.overlay = {
    canvas: null,
    ctx: null,
    register: vi.fn(),
    unregister: vi.fn(),
    setVisible: vi.fn(),
    hooks: { before: [], after: [] },
  };
  return manager;
}

/** Build a HeatmapManager on a caller-supplied map (a real LayerController
 *  fixture, for the createLayers content-signal integration tests). The map's
 *  `foliplus.layerApi` and `foliplus.events` are used as-is; the overlay comes
 *  from that map's real `createCanvas`. */
function makeManagerOn(
  map: any,
  confOverrides: Partial<ComponentConfig> = {},
): HeatmapManager {
  installHeatmapGlobals(confOverrides);
  configureTestFilterStore(map);
  configureTestFilterStore(map);
  const manager = new HeatmapManager(map, {
    translate: createScopedTranslator(window.CONFIG),
    log: { warn: () => {}, error: () => {}, debug: () => {}, msg: (m: string) => m },
    filterFrame: SYNC_FILTER_FRAME,
  });
  manager.init();
  return manager;
}

/** HeatmapControlUI-shaped fixture carrying its own CONFIG + translator. */
function makeCtrl(
  mgr: HeatmapManager,
  config: ComponentConfig = makeConfig(),
): HeatmapControlUI {
  // initScan reaches the map via ctrl.mgr.map — mirror the window.map foliplus
  // stub (LayerApi + showHint) onto the manager's map so the API and hint
  // paths resolve to the same mocks the tests stub.
  (mgr.map as unknown as { foliplus?: unknown }).foliplus = window.map.foliplus;
  return {
    mgr,
    timers: createTimers(),
    // The real control routes document-level listeners through its mounting
    // signal (BaseControl.on). The fixture has no signal, so it binds for
    // real and hands back the matching unbind — the outside-click tests
    // dispatch a genuine document click.
    on: (target, type, fn) => {
      target.addEventListener(type, fn);
      return () => target.removeEventListener(type, fn);
    },
    config,
    translate: createScopedTranslator(config),
    _: createTranslator(config),
    ctrl: document.createElement("div"),
    schemePicker: null,
    schemePickerCleanup: null,
    toggleDropdown: null,
    selectScheme: null,
    layerSelect: document.createElement("select"),
    extraBody: document.createElement("div"),
    fieldWrap: document.createElement("div"),
    fieldSelect: document.createElement("select"),
    aggSelect: document.createElement("select"),
    methodSelect: document.createElement("select"),
    classSelect: document.createElement("select"),
    schemeControlWrap: document.createElement("div"),
    schemeBar: document.createElement("div"),
    schemeBarInner: document.createElement("div"),
    schemeSelectHidden: document.createElement("select"),
  };
}

// ── Shared filter fixtures ──────────────────────────────────────────────
// Moved here from manager.test.ts during the mixin split: the module-level
// filter/scan helpers the aspect suites all share.

/** A valid numeric-range atom on the fixture's snapshot field. */
export const RANGE = {
  kind: "atom",
  field: "score",
  op: "between",
  range: [10, 50],
} as LayerFilter;
/** A different range the user picks themselves. */
export const USER_RANGE = {
  kind: "atom",
  field: "score",
  op: "between",
  range: [20, 30],
} as LayerFilter;
/** A populated snapshot so the timing guard (empty = not painted) does not swallow the seed. */
export const snapshot = (
  ranges: Record<string, [number, number]> = { score: [0, 100] },
) =>
  snapshotFromFeatures(
    Object.entries(ranges).flatMap(([name, [lo, hi]]) =>
      lo === hi
        ? [{ lat: 0, lng: 0, fields: { [name]: lo } }]
        : [
            { lat: 0, lng: 0, fields: { [name]: lo } },
            { lat: 1, lng: 1, fields: { [name]: hi } },
          ],
    ),
  );
/** Give a manager the inputs seedDeclaredFilter needs without a LayerApi scan. */
export const prepare = (manager: HeatmapManager) => {
  manager.selectedLayerId = "pts";
  manager.availableFields = ["score"];
  manager.field = "";
  manager.cache.snapshot = snapshot();
  manager.getSelectedPoints = vi.fn(() => []);
  return manager;
};
/** A manager whose source is selected and whose snapshot is already built. */
export const seedable = (filter: unknown = RANGE) =>
  prepare(makeManager({ filter } as Partial<ComponentConfig>));
/** The reload path: read the saved record and apply it to a fresh manager. */
export const reload = (filter: unknown = RANGE) => {
  const manager = makeManager({ filter } as Partial<ComponentConfig>);
  const saved = manager.loadSavedConfig();
  if (saved) manager.applySavedConfig(saved);
  return prepare(manager);
};
/** A user write on a source with no declaration of its own. */
export const userWrite = (
  manager: HeatmapManager,
  filter: LayerFilter = USER_RANGE,
) => {
  manager.renderHexagons = vi.fn(() => {});
  manager.setFilter(filter);
  return manager;
};
/** The store-backed filter value for one source (declaration or committed). */
export const fsGet = (m: HeatmapManager, src: string) =>
  m.layerApi.getFilterValue(m.layerId, src);
/** Whether the source carries a filter (committed value or declaration). */
export const fsHas = (m: HeatmapManager, src: string) => fsGet(m, src) !== undefined;
/** Whether the user owns the slot (public LayerApi read). */
export const fsOwned = (m: HeatmapManager, layerId: string, src: string) =>
  m.layerApi.getFilterSlot(layerId, src)?.intentOwned === true;
/** Seed an owned persisted value (test-only restored-state seam). */
export const fsRestore = (
  m: HeatmapManager,
  layerId: string,
  src: string,
  filter: LayerFilter | undefined,
) => restoreTestFilter(m.map, layerId, src, filter);
/** Write an author declaration through the public LayerApi slot. */
export const fsDeclare = (
  m: HeatmapManager,
  layerId: string,
  src: string,
  filter: LayerFilter,
) => m.layerApi.setFilterDeclaration(layerId, src, filter);
/** Source names visible to the internal store (test-only probe). */
export const fsSources = (m: HeatmapManager, layerId: string): readonly string[] =>
  rawFilterStoreOf(m).sources(layerId);
const rawFilterStoreOf = (m: HeatmapManager) =>
  (m.layerApi as { __testStore?: ReturnType<typeof testFilterRuntimeOf> })
    .__testStore ?? testFilterRuntimeOf(m.map);
/** Count of sources carrying a filter value (committed or declared). */
export const fsSize = (m: HeatmapManager) =>
  rawFilterStoreOf(m)
    .sources(m.layerId)
    .filter((s: string) => fsGet(m, s) !== undefined).length;
/** A real Marker instance the controller's leaf walk accepts. */
export const makeMarker = (value: number) => {
  const marker = new (
    window.L.Marker as unknown as new () => Record<string, unknown>
  )();
  marker.options = {};
  marker.value = value;
  marker.feature = { properties: {} };
  marker.getLatLng = () => ({ lat: 26 + value / 1000, lng: 119 + value / 1000 });
  return marker;
};
export const SCAN_DEBOUNCE = 200;

/** A real-enough layer role: the factory patches and walks its children. */
export class FakeGroup {
  options: Record<string, unknown> = {};
  private children = new Set<unknown>();
  addLayer(layer: unknown): this {
    this.children.add(layer);
    return this;
  }
  removeLayer(layer: unknown): this {
    this.children.delete(layer);
    return this;
  }
  clearLayers(): this {
    this.children.clear();
    return this;
  }
  hasLayer(layer: unknown): boolean {
    return this.children.has(layer);
  }
  getLayers(): unknown[] {
    return [...this.children];
  }
  eachLayer(fn: (layer: unknown) => void): void {
    [...this.children].forEach(fn);
  }
}
/** Set up a manager with a point layer, selected, and points extracted. */
export function setupWithPoints(
  m: HeatmapManager,
  points: Array<{ lat: number; lng: number; value: number; field?: string }>,
): void {
  const layerId = "layer1";
  m.selectedLayerId = layerId;
  m.agg = "count";
  m.field = "";
  m.numClasses = 6;
  m.method = "jenks";
  m.scheme = "Reds";
  m.isLabelShown = false;
  vi.spyOn(m, "redrawHeatmap").mockImplementation(() => {});
  const container = document.createElement("div");
  // jsdom reports 0 layout size; the old plain-object stub answered 800x600.
  Object.defineProperties(container, {
    clientWidth: { value: 800 },
    clientHeight: { value: 600 },
  });
  m.map = {
    getContainer: () => container,
    getZoom: () => 5,
    getBounds: () => ({ isValid: () => true, contains: () => true }),
  } as HeatmapManager["map"];
  const realCanvas = document.createElement("canvas");
  m.overlay = {
    ...m.overlay,
    canvas: realCanvas,
    ctx: realCanvas.getContext("2d"),
  };
  m.pointLayers = [{ id: layerId, name: "P", extent: [], count: points.length }];
  // The old marker harness exposed each value through the explicit "value"
  // contract plus its named field; the plain-data walk sees both keys.
  stubFeatures(
    points.map(p => ({
      lat: p.lat,
      lng: p.lng,
      properties: p.field ? { value: p.value, [p.field]: p.value } : { value: p.value },
    })),
  );
  globalThis.h3.latLngToCell = vi.fn((lat: number, lng: number) => `${lat}:${lng}`);
}
/** A spy on the manager's own LAYER_FILTER_CHANGED channel. */
export const watchFilterEvents = (
  m: HeatmapManager,
  events: ReturnType<typeof ensureEvents>,
) => {
  const spy = vi.fn();
  events.on(EVENTS.LAYER_FILTER_CHANGED, spy);
  return spy;
};

export { makeConfig, makeCtrl, makeManager, makeManagerOn, installHeatmapGlobals };

/** Install a pure-data feature walk for the point tests. Properties are
 *  normalized exactly like the real walk: numeric non-internal fields only. */
export const stubFeatures = (
  features: Array<{
    lat: number;
    lng: number;
    properties?: Record<string, unknown>;
  }>,
): void => {
  const api = window.map.foliplus!.layerApi;
  api.forEachFeature = vi.fn((_id: string, fn) => {
    features.forEach((f, i) =>
      fn({
        id: `f${i}`,
        layerId: "layer",
        geometry: { type: "point", lat: f.lat, lng: f.lng },
        properties: Object.fromEntries(
          Object.entries(f.properties ?? {}).filter(
            (entry): entry is [string, number] =>
              typeof entry[1] === "number" && !isInternalProperty(entry[0]),
          ),
        ),
      }),
    );
  });
};
