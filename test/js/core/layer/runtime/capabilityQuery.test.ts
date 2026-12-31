import { asLayer } from "#test/core/fixture.js";
import { asDouble } from "#test/fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LayerRegistry,
  deriveLayerKind,
  findLayer,
  isPaintedAtZoom,
  makeLayerInPanes,
} from "#core/layer/index.js";
import { layerLookupOf, registerLayerLookup } from "#core/layer/runtime/layerLookup.js";

const globals: string[] = [];
const setGlobal = (id: string, layer: L.Layer): void => {
  asDouble<Record<string, unknown>>(window)[id] = layer;
  globals.push(id);
};

afterEach(() => {
  for (const id of globals.splice(0)) {
    delete asDouble<Record<string, unknown>>(window)[id];
  }
});

describe("findLayer", () => {
  it("resolves a layer from map._layers", () => {
    const layer = {};
    const map = { _layers: { foo: layer } };
    expect(findLayer(map, "foo")).toBe(layer);
  });

  it("resolves a layer from a window global", () => {
    const layer = {};
    asDouble<Record<string, unknown>>(window).myLayer = layer;
    expect(findLayer({}, "myLayer")).toBe(layer);
    delete asDouble<Record<string, unknown>>(window).myLayer;
  });

  it("returns null when the layer is unknown", () => {
    expect(findLayer({}, "nope")).toBeNull();
  });

  it("returns null when no browser window exists", () => {
    // The lookup is also imported by non-DOM Node entry points; without the
    // guard the window id read would throw before the map lookup could answer.
    vi.stubGlobal("window", undefined);
    let found: L.Layer | null;
    try {
      found = findLayer({}, "myLayer");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(found).toBeNull();
  });

  it("resolves a createLayers-registered id through the registry bridge", () => {
    // The bridge is the only path that knows this id: no Leaflet stamp is
    // keyed by it and no window global exists.
    const map: L.Map = { _layers: {} };
    const layer = { options: {} } as L.Layer;
    registerLayerLookup(map, id => (id === "created" ? layer : null));
    expect(findLayer(map, "created")).toBe(layer);
  });

  it("registers the bridge when a LayerRegistry is constructed with a map", () => {
    const map: L.Map = { _layers: {} };
    new LayerRegistry([], map);
    expect(layerLookupOf(map)).toBeTypeOf("function");
    expect(layerLookupOf(map)?.("unknown")).toBeNull();
  });

  it("falls back to window when the lookup returns null", () => {
    const map: L.Map = { _layers: {} };
    registerLayerLookup(map, () => null);
    const layer = { options: {} } as L.Layer;
    setGlobal("global-two", layer);
    expect(findLayer(map, "global-two")).toBe(layer);
  });

  it("prefers the registry over a window global of the same id", () => {
    // New semantics: the registry is more authoritative than a page global.
    const map: L.Map = { _layers: {} };
    const registered = { options: {} } as L.Layer;
    const global = { options: {} } as L.Layer;
    registerLayerLookup(map, id => (id === "both" ? registered : null));
    setGlobal("both", global);
    expect(findLayer(map, "both")).toBe(registered);
  });

  it("keeps two maps isolated", () => {
    const first: L.Map = { _layers: {} };
    const second: L.Map = { _layers: {} };
    const layer = { options: {} } as L.Layer;
    registerLayerLookup(first, () => layer);
    expect(findLayer(first, "x")).toBe(layer);
    expect(findLayer(second, "x")).toBeNull();
  });
});

describe("isPaintedAtZoom", () => {
  const makeMap = (zoom: number): L.Map => ({
    getZoom: () => zoom,
    hasLayer: (layer: L.Layer) => layer !== null,
  });

  it("returns false for a layer not on the map", () => {
    const map: L.Map = { getZoom: () => 3, hasLayer: () => false };
    const layer = { options: {} } as L.Layer;
    expect(isPaintedAtZoom(map, layer)).toBe(false);
  });

  it("returns false when the zoom is below the layer's minZoom", () => {
    const map = makeMap(1);
    const layer = { options: { minZoom: 3, maxZoom: 4 } } as L.Layer;
    expect(isPaintedAtZoom(map, layer)).toBe(false);
  });

  it("returns false when the zoom is above the layer's maxZoom", () => {
    const map = makeMap(5);
    const layer = { options: { minZoom: 3, maxZoom: 4 } } as L.Layer;
    expect(isPaintedAtZoom(map, layer)).toBe(false);
  });

  it("returns true when the zoom is inside the layer's range", () => {
    const map = makeMap(3);
    const layer = { options: { minZoom: 3, maxZoom: 4 } } as L.Layer;
    expect(isPaintedAtZoom(map, layer)).toBe(true);
  });

  it("skips the range check for layers without minZoom/maxZoom", () => {
    const map = makeMap(7);
    const layer = { options: {} } as L.Layer;
    expect(isPaintedAtZoom(map, layer)).toBe(true);
  });

  it("checks each endpoint independently — minZoom without maxZoom", () => {
    const map = makeMap(5);
    const layer = { options: { minZoom: 3 } } as L.Layer;
    expect(isPaintedAtZoom(map, layer)).toBe(true);
    const low = makeMap(2);
    expect(isPaintedAtZoom(low, layer)).toBe(false);
  });

  it("checks each endpoint independently — maxZoom without minZoom", () => {
    const map = makeMap(2);
    const layer = { options: { maxZoom: 3 } } as L.Layer;
    expect(isPaintedAtZoom(map, layer)).toBe(true);
    const high = makeMap(4);
    expect(isPaintedAtZoom(high, layer)).toBe(false);
  });

  it("treats a null layer as not painting", () => {
    const map = makeMap(3);
    expect(isPaintedAtZoom(map, null)).toBe(false);
  });

  it("handles a layer with no options object (no declared range)", () => {
    const map = makeMap(7);
    const layer = {} as L.Layer;
    expect(isPaintedAtZoom(map, layer)).toBe(true);
  });
});

describe("makeLayerInPanes", () => {
  const leafWithPane = (pane?: string) => asLayer({ options: { pane } });

  it("matches a leaf whose options.pane is in the list", () => {
    const match = makeLayerInPanes(["overlayPane", "measure"]);
    expect(match(leafWithPane("overlayPane"))).toBe(true);
  });

  it("rejects a leaf whose options.pane is not in the list", () => {
    const match = makeLayerInPanes(["overlayPane"]);
    expect(match(leafWithPane("measure"))).toBe(false);
  });

  it("rejects a leaf with no options.pane", () => {
    const match = makeLayerInPanes(["overlayPane"]);
    expect(match(leafWithPane())).toBe(false);
  });

  it("rejects a leaf with no options at all", () => {
    const match = makeLayerInPanes(["overlayPane"]);
    expect(match(asLayer({}))).toBe(false);
  });

  it("matches nothing against an empty pane list", () => {
    const match = makeLayerInPanes([]);
    expect(match(leafWithPane("overlayPane"))).toBe(false);
  });
});

describe("kind derivation", () => {
  it("a declared kind wins over every derived source", () => {
    expect(deriveLayerKind({ kind: "cluster", color: "#fff" })).toBe("cluster");
    expect(deriveLayerKind({ color: "#fff", custom: {} })).toBe("solid");
    expect(deriveLayerKind({ custom: {}, hasCanvas: true })).toBe("custom");
    expect(deriveLayerKind({ hasCanvas: true })).toBe("canvas");
  });

  it("an unknown or absent carrier falls back to vector", () => {
    expect(deriveLayerKind({ layer: {} as L.Layer })).toBe("vector");
    expect(deriveLayerKind({})).toBe("vector");
  });
});
