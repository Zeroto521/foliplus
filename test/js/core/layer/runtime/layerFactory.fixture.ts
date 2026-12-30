// test/js/core/layer/runtime/layerFactory.fixture — Leaflet stubs and factory wiring shared by the layerFactory aspects.
import { asDouble } from "#test/fixture.js";
import { vi } from "vitest";
import { LayerFactory, PaneManager } from "#core/layer/index.js";

// Coverage exemption for layerFactory.ts — knowingly uncovered, not overlooked.
// Lines and branches are at 100%. Function coverage stops at 98.27% (57/58) on
// one record:
//
//   layerFactory.ts:201  `let shouldUnregister: () => boolean = () => true;`
//
// Deliberate. The default initializer never executes: every content dialect
// overwrites `shouldUnregister` before the handle is returned (the layers
// dialect with a remaining-content check, the canvas and color dialects with
// `() => true`). It stays anyway — for definite assignment across the
// `if (content.kind)` split the compiler cannot narrow, and as a fail-safe so
// a future dialect that forgets to overwrite it cannot leave a layer
// registered forever. Reaching 100% means deleting that default, i.e. trading
// a safety net for a number. If a new dialect lands, override
// `shouldUnregister` there rather than reworking this file's fixtures.

export let factory: any;
export let map: any;
export let panes: any;
export let registerLayer: any;
export let unregisterLayer: any;
export let bringLayerToFront: any;
export let invalidateType: any;
export let slotOf: any;

export const resetFactory = (): void => {
  class TileLayer {
    options = { attribution: "© OSM" };
  }

  class Path {
    options = {};
  }

  class Marker {
    options = {};
  }
  window.L.TileLayer = TileLayer;
  window.L.Path = Path;
  window.L.Marker = Marker;
  window.L.svg = vi.fn(() => ({ addTo: vi.fn() }));
  const stamp = (() => {
    let id = 0;
    return vi.fn(() => ++id);
  })();
  window.L.stamp = stamp;
  window.L.layerGroup = vi.fn((layers?: any[], options?: { pane?: string }) => {
    const children: any[] = [];
    const grp = {
      addLayer: vi.fn((l: any) => {
        children.push(l);
        return grp;
      }),
      removeLayer: vi.fn((l: any) => {
        const i = children.indexOf(l);
        if (i !== -1) children.splice(i, 1);
        return grp;
      }),
      hasLayer: vi.fn((l: any) => children.includes(l)),
      getLayers: vi.fn(() => children),
      clearLayers: vi.fn(() => {
        children.length = 0;
        return grp;
      }),
      eachLayer: vi.fn((cb: any) => children.forEach(cb)),
      // Respect the { pane } arg so tests that route by subLayer.options.pane
      // see the same truth LayerFactory.createLayers writes.
      options: options ?? {},
    };
    return grp;
  });
  window.L.DomUtil = { getPosition: vi.fn(() => ({ x: 0, y: 0 })) };
  // jsdom canvas.getContext returns null; mock it
  HTMLCanvasElement.prototype.getContext = asDouble<
    typeof HTMLCanvasElement.prototype.getContext
  >(
    vi.fn(() => ({
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
    })),
  );

  const paneRegistry: Record<string, HTMLElement> = {};
  map = {
    on: vi.fn(),
    off: vi.fn(),
    hasLayer: vi.fn(() => false),
    addLayer: vi.fn(),
    removeLayer: vi.fn(),
    getContainer: vi.fn(() => ({ clientWidth: 800, clientHeight: 600 })),
    getPane: vi.fn((name: string) => paneRegistry[name] ?? null),
    createPane: vi.fn((name: string) => {
      const p = document.createElement("div");
      p.classList.add("foliplus-layer-pane");
      paneRegistry[name] = p;
      return p;
    }),
    getPanes: vi.fn(() => {
      const el = document.createElement("div");
      return { mapPane: el };
    }),
    _panes: paneRegistry,
    _container: document.createElement("div"),
    _layers: {},
    attributionControl: { _attributions: {}, _update: vi.fn() },
  };

  panes = new PaneManager(map);
  registerLayer = vi.fn(() => null);
  unregisterLayer = vi.fn(() => true);
  bringLayerToFront = vi.fn();
  invalidateType = vi.fn();
  // A real registry answers a slot; the lightweight LayerApi answers null,
  // which leaves the pane at Leaflet's own z.
  slotOf = vi.fn(() => ({ index: 0, count: 3, role: "overlay" as const }));

  factory = new LayerFactory({
    map,
    panes,
    registerLayer,
    unregisterLayer,
    bringLayerToFront,
    invalidateType,
    slotOf,
  });
};
