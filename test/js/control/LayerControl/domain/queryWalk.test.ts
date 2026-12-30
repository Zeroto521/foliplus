// test/js/control/LayerControl/domain/queryWalk.test.ts - the marker walk behind the point and feature reads.
import { asLayer } from "#test/core/fixture.js";
import { asDouble } from "#test/fixture.js";
import RealLeaflet from "leaflet";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type LayerFeatureData, countFeatureGeometry } from "#core/layer/index.js";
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

/** A container the leaf walk descends: `eachLayer` is its whole contract, and
 *  `L.Layer` is the whole promise `QueryWalkDeps.resolveLayer` makes — the
 *  fake is not a `LayerGroup` and must not claim to be one. */
const groupOf = (children: L.Layer[]): L.Layer =>
  asLayer({
    eachLayer: (fn: (layer: L.Layer) => void) => children.forEach(child => fn(child)),
  });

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
    walk.forEachPoint("g", marker => points.push(marker));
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

/** A capability-shaped point leaf: getLatLng + feature but neither a Marker nor
 *  a CircleMarker. Real `L.Circle` is NOT this shape - it extends
 *  `L.CircleMarker` - so this models a plugin's pointToLayer result, the case
 *  the capability predicate generalises to. */
const capabilityLeafOf = (lat: number, lng: number, extra: Extra = {}): L.Layer => {
  const leaf = asLayer({
    getLatLng: () => ({ lat, lng }),
    getBounds: () => null,
  });
  Object.assign(leaf, extra);
  return leaf;
};

/** A path leaf: no getLatLng, only the path reads. */
const pathOf = (extra: Extra = {}): L.Layer =>
  asLayer(Object.assign({ getLatLngs: () => [], getBounds: () => null }, extra));

/** A MultiPoint child: no own feature; Leaflet puts it on the parent group,
 *  and the child only carries _eventParents. */
const childOf = (parent: object, lat: number, lng: number): L.CircleMarker =>
  markerOf(lat, lng, { _eventParents: { 1: parent } });

describe("queryWalk point-shape coverage", () => {
  it("walks a capability-shaped leaf carrying a Point feature", () => {
    const [feature] = featuresOf([
      capabilityLeafOf(5, 6, {
        feature: {
          type: "Feature",
          geometry: { type: "Point", coordinates: [6, 5] },
          properties: { a: 1 },
        },
      }),
    ]);
    expect(feature.geometry).toEqual({ type: "point", lat: 5, lng: 6 });
    expect(feature.properties).toEqual({ a: 1 });
  });

  it("walks a capability-shaped leaf whose feature has properties but no geometry", () => {
    // The label browser fixture builds a geometry-less feature on a real L.Circle.
    const [feature] = featuresOf([
      capabilityLeafOf(7, 8, { feature: { properties: { rank: 4 } } }),
    ]);
    expect(feature.properties).toEqual({ rank: 4 });
  });

  it("inherits the MultiPoint feature for every child marker", () => {
    const parent = {
      feature: {
        type: "Feature",
        geometry: { type: "MultiPoint", coordinates: [] },
        properties: { v: 9 },
      },
    };
    const features = featuresOf([
      childOf(parent, 1, 2),
      childOf(parent, 3, 4),
      childOf(parent, 5, 6),
    ]);
    expect(features).toHaveLength(3);
    expect(features.map(f => f.geometry)).toEqual([
      { type: "point", lat: 1, lng: 2 },
      { type: "point", lat: 3, lng: 4 },
      { type: "point", lat: 5, lng: 6 },
    ]);
    expect(features.map(f => f.properties)).toEqual([{ v: 9 }, { v: 9 }, { v: 9 }]);
  });

  it("keeps looking past a feature-less parent group", () => {
    const withFeature = {
      feature: {
        type: "Feature",
        geometry: { type: "MultiPoint", coordinates: [] },
        properties: { v: 1 },
      },
    };
    const features = featuresOf([
      // The first parent has no feature: the loop must continue, not stop.
      markerOf(1, 2, { _eventParents: { 1: {}, 2: withFeature } }),
    ]);
    expect(features).toHaveLength(1);
    expect(features[0].properties).toEqual({ v: 1 });
  });

  it("skips a child whose parent groups carry no feature", () => {
    expect(featuresOf([markerOf(1, 2, { _eventParents: { 1: {} } })])).toHaveLength(0);
  });

  it("never walks Polyline/Polygon/Rectangle leaves", () => {
    const features = featuresOf([
      pathOf({ feature: { geometry: { type: "LineString" }, properties: {} } }),
      pathOf({ feature: { geometry: { type: "Polygon" }, properties: {} } }),
      pathOf({ feature: { geometry: { type: "Polygon" }, properties: {} } }),
    ]);
    expect(features).toHaveLength(0);
  });

  it("rejects a non-point geometry even on a coordinate-bearing leaf", () => {
    const features = featuresOf([
      capabilityLeafOf(1, 2, {
        feature: { geometry: { type: "LineString" }, properties: {} },
      }),
    ]);
    expect(features).toHaveLength(0);
  });

  it("skips a label leaf even when it carries a feature and a coordinate", () => {
    const features = featuresOf([
      capabilityLeafOf(1, 2, { isLabel: true, feature: { properties: {} } }),
    ]);
    expect(features).toHaveLength(0);
  });

  it("skips a plain marker with no feature at all", () => {
    expect(featuresOf([markerOf(1, 2)])).toHaveLength(0);
  });
});

describe("queryWalk against real Leaflet shapes", () => {
  // The outer beforeEach stubs a minimal L for the fake-marker tests; the real
  // shapes need the real classes, or `instanceof` (old walk) would be judged
  // against the stub and lie about production behavior.
  beforeEach(() => {
    vi.stubGlobal("L", RealLeaflet);
  });

  it("keeps a real L.Circle: it is a CircleMarker subclass, so the old walk already took it", () => {
    const circle = new RealLeaflet.Circle([5, 6], { radius: 200 });
    (circle as unknown as { feature: unknown }).feature = {
      type: "Feature",
      geometry: { type: "Point", coordinates: [6, 5] },
      properties: { a: 1 },
    };
    // The attribution correction: Circle is not a gap of the instanceof list.
    expect(circle instanceof RealLeaflet.CircleMarker).toBe(true);
    const [feature] = featuresOf([circle]);
    expect(feature.geometry).toEqual({ type: "point", lat: 5, lng: 6 });
    expect(feature.properties).toEqual({ a: 1 });
  });

  it("inherits a real MultiPoint feature for every child marker", () => {
    const group = RealLeaflet.geoJSON({
      type: "Feature",
      geometry: {
        type: "MultiPoint",
        coordinates: [
          [2, 1],
          [4, 3],
        ],
      },
      properties: { p: 2 },
    } as GeoJSON.Feature);
    const features = featuresOf([group]);
    expect(features.map(f => f.geometry)).toEqual([
      { type: "point", lat: 1, lng: 2 },
      { type: "point", lat: 3, lng: 4 },
    ]);
    expect(features.map(f => f.properties)).toEqual([{ p: 2 }, { p: 2 }]);
  });

  it("walks the Point members of a real GeometryCollection", () => {
    const group = RealLeaflet.geoJSON({
      type: "Feature",
      geometry: {
        type: "GeometryCollection",
        geometries: [{ type: "Point", coordinates: [2, 1] }],
      },
      properties: { p: 1 },
    } as GeoJSON.Feature);
    const features = featuresOf([group]);
    expect(features).toHaveLength(1);
    expect(features[0].geometry).toEqual({ type: "point", lat: 1, lng: 2 });
    expect(features[0].properties).toEqual({ p: 1 });
  });

  it("does not walk the path members of a real GeometryCollection", () => {
    const group = RealLeaflet.geoJSON({
      type: "Feature",
      geometry: {
        type: "GeometryCollection",
        geometries: [
          {
            type: "LineString",
            coordinates: [
              [0, 0],
              [1, 1],
            ],
          },
          {
            type: "Polygon",
            coordinates: [
              [
                [0, 0],
                [1, 1],
                [2, 0],
                [0, 0],
              ],
            ],
          },
        ],
      },
      properties: {},
    } as GeoJSON.Feature);
    expect(featuresOf([group])).toHaveLength(0);
  });
});

describe("geometry census >= consumable point walk (panel count vs heatmap points)", () => {
  beforeEach(() => {
    vi.stubGlobal("L", RealLeaflet);
  });

  const groupOf = (...leaves: L.Layer[]): L.Layer =>
    asLayer({
      eachLayer: (fn: (layer: L.Layer) => void) => leaves.forEach(fn),
    });

  const customLeaf = (
    lat: number,
    lng: number,
    featureEnvelope?: GeoJSON.Feature,
  ): L.Layer =>
    asLayer(
      Object.assign(
        { getLatLng: () => ({ lat, lng }) },
        featureEnvelope ? { feature: featureEnvelope } : {},
      ),
    );

  const withFeature = <T extends L.Layer>(leaf: T, f: GeoJSON.Feature): T => {
    (leaf as T & { feature?: GeoJSON.Feature }).feature = f;
    return leaf;
  };

  const pointFeature: GeoJSON.Feature = {
    type: "Feature",
    geometry: { type: "Point", coordinates: [119, 26] },
    properties: { value: 3 },
  };

  const walkFeatures = (group: L.Layer): LayerFeatureData[] => {
    const features: LayerFeatureData[] = [];
    createQueryWalk({ resolveLayer: () => group }).forEachFeature("g", feature =>
      features.push(feature),
    );
    return features;
  };

  it("counts every geometry leaf, and walks only consumable points in a pure point layer", () => {
    const multiPoint = RealLeaflet.geoJSON({
      type: "Feature",
      geometry: {
        type: "MultiPoint",
        coordinates: [
          [1, 2],
          [3, 4],
        ],
      },
      properties: { value: 7 },
    } as GeoJSON.Feature);
    const collection = RealLeaflet.geoJSON({
      type: "Feature",
      geometry: {
        type: "GeometryCollection",
        geometries: [
          { type: "Point", coordinates: [5, 6] },
          {
            type: "LineString",
            coordinates: [
              [0, 0],
              [1, 1],
            ],
          },
          {
            type: "Polygon",
            coordinates: [
              [
                [0, 0],
                [1, 0],
                [0, 1],
                [0, 0],
              ],
            ],
          },
        ],
      },
      properties: { value: 9 },
    } as GeoJSON.Feature);
    const circle = withFeature(
      new RealLeaflet.Circle([26, 119], { radius: 10 }),
      pointFeature,
    );
    const group = groupOf(
      new RealLeaflet.Marker([26, 119]), // bare: geometry census only
      customLeaf(26, 119, pointFeature), // custom getLatLng + feature: both
      customLeaf(26, 119), // custom getLatLng without feature: census only
      multiPoint, // two inherited-feature markers
      collection, // one point marker + line + polygon members
      circle, // real Circle with a Point feature
    );

    const features = walkFeatures(group);
    expect(countFeatureGeometry(group)).toBe(9);
    expect(features).toHaveLength(5);
    expect(countFeatureGeometry(group)).toBeGreaterThanOrEqual(features.length);
    expect(features.map(f => f.properties)).toEqual([
      { value: 3 },
      { value: 7 },
      { value: 7 },
      { value: 9 },
      { value: 3 },
    ]);
  });

  it("walks zero points for pure line/polygon layers while the geometry census counts them", () => {
    const paths = groupOf(
      new RealLeaflet.Polygon([
        [0, 0],
        [1, 0],
        [0, 1],
      ]),
      new RealLeaflet.Polyline([
        [0, 0],
        [1, 1],
      ]),
    );
    expect(countFeatureGeometry(paths)).toBe(2);
    expect(walkFeatures(paths)).toEqual([]);
  });

  it("walks only the consumable points of a Point + Polygon mixed layer", () => {
    const mixed = groupOf(
      withFeature(new RealLeaflet.Marker([26, 119]), pointFeature),
      withFeature(
        new RealLeaflet.Polygon([
          [0, 0],
          [1, 0],
          [0, 1],
        ]),
        {
          type: "Feature",
          geometry: { type: "Polygon", coordinates: [] },
          properties: {},
        },
      ),
    );
    const features = walkFeatures(mixed);
    expect(countFeatureGeometry(mixed)).toBe(2);
    expect(features).toHaveLength(1);
    expect(countFeatureGeometry(mixed)).toBeGreaterThanOrEqual(features.length);
  });

  it("excludes label leaves from both the census and the walk", () => {
    const labelMarker = withFeature(new RealLeaflet.Marker([26, 119]), pointFeature);
    asDouble<{ isLabel: boolean }>(labelMarker).isLabel = true;
    const labelCircle = withFeature(
      new RealLeaflet.CircleMarker([26, 119], {}),
      pointFeature,
    );
    asDouble<{ isLabel: boolean }>(labelCircle).isLabel = true;
    const labelled = groupOf(labelMarker, labelCircle);
    expect(countFeatureGeometry(labelled)).toBe(0);
    expect(walkFeatures(labelled)).toEqual([]);
  });

  it("walks real Circle/CircleMarker points but rejects Polygon/Polyline subclasses that add getLatLng", () => {
    class PointLikePolygon extends RealLeaflet.Polygon {
      getLatLng = () => ({ lat: 0, lng: 0 });
    }
    const polygon = withFeature(
      new PointLikePolygon([
        [0, 0],
        [1, 0],
        [0, 1],
      ]),
      pointFeature,
    );
    const circle = withFeature(
      new RealLeaflet.Circle([26, 119], { radius: 10 }),
      pointFeature,
    );
    const circleMarker = withFeature(
      new RealLeaflet.CircleMarker([26, 119], {}),
      pointFeature,
    );
    const group = groupOf(polygon, circle, circleMarker);
    const walk = createQueryWalk({ resolveLayer: () => group });
    const points: L.Layer[] = [];
    walk.forEachPoint("g", leaf => points.push(leaf));

    expect(points).toEqual([circle, circleMarker]);
    expect(walkFeatures(group)).toHaveLength(2);
    expect(countFeatureGeometry(group)).toBe(3);
  });
});
