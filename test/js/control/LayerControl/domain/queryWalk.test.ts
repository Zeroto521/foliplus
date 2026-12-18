// test/js/control/LayerControl/domain/queryWalk.test.ts - the marker walk behind the point and feature reads.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayerFeatureData } from "#core/layer/index.js";
import { createQueryWalk } from "#control/LayerControl/domain/queryWalk.js";

/** Minimal Leaflet face the walk reads: the two marker constructors and the
 *  identity stamp. The shared setup stub has no L.Marker class, so this file
 *  installs its own and restores the previous global afterwards. */
class FakeMarker {}

class FakeCircleMarker extends FakeMarker {}

const stamps = new WeakMap<object, number>();
let stampId = 0;

beforeEach(() => {
  stampId = 0;
  vi.stubGlobal("L", {
    Marker: FakeMarker,
    CircleMarker: FakeCircleMarker,
    stamp: (obj: object) => {
      let stamp = stamps.get(obj);
      if (stamp === undefined) {
        stamp = ++stampId;
        stamps.set(obj, stamp);
      }
      return stamp;
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

type Extra = Record<string, unknown>;

const markerOf = (lat: number, lng: number, extra: Extra = {}): L.CircleMarker => {
  const marker = new FakeCircleMarker() as unknown as L.CircleMarker;
  Object.assign(marker, { getLatLng: () => ({ lat, lng }) }, extra);
  return marker;
};

/** A container the leaf walk descends: `eachLayer` is its whole contract. */
const groupOf = (children: L.Layer[]): L.LayerGroup =>
  ({
    eachLayer: (fn: (layer: L.Layer) => void) => children.forEach(child => fn(child)),
  }) as unknown as L.LayerGroup;

const walkOf = (children: L.Layer[]) =>
  createQueryWalk({ resolveLayer: () => groupOf(children) });

const featuresOf = (children: L.Layer[]): LayerFeatureData[] => {
  const features: LayerFeatureData[] = [];
  walkOf(children).forEachFeature("g", feature => features.push(feature));
  return features;
};

describe("queryWalk marker contract", () => {
  it("shares one frozen empty properties record when the marker declares none", () => {
    const features = featuresOf([
      markerOf(1, 2, { feature: { properties: {} } }),
      markerOf(3, 4, { feature: { properties: {} } }),
    ]);
    expect(features).toHaveLength(2);
    expect(features[0].properties).toBe(features[1].properties);
    expect(Object.isFrozen(features[0].properties)).toBe(true);
    expect(features[0].properties).toEqual({});
  });

  it("reads a marker with no feature properties at all", () => {
    const features = featuresOf([
      markerOf(1, 2, { feature: {}, value: 5 }),
      markerOf(3, 4, { feature: {}, value: 6 }),
    ]);
    expect(features[0].properties).toEqual({ value: 5 });
    expect(features[1].properties).toEqual({ value: 6 });
  });

  it("still allocates a real record when properties exist", () => {
    const features = featuresOf([
      markerOf(1, 2, { value: 7, feature: { properties: {} } }),
      markerOf(3, 4, { value: 8, feature: { properties: {} } }),
    ]);
    expect(features[0].properties).toEqual({ value: 7 });
    expect(features[0].properties).not.toBe(features[1].properties);
  });

  it("keeps the field sources, their precedence and the internal exclusion", () => {
    const [feature] = featuresOf([
      markerOf(1, 2, {
        value: 10,
        options: { value: 20 },
        feature: { properties: { value: 1, a: 2, __hidden: 3, text: "x" } },
      }),
    ]);
    // Explicit contract wins a same-named GeoJSON property; internal keys and
    // non-numbers never reach the record.
    expect(feature.properties).toEqual({ value: 10, a: 2, "options.value": 20 });
  });

  it("reports the same markers as the point read, in walk order, with stable ids", () => {
    const walk = walkOf([
      markerOf(1, 2, { value: 1, feature: { properties: {} } }),
      markerOf(3, 4, { value: 2, feature: { properties: {} } }),
    ]);
    const points: Array<L.Marker | L.CircleMarker> = [];
    walk.forEachMarker("g", marker => points.push(marker));
    const features: LayerFeatureData[] = [];
    walk.forEachFeature("g", feature => features.push(feature));
    expect(features.map(f => f.id)).toEqual(["g:0", "g:1"]);
    expect(features.map(f => f.geometry)).toEqual([
      { type: "point", lat: 1, lng: 2 },
      { type: "point", lat: 3, lng: 4 },
    ]);
    expect(points).toHaveLength(2);
  });

  it("skips label leaves, markers without a feature and repeated stamps", () => {
    const repeated = markerOf(1, 2, { feature: { properties: {} } });
    const features = featuresOf([
      markerOf(0, 0, { isLabel: true, feature: { properties: {} } }),
      markerOf(0, 1),
      repeated,
      repeated,
    ]);
    expect(features).toHaveLength(1);
    expect(features[0].geometry).toEqual({ type: "point", lat: 1, lng: 2 });
  });
});
