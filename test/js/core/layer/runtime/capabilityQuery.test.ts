// test/js/core/layer/runtime/capabilityQuery - findLayer resolves an id through
// the registry bridge first, then the Leaflet stamp and window fallbacks.
import { afterEach, describe, expect, it } from "vitest";
import { LayerInfoRegistry } from "#core/layer/index.js";
import { findLayer } from "#core/layer/runtime/capabilityQuery.js";
import { layerLookupOf, registerLayerLookup } from "#core/layer/runtime/layerLookup.js";

const marker = (id: string): L.Layer =>
  ({ id, options: {}, getLatLng: () => ({ lat: 0, lng: 0 }) }) as unknown as L.Layer;

const fakeMap = (): L.Map => ({ _layers: {} }) as unknown as L.Map;

const globals: string[] = [];
const setGlobal = (id: string, layer: L.Layer): void => {
  (window as unknown as Record<string, unknown>)[id] = layer;
  globals.push(id);
};

afterEach(() => {
  for (const id of globals.splice(0)) {
    delete (window as unknown as Record<string, unknown>)[id];
  }
});

describe("findLayer", () => {
  it("resolves a createLayers-registered id through the registry bridge", () => {
    const map = fakeMap();
    const layer = marker("created");
    // The registry bridge is the only path that knows this id: no Leaflet
    // stamp is keyed by it and no window global exists.
    registerLayerLookup(map, id => (id === "created" ? layer : null));
    expect(findLayer(map, "created")).toBe(layer);
  });

  it("registers the bridge when a LayerInfoRegistry is constructed with a map", () => {
    const map = fakeMap();
    new LayerInfoRegistry([], map);
    expect(layerLookupOf(map)).toBeTypeOf("function");
    expect(layerLookupOf(map)?.("unknown")).toBeNull();
  });

  it("keeps the old window fallback when no lookup is registered", () => {
    const map = fakeMap();
    const layer = marker("global-one");
    setGlobal("global-one", layer);
    expect(findLayer(map, "global-one")).toBe(layer);
  });

  it("falls back to window when the lookup returns null", () => {
    const map = fakeMap();
    registerLayerLookup(map, () => null);
    const layer = marker("global-two");
    setGlobal("global-two", layer);
    expect(findLayer(map, "global-two")).toBe(layer);
  });

  it("prefers the registry over a window global of the same id", () => {
    // New semantics: the registry is more authoritative than a page global.
    const map = fakeMap();
    const registered = marker("both");
    const global = marker("both-global");
    registerLayerLookup(map, id => (id === "both" ? registered : null));
    setGlobal("both", global);
    expect(findLayer(map, "both")).toBe(registered);
  });

  it("keeps two maps isolated", () => {
    const first = fakeMap();
    const second = fakeMap();
    const layer = marker("first-only");
    registerLayerLookup(first, () => layer);
    expect(findLayer(first, "x")).toBe(layer);
    expect(findLayer(second, "x")).toBeNull();
  });
});
