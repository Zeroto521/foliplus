// test/js/control/LayerControl/controller.fixture — shared map stub and controller setup for the controller aspect suites.
// The seed boundary lives in its own module so the ui fixture can use it
// without importing this file (which imports the ui fixture's makeDerivedUI).
import { asLayer } from "#test/core/fixture.js";
import { asDouble } from "#test/fixture.js";
import { seeds } from "./seed.fixture.js";
import { makeDerivedUI } from "./ui/fixture.js";
import { type Mock, vi } from "vitest";
import {
  type LayerFilterFeatures,
  type LayerIntentDoc,
  type LayerOverride,
  type LayerRecord,
  type OrderDoc,
  layerDocKeyOf,
  layerIntentDomainOf,
  rankBetween,
  rankFirst,
  saveOrderDoc,
} from "#core/layer/index.js";
import { LayerController } from "#control/LayerControl/controller.js";
import { LayerIntentStore } from "#control/LayerControl/domain/index.js";

export { createController, seed, seeds, type LayerSeed } from "./seed.fixture.js";

/** Build a v2 folder-layout document from a v1 order shape, for tests
 *  that seed a persisted block order. Each key also gets a folder entry with a
 *  display name equal to its key (the seeded order is all that matters here). */
export const layoutFromRoles = (
  v1Order: Record<string, string[]>,
): Record<string, unknown> => {
  const keys = new Set<string>();
  for (const list of Object.values(v1Order)) for (const k of list) keys.add(k);
  return {
    version: 2,
    folders: [...keys].map(key => ({ key, name: key })),
    order: v1Order,
    members: {},
  };
};

export const orderFromRoles = (
  roles: Record<string, string[]>,
): Record<string, unknown> => {
  const keys = new Set<string>();
  for (const list of Object.values(roles)) for (const k of list) keys.add(k);
  const roleNodes: Record<string, unknown[]> = { overlay: [], base: [] };
  for (const [role, entries] of Object.entries(roles)) {
    roleNodes[role] = entries.map(entry => {
      if (keys.has(entry)) return { kind: "folder", key: entry, children: [] };
      return { kind: "layer", id: entry };
    });
  }
  const blocks: Record<string, unknown> = {};
  for (const key of keys) blocks[key] = { kind: "folder", key, name: key };
  return { blocks, roles: roleNodes };
};

export const readOrderTreeStorage = (map: L.Map): OrderDoc | null => {
  const raw = window.localStorage.getItem(layerDocKeyOf(map));
  if (!raw) return null;
  const record = JSON.parse(raw) as { order?: OrderDoc };
  return record.order ?? null;
};

/** Seed the layer_doc `order` domain from a flat layer-id order
 *  (the new persistence protocol). Each id becomes a root layer node with a
 *  sequential rank. */
export const seedOrderDoc = (map: L.Map, order: readonly string[]): void => {
  const nodes: OrderDoc["nodes"] = {};
  let prev: string | null = null;
  for (const id of order) {
    const rank: string = prev === null ? rankFirst() : rankBetween(prev, null);
    nodes[`layer:${id}`] = { kind: "layer", parent: null, rank };
    prev = rank;
  }
  saveOrderDoc(map, { nodes });
};

/** Read the persisted order document for a map (null when never written). */
export const readLayoutStorage = (map: L.Map): Record<string, unknown> | null => {
  const stored = JSON.parse(
    window.localStorage.getItem(layerDocKeyOf(map)) ?? "null",
  ) as {
    order?: Record<string, unknown>;
  } | null;
  return stored?.order ?? null;
};

export const ENFORCE_ORDER_DEBOUNCE_MS = 50;

/** Build a LayerIntentStore from the old two-map fixture shape. */
export const makeStore = (
  intents: Record<string, Record<string, unknown>> = {},
  provenance: Record<string, string[]> = {},
): LayerIntentStore => {
  const store = new LayerIntentStore();
  store.replaceIntents(intents);
  store.replaceProvenance(asDouble<Record<string, LayerOverride[]>>(provenance));
  return store;
};

/** The seed's logical writer identity: it runs before the controller's owners
 *  exist, so its whole-domain write is legal while it is the only owner. */
const SEED_WRITER: object = {};

/** Seed the persisted record so a constructor or a replay reads it. The
 *  LayerPersistence class owns the IIFE-global map (the test's window.map), not
 *  the per-test controller map, so the seed must target the same record. */
export const seedStorage = (_map: L.Map, record: Record<string, unknown>) => {
  layerIntentDomainOf(window.map, SEED_WRITER).submitSync(
    () => record as LayerIntentDoc,
  );
};

// Leaflet models a TileLayer as a GridLayer subclass, and the manager relies on
// that: a GridLayer carries its z natively (`setZIndex` / `options.zIndex`) and
// therefore gets no pane of its own, a decision LayerSurface makes with the same
// `instanceof L.GridLayer` check.
export class GridLayer {
  options: Record<string, unknown> = {};
}

export class TileLayer extends GridLayer {
  options: Record<string, unknown> = { attribution: "© OpenStreetMap" };
  setZIndex = vi.fn();
}

/** A container with Leaflet's `eachLayer`/`hasLayer` surface. The fixture's
 *  `L.layerGroup` is a stub, so carrier recovery tests build the tree
 *  explicitly and call `manager.onLayerAdd` / `onLayerRemove` directly. */
export class TestGroup {
  options: Record<string, unknown> = {};
  children: unknown[];
  constructor(children: unknown[] = []) {
    this.children = children;
  }
  eachLayer(fn: (child: unknown) => void): void {
    this.children.forEach(fn);
  }
  addLayer(layer: unknown): this {
    this.children.push(layer);
    return this;
  }
  removeLayer(layer: unknown): this {
    this.children = this.children.filter(child => child !== layer);
    return this;
  }
  hasLayer(layer: unknown): boolean {
    return this.children.includes(layer);
  }
  getLayers(): unknown[] {
    return this.children.slice();
  }
}

// Identity-stable stamp: the shared mock in beforeEach is a counter, which
// would shift a layer's stamp between the sweep and the assertion.
export const stableStamp = vi.fn(obj => obj.__id ?? (obj.__id = ++stableStampId));

export let stableStampId = 1000;

// ── generic data-layer filter (moved from filterApply.test.ts) ────────────
// All subjects (registerLayer/setLayerFilter/genericFilterModel/hidden filter index/
// events bus) live on LayerController (controller.ts), so this suite rides
// the controller test file.

/** A geometry leaf stub with a real element the class toggle writes, exposed
 *  through the public getElement() the apply pass enumerates. */
export const leafWithElement = (): L.Layer => {
  const el = document.createElement("path");
  return asLayer({ getElement: () => el });
};

/** A hand-built snapshot: 3 geometry leaves with a numeric `value` field.
 *  Filtering `value` to [2, 5] hides the first leaf (1) and keeps the last
 *  two (2, 5). */
export const makeFeatures = (): LayerFilterFeatures => ({
  features: [
    { leaf: leafWithElement(), fields: { value: 1 } },
    { leaf: leafWithElement(), fields: { value: 2 } },
    { leaf: leafWithElement(), fields: { value: 5 } },
  ],
  total: 3,
  numericFields: ["value"],
  ranges: { value: [1, 5] },
  enumFields: [],
  enumValues: {},
});

export const between = (field: string, range: readonly [number, number]) => ({
  kind: "atom" as const,
  field,
  op: "between" as const,
  range,
});

/** The controller-fixture map stub's face: every Leaflet map method the
 *  controller suites drive is a `vi.fn` here, so tests read them through
 *  `vi.mocked(map.hasLayer)` etc. instead of an `as any` reach. The stub is
 *  built with this explicit type below (no assertion): the rest of the
 *  Leaflet surface is deliberately absent and no test may reach it. */
export interface TestMap extends L.Map {
  _container: HTMLElement;
  _layers: Record<string, unknown>;
  _paneRenderers: Record<string, unknown>;
  attributionControl: { _attributions: Record<string, unknown>; _update: unknown };
  hasLayer: Mock<(layer: unknown) => boolean>;
  addLayer: Mock<(layer: unknown) => unknown>;
  removeLayer: Mock<(layer: unknown) => unknown>;
  getPane: Mock<(name?: string) => HTMLElement | null>;
  createPane: Mock<(name?: string) => HTMLElement>;
}

/** `data` overrides the default two-layer registry (a perf bench builds a
 *  large one in a single constructor pass instead of n applies). */
export const createLayerControllerFixture = (
  data?: LayerRecord[],
): {
  manager: LayerController;
  map: TestMap;
} => {
  // A test that flushes persistence leaves a real record behind, and the next
  // constructor reads it: without this clear, an order written by one test
  // decides where the next test's layers land.
  window.localStorage.clear();
  window.CONFIG = { ...window.CONFIG, name: "LayerControl", locale_code: "en" };

  class Renderer {}

  class Path {
    options = {};
  }

  class Polygon {
    options = {};
  }

  class Polyline {
    options = {};
  }

  class Marker {
    getElement() {
      return null;
    }
  }

  class CircleMarker {}
  const stamp = (() => {
    let id = 0;
    return vi.fn(() => ++id);
  })();

  window.L.TileLayer = TileLayer;
  window.L.GridLayer = GridLayer;
  window.L.Renderer = Renderer;
  window.L.layerGroup = vi.fn(() => ({
    addLayer: vi.fn(),
    removeLayer: vi.fn(),
    hasLayer: vi.fn(() => false),
    getLayers: vi.fn(() => []),
    clearLayers: vi.fn(),
    options: {},
  }));
  window.L.Path = Path;
  window.L.Polygon = Polygon;
  window.L.Polyline = Polyline;
  window.L.Marker = Marker;
  window.L.CircleMarker = CircleMarker;
  window.L.stamp = stamp;
  window.L.svg = vi.fn(() => ({
    addTo: vi.fn(),
    // Real renderers carry a root element: `pinLateContent` needs it to move
    // path nodes, and its absence would silently take the "mark handled"
    // branch instead.
    _container: document.createElement("div"),
  }));

  const makePane = () => {
    const el = document.createElement("div");
    el.style.zIndex = "0";
    return el;
  };

  const containerEl = document.createElement("div");
  const map: TestMap = {
    on: vi.fn(),
    off: vi.fn(),
    invalidateSize: vi.fn(),
    eachLayer: vi.fn(),
    hasLayer: vi.fn(() => false),
    addLayer: vi.fn(),
    removeLayer: vi.fn(),
    closePopup: vi.fn(),
    getZoom: vi.fn(() => 5),
    getMaxZoom: vi.fn(() => 18),
    getMinZoom: vi.fn(() => 0),
    getContainer: vi.fn(() => containerEl),
    getPane: vi.fn(() => {
      const p = makePane();
      p.style.zIndex = "0";
      return p;
    }),
    createPane: vi.fn(() => {
      const p = makePane();
      p.classList.add("foliplus-layer-pane");
      return p;
    }),
    _container: containerEl,
    _layers: {},
    _paneRenderers: {},
    getPanes: vi.fn(() => ({})),
    options: { maxZoom: 18 },
    attributionControl: { _attributions: {}, _update: vi.fn() },
  };

  const manager: LayerController = new LayerController(
    map,
    seeds(
      data ?? [
        { id: "overlay1", name: "Points", role: "overlay" },
        {
          id: "base1",
          name: "OSM",
          role: "base",
          layer: new TileLayer(),
          paneName: "tilePane",
        },
      ],
    ),
  );
  return { manager, map };
};

export const teardownLayerControllerFixture = (manager: LayerController): void => {
  // The derived-state barrier (invalidateDerived) and the order enforcement
  // both run on debounced timers that can resolve AFTER a test completes —
  // during teardown, while the test's own narrow manager.ui stub (often
  // scoped to one method, or missing data members like listPanel.activeIdx)
  // is still installed. Cancel the pending timers at the source so teardown
  // never runs against that partial UI, rather than trying to make a stub
  // absorb every side effect (a stub cannot know which data members are read
  // as DOM vs null-vs-object). makeDerivedUI stays as belt-and-suspenders for
  // any timer a future change adds without a matching cancel.
  manager.debouncedEnforce?.cancel?.();
  manager.ui = makeDerivedUI();
};
