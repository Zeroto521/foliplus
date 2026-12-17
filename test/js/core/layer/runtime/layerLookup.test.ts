// test/js/core/layer/runtime/layerLookup - the per-map id -> Leaflet layer bridge.
//
// The registry owns the id -> layer truth and registers one lookup per map; findLayer
// asks it first. The map is the WeakMap key, so isolation per map and last-registration-
// wins are the contract this file pins.
import { describe, expect, it } from "vitest";
import { layerLookupOf, registerLayerLookup } from "#core/layer/runtime/layerLookup.js";

const mapOf = (): L.Map => ({}) as L.Map;

describe("layerLookup", () => {
  it("answers the registered lookup for its own map", () => {
    const map = mapOf();
    const marker = {} as L.Layer;
    const lookup = (id: string) => (id === "a" ? marker : null);
    registerLayerLookup(map, lookup);
    expect(layerLookupOf(map)).toBe(lookup);
    expect(layerLookupOf(map)?.("a")).toBe(marker);
    expect(layerLookupOf(map)?.("b")).toBeNull();
  });

  it("keeps maps isolated and lets the last registration win", () => {
    const first = mapOf();
    const second = mapOf();
    const one = () => null;
    const two = () => null;
    registerLayerLookup(first, one);
    registerLayerLookup(second, two);
    expect(layerLookupOf(first)).toBe(one);
    expect(layerLookupOf(second)).toBe(two);
    registerLayerLookup(first, two);
    expect(layerLookupOf(first)).toBe(two);
  });

  it("answers undefined for a map that never registered", () => {
    expect(layerLookupOf(mapOf())).toBeUndefined();
  });
});
