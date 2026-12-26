// test/js/core/layer/geometry.test.ts — shared geometry-family predicates, type and census.
import { asLayer } from "#test/core/fixture.js";
import RealLeaflet from "leaflet";
import { describe, expect, it } from "vitest";
import geometrySource from "#core/layer/geometry?raw";
import {
  countFeatureGeometry,
  getGeometryType,
  isLineGeometryLeaf,
  isPathGeometryLeaf,
  isPointFeatureLeaf,
  isPointGeometryLeaf,
  pointFeatureOf,
} from "#core/layer/index.js";

// The shared predicates are capability/instanceof checks against the real
// Leaflet prototypes (Marker / CircleMarker / Circle / Polygon / Polyline /
// FeatureGroup). The shared setup mock has no real class hierarchy, so this
// file runs against the real library for its whole scope.
window.L = RealLeaflet as unknown as typeof window.L;

type Feature = GeoJSON.Feature;

const withFeature = <T extends L.Layer>(leaf: T, feature: unknown): T => {
  (leaf as T & { feature?: unknown }).feature = feature;
  return leaf;
};

const feature = (
  geometry?: GeoJSON.Geometry | null,
  properties: Record<string, unknown> = {},
): Feature =>
  ({
    type: "Feature",
    properties,
    ...(geometry === undefined ? {} : { geometry }),
  }) as Feature;

const pointFeature = (): Feature => feature({ type: "Point", coordinates: [1, 2] });

const wrap = (...leaves: L.Layer[]) => ({
  eachLayer: (fn: (l: L.Layer) => void) => leaves.forEach(fn),
});

const eachChild = (group: L.LayerGroup): L.Layer[] => {
  const out: L.Layer[] = [];
  group.eachLayer((l: L.Layer) => out.push(l));
  return out;
};

/** First leaf under a real L.GeoJSON group: descend the outer wrapper(s). */
const firstLeaf = (group: L.LayerGroup): L.Layer => {
  let current: L.Layer = group;
  while (typeof (current as { eachLayer?: unknown }).eachLayer === "function") {
    const children = eachChild(current as L.LayerGroup);
    if (children.length === 0) return current;
    current = children[0];
  }
  return current;
};

const customPointLeaf = (extra: Record<string, unknown> = {}): L.Layer =>
  asLayer(Object.assign({ getLatLng: () => ({ lat: 3, lng: 4 }) }, extra));

describe("isPointGeometryLeaf", () => {
  it.each([
    ["L.Marker", () => new RealLeaflet.Marker([1, 2])],
    ["bare L.Marker (no feature)", () => new RealLeaflet.Marker([1, 2])],
    ["L.CircleMarker", () => new RealLeaflet.CircleMarker([1, 2], {})],
    ["L.Circle", () => new RealLeaflet.Circle([1, 2], { radius: 100 })],
    ["custom getLatLng leaf", () => customPointLeaf()],
  ])("admits %s by coordinate capability", (_label, make) => {
    expect(isPointGeometryLeaf(make())).toBe(true);
  });

  it("admits a Marker with a feature and one without alike", () => {
    expect(
      isPointGeometryLeaf(withFeature(new RealLeaflet.Marker([1, 2]), pointFeature())),
    ).toBe(true);
    expect(isPointGeometryLeaf(new RealLeaflet.Marker([1, 2]))).toBe(true);
  });

  it.each([
    [
      "L.Polygon",
      () =>
        new RealLeaflet.Polygon([
          [0, 0],
          [1, 0],
          [0, 1],
        ]),
    ],
    [
      "L.Polyline",
      () =>
        new RealLeaflet.Polyline([
          [0, 0],
          [1, 1],
        ]),
    ],
    [
      "L.Rectangle",
      () =>
        new RealLeaflet.Rectangle([
          [0, 0],
          [1, 1],
        ]),
    ],
  ])("rejects path leaf %s", (_label, make) => {
    expect(isPointGeometryLeaf(make())).toBe(false);
  });

  it("rejects a Polygon/Polyline subclass that adds getLatLng (path family wins)", () => {
    class PointLikePolygon extends RealLeaflet.Polygon {
      getLatLng = () => ({ lat: 0, lng: 0 });
    }

    class PointLikeLine extends RealLeaflet.Polyline {
      getLatLng = () => ({ lat: 0, lng: 0 });
    }
    expect(
      isPointGeometryLeaf(
        new PointLikePolygon([
          [0, 0],
          [1, 0],
          [0, 1],
        ]),
      ),
    ).toBe(false);
    expect(
      isPointGeometryLeaf(
        new PointLikeLine([
          [0, 0],
          [1, 1],
        ]),
      ),
    ).toBe(false);
  });

  it("rejects a label leaf even when it carries getLatLng", () => {
    const label = customPointLeaf({ isLabel: true });
    expect(isPointGeometryLeaf(label)).toBe(false);
    const labelMarker = withFeature(new RealLeaflet.Marker([1, 2]), pointFeature());
    (labelMarker as unknown as { isLabel: boolean }).isLabel = true;
    expect(isPointGeometryLeaf(labelMarker)).toBe(false);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["number", 42],
    ["string", "marker"],
    ["empty object", {}],
    ["non-function getLatLng", { getLatLng: "nope" }],
  ])("is safe and false for %s", (_label, value) => {
    expect(isPointGeometryLeaf(value as never)).toBe(false);
  });
});

describe("pointFeatureOf", () => {
  it("returns the leaf's own feature", () => {
    const own = pointFeature();
    const marker = withFeature(new RealLeaflet.Marker([1, 2]), own);
    expect(pointFeatureOf(marker)).toBe(own);
  });

  it("prefers the own feature over an inherited one", () => {
    const own = feature({ type: "Point", coordinates: [9, 9] }, { source: "own" });
    const parent = {
      feature: feature({ type: "MultiPoint", coordinates: [] }, { source: "parent" }),
    };
    const marker = withFeature(new RealLeaflet.Marker([1, 2]), own);
    (marker as unknown as { _eventParents: Record<number, object> })._eventParents = {
      1: parent,
    };
    expect(pointFeatureOf(marker)).toBe(own);
  });

  it("inherits a direct parent feature through _eventParents", () => {
    const parentFeature = feature({ type: "MultiPoint", coordinates: [] }, { v: 9 });
    const parent = { feature: parentFeature };
    const child = customPointLeaf({ _eventParents: { 1: parent } });
    expect(pointFeatureOf(child)).toBe(parentFeature);
  });

  it("keeps looking past a feature-less parent", () => {
    const withFeatureParent = {
      feature: feature({ type: "MultiPoint", coordinates: [] }, { v: 1 }),
    };
    const child = customPointLeaf({ _eventParents: { 1: {}, 2: withFeatureParent } });
    expect(pointFeatureOf(child)?.properties).toEqual({ v: 1 });
  });

  it("walks past a feature-less direct parent to a grandparent feature", () => {
    const grandFeature = feature(
      { type: "GeometryCollection", geometries: [] },
      { v: 3 },
    );
    const grandparent = { feature: grandFeature };
    const parent = { _eventParents: { 1: grandparent } };
    const child = customPointLeaf({ _eventParents: { 1: parent } });
    expect(pointFeatureOf(child)).toBe(grandFeature);
  });

  it("terminates on a cyclic _eventParents graph and still finds a feature", () => {
    const a: Record<string, unknown> = {};
    const b: Record<string, unknown> = { feature: feature(undefined, { v: 4 }) };
    a._eventParents = { 1: b };
    b._eventParents = { 1: a };
    const child = customPointLeaf({ _eventParents: { 1: a } });
    expect(pointFeatureOf(child)?.properties).toEqual({ v: 4 });
  });

  it("terminates on a cycle with no feature anywhere", () => {
    const a: Record<string, unknown> = {};
    const b: Record<string, unknown> = { _eventParents: { 1: a } };
    a._eventParents = { 1: b };
    const child = customPointLeaf({ _eventParents: { 1: a } });
    expect(pointFeatureOf(child)).toBeUndefined();
  });

  it("caps the ancestor walk at 32 levels", () => {
    const chain = (depth: number, withFeatureAtTop: boolean): L.Layer => {
      let node: Record<string, unknown> = withFeatureAtTop
        ? { feature: feature({ type: "MultiPoint", coordinates: [] }) }
        : {};
      for (let i = 0; i < depth; i++) node = { _eventParents: { 1: node } };
      return customPointLeaf({ _eventParents: { 1: node } });
    };
    // The feature sits 32 levels up: reached. One level deeper: capped off.
    expect(pointFeatureOf(chain(31, true))).toBeDefined();
    expect(pointFeatureOf(chain(32, true))).toBeUndefined();
  });

  it("returns undefined for a feature-less leaf and for non-object input", () => {
    expect(pointFeatureOf(new RealLeaflet.Marker([1, 2]))).toBeUndefined();
    expect(
      pointFeatureOf(customPointLeaf({ _eventParents: { 1: {} } })),
    ).toBeUndefined();
    expect(
      pointFeatureOf(withFeature(new RealLeaflet.Marker([1, 2]), null)),
    ).toBeUndefined();
    expect(pointFeatureOf(null)).toBeUndefined();
    expect(pointFeatureOf(undefined)).toBeUndefined();
    expect(pointFeatureOf(7 as never)).toBeUndefined();
  });

  it("inherits the MultiPoint feature Leaflet stores on the FeatureGroup", () => {
    const group = RealLeaflet.geoJSON(
      feature(
        {
          type: "MultiPoint",
          coordinates: [
            [1, 2],
            [3, 4],
          ],
        },
        { p: 2 },
      ) as Feature,
    );
    const marker = firstLeaf(group);
    expect(marker instanceof RealLeaflet.Marker).toBe(true);
    expect(pointFeatureOf(marker)?.geometry?.type).toBe("MultiPoint");
    expect(pointFeatureOf(marker)?.properties).toEqual({ p: 2 });
  });

  it("inherits the GeometryCollection feature for its point member", () => {
    const group = RealLeaflet.geoJSON(
      feature(
        {
          type: "GeometryCollection",
          geometries: [
            { type: "Point", coordinates: [1, 2] },
            {
              type: "LineString",
              coordinates: [
                [0, 0],
                [1, 1],
              ],
            },
          ],
        },
        { p: 5 },
      ) as Feature,
    );
    const leaves = eachChild(eachChild(group)[0] as L.LayerGroup);
    const marker = leaves.find(l => l instanceof RealLeaflet.Marker)!;
    expect(pointFeatureOf(marker)?.geometry?.type).toBe("GeometryCollection");
    expect(pointFeatureOf(marker)?.properties).toEqual({ p: 5 });
  });
});

describe("isLineGeometryLeaf / isPathGeometryLeaf", () => {
  it("classifies Polygon and Rectangle as path but never as line (Polygon wins)", () => {
    const polygon = new RealLeaflet.Polygon([
      [0, 0],
      [1, 0],
      [0, 1],
    ]);
    const rectangle = new RealLeaflet.Rectangle([
      [0, 0],
      [1, 1],
    ]);
    for (const leaf of [polygon, rectangle]) {
      expect(isPathGeometryLeaf(leaf)).toBe(true);
      expect(isLineGeometryLeaf(leaf)).toBe(false);
    }
  });

  it("classifies a non-polygon Polyline as both path and line", () => {
    const line = new RealLeaflet.Polyline([
      [0, 0],
      [1, 1],
    ]);
    expect(isPathGeometryLeaf(line)).toBe(true);
    expect(isLineGeometryLeaf(line)).toBe(true);
  });

  it("does not require a feature on a path leaf", () => {
    const barePolygon = new RealLeaflet.Polygon([
      [0, 0],
      [1, 0],
      [0, 1],
    ]);
    const bareLine = new RealLeaflet.Polyline([
      [0, 0],
      [1, 1],
    ]);
    expect(isPathGeometryLeaf(barePolygon)).toBe(true);
    expect(isLineGeometryLeaf(bareLine)).toBe(true);
    const withFeatureLine = withFeature(
      new RealLeaflet.Polyline([
        [0, 0],
        [1, 1],
      ]),
      pointFeature(),
    );
    expect(isLineGeometryLeaf(withFeatureLine)).toBe(true);
  });

  it("rejects every point-family leaf, including custom getLatLng leaves", () => {
    const leaves = [
      new RealLeaflet.Marker([1, 2]),
      new RealLeaflet.CircleMarker([1, 2], {}),
      new RealLeaflet.Circle([1, 2], { radius: 10 }),
      customPointLeaf(),
      customPointLeaf({ feature: pointFeature() }),
    ];
    for (const leaf of leaves) {
      expect(isPathGeometryLeaf(leaf)).toBe(false);
      expect(isLineGeometryLeaf(leaf)).toBe(false);
    }
  });

  it("is safe and false for null/non-object input", () => {
    for (const value of [null, undefined, 1, "line", {}]) {
      expect(isPathGeometryLeaf(value)).toBe(false);
      expect(isLineGeometryLeaf(value)).toBe(false);
    }
  });
});

describe("isPointFeatureLeaf", () => {
  it.each([
    ["Point geometry", feature({ type: "Point", coordinates: [1, 2] })],
    ["MultiPoint geometry", feature({ type: "MultiPoint", coordinates: [] })],
    [
      "GeometryCollection geometry",
      feature({ type: "GeometryCollection", geometries: [] }),
    ],
    ["no geometry", feature(undefined, { v: 1 })],
    ["null geometry", feature(null, { v: 1 })],
  ])("admits a Marker with a feature carrying %s", (_label, feat) => {
    expect(isPointFeatureLeaf(withFeature(new RealLeaflet.Marker([1, 2]), feat))).toBe(
      true,
    );
  });

  it.each([
    [
      "LineString",
      feature({
        type: "LineString",
        coordinates: [
          [0, 0],
          [1, 1],
        ],
      }),
    ],
    [
      "Polygon",
      feature({
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [1, 0],
            [0, 1],
            [0, 0],
          ],
        ],
      }),
    ],
  ])(
    "rejects a coordinate-bearing leaf whose feature geometry is %s",
    (_label, feat) => {
      expect(
        isPointFeatureLeaf(withFeature(new RealLeaflet.Marker([1, 2]), feat)),
      ).toBe(false);
      expect(isPointFeatureLeaf(withFeature(customPointLeaf(), feat))).toBe(false);
    },
  );

  it("rejects a bare Marker/CircleMarker/Circle without a feature", () => {
    expect(isPointFeatureLeaf(new RealLeaflet.Marker([1, 2]))).toBe(false);
    expect(isPointFeatureLeaf(new RealLeaflet.CircleMarker([1, 2], {}))).toBe(false);
    expect(isPointFeatureLeaf(new RealLeaflet.Circle([1, 2], { radius: 100 }))).toBe(
      false,
    );
  });

  it("rejects a Circle with polygon geometry but admits one with a Point feature", () => {
    const polygon = feature({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [0, 1],
          [0, 0],
        ],
      ],
    });
    expect(
      isPointFeatureLeaf(
        withFeature(new RealLeaflet.Circle([1, 2], { radius: 100 }), polygon),
      ),
    ).toBe(false);
    expect(
      isPointFeatureLeaf(
        withFeature(new RealLeaflet.Circle([1, 2], { radius: 100 }), pointFeature()),
      ),
    ).toBe(true);
  });

  it("admits a custom getLatLng leaf with own or inherited point feature", () => {
    const own = customPointLeaf({ feature: pointFeature() });
    expect(isPointFeatureLeaf(own)).toBe(true);
    const inherited = customPointLeaf({
      _eventParents: {
        1: { feature: feature({ type: "MultiPoint", coordinates: [] }) },
      },
    });
    expect(isPointFeatureLeaf(inherited)).toBe(true);
  });

  it("rejects a custom getLatLng leaf with no feature and a label with a point feature", () => {
    expect(isPointFeatureLeaf(customPointLeaf())).toBe(false);
    expect(
      isPointFeatureLeaf(customPointLeaf({ isLabel: true, feature: pointFeature() })),
    ).toBe(false);
  });

  it("rejects real Polygon/Polyline leaves even with a Point feature", () => {
    const poly = withFeature(
      new RealLeaflet.Polygon([
        [0, 0],
        [1, 0],
        [0, 1],
      ]),
      pointFeature(),
    );
    const line = withFeature(
      new RealLeaflet.Polyline([
        [0, 0],
        [1, 1],
      ]),
      pointFeature(),
    );
    expect(isPointFeatureLeaf(poly)).toBe(false);
    expect(isPointFeatureLeaf(line)).toBe(false);
  });

  it("rejects a custom Polygon/Polyline subclass carrying getLatLng + a Point feature", () => {
    class PointLikePolygon extends RealLeaflet.Polygon {
      getLatLng = () => ({ lat: 0, lng: 0 });
    }

    class PointLikeLine extends RealLeaflet.Polyline {
      getLatLng = () => ({ lat: 0, lng: 0 });
    }
    const poly = withFeature(
      new PointLikePolygon([
        [0, 0],
        [1, 0],
        [0, 1],
      ]),
      pointFeature(),
    );
    const line = withFeature(
      new PointLikeLine([
        [0, 0],
        [1, 1],
      ]),
      pointFeature(),
    );
    expect(isPointFeatureLeaf(poly)).toBe(false);
    expect(isPointFeatureLeaf(line)).toBe(false);
  });

  it("still admits real CircleMarker and Circle with a Point feature (Path subclasses that are not Polygon/Polyline)", () => {
    const circleMarker = withFeature(
      new RealLeaflet.CircleMarker([1, 2], {}),
      pointFeature(),
    );
    const circle = withFeature(
      new RealLeaflet.Circle([1, 2], { radius: 10 }),
      pointFeature(),
    );
    expect(isPointFeatureLeaf(circleMarker)).toBe(true);
    expect(isPointFeatureLeaf(circle)).toBe(true);
  });

  it("is safe for null/non-object input", () => {
    expect(isPointFeatureLeaf(null)).toBe(false);
    expect(isPointFeatureLeaf(undefined)).toBe(false);
    expect(isPointFeatureLeaf("x" as never)).toBe(false);
  });

  it("admits only the point members of a real GeometryCollection", () => {
    const group = RealLeaflet.geoJSON(
      feature({
        type: "GeometryCollection",
        geometries: [
          { type: "Point", coordinates: [1, 2] },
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
      }) as Feature,
    );
    const leaves = eachChild(eachChild(group)[0] as L.LayerGroup);
    expect(leaves.filter(l => isPointFeatureLeaf(l))).toHaveLength(1);
    expect(leaves.filter(l => isPointFeatureLeaf(l))[0]).toBeInstanceOf(
      RealLeaflet.Marker,
    );
  });

  it("admits every child marker of a real MultiPoint", () => {
    const group = RealLeaflet.geoJSON(
      feature({
        type: "MultiPoint",
        coordinates: [
          [1, 2],
          [3, 4],
        ],
      }) as Feature,
    );
    const leaves = eachChild(eachChild(group)[0] as L.LayerGroup);
    expect(leaves).toHaveLength(2);
    expect(leaves.every(l => isPointFeatureLeaf(l))).toBe(true);
  });
});

describe("getGeometryType", () => {
  it("returns polygon for L.Polygon leaves and Rectangle", () => {
    expect(
      getGeometryType(
        wrap(
          new RealLeaflet.Polygon([
            [0, 0],
            [1, 0],
            [0, 1],
          ]),
        ) as never,
      ),
    ).toBe("polygon");
    expect(
      getGeometryType(
        wrap(
          new RealLeaflet.Rectangle([
            [0, 0],
            [1, 1],
          ]),
        ) as never,
      ),
    ).toBe("polygon");
  });

  it("returns line for L.Polyline leaves", () => {
    expect(
      getGeometryType(
        wrap(
          new RealLeaflet.Polyline([
            [0, 0],
            [1, 1],
          ]),
        ) as never,
      ),
    ).toBe("line");
  });

  it("returns point for markers with or without feature", () => {
    const withFeat = withFeature(new RealLeaflet.Marker([1, 2]), pointFeature());
    expect(getGeometryType(wrap(withFeat) as never)).toBe("point");
    expect(getGeometryType(wrap(new RealLeaflet.Marker([1, 2])) as never)).toBe(
      "point",
    );
  });

  it("returns point for a bare CircleMarker/Circle and a custom getLatLng leaf", () => {
    expect(
      getGeometryType(wrap(new RealLeaflet.CircleMarker([1, 2], {})) as never),
    ).toBe("point");
    expect(
      getGeometryType(wrap(new RealLeaflet.Circle([1, 2], { radius: 50 })) as never),
    ).toBe("point");
    expect(getGeometryType(wrap(customPointLeaf()) as never)).toBe("point");
  });

  it("returns point for a custom getLatLng leaf with own or inherited point feature", () => {
    const own = customPointLeaf({ feature: pointFeature() });
    expect(getGeometryType(wrap(own) as never)).toBe("point");
    const inherited = customPointLeaf({
      _eventParents: {
        1: { feature: feature({ type: "MultiPoint", coordinates: [] }) },
      },
    });
    expect(getGeometryType(wrap(inherited) as never)).toBe("point");
  });

  it("treats a Marker + CircleMarker mix as one point family", () => {
    const group = wrap(
      new RealLeaflet.Marker([1, 2]),
      new RealLeaflet.CircleMarker([3, 4], {}),
      new RealLeaflet.Circle([5, 6], { radius: 10 }),
    );
    expect(getGeometryType(group as never)).toBe("point");
  });

  it("returns empty for a group with no leaves and for all-label leaves", () => {
    expect(getGeometryType({ eachLayer: () => {} } as never)).toBe("empty");
    const labelPoly = new RealLeaflet.Polygon([
      [0, 0],
      [1, 0],
      [0, 1],
    ]);
    (labelPoly as unknown as { isLabel: boolean }).isLabel = true;
    const labelMarker = new RealLeaflet.Marker([1, 2]);
    (labelMarker as unknown as { isLabel: boolean }).isLabel = true;
    expect(getGeometryType(wrap(labelPoly, labelMarker) as never)).toBe("empty");
  });

  it("infers type from data leaves even when labels are present", () => {
    const labelPoly = new RealLeaflet.Polygon([
      [0, 0],
      [1, 0],
      [0, 1],
    ]);
    (labelPoly as unknown as { isLabel: boolean }).isLabel = true;
    const dataPoly = new RealLeaflet.Polygon([
      [0, 0],
      [1, 0],
      [0, 1],
    ]);
    expect(getGeometryType(wrap(dataPoly, labelPoly) as never)).toBe("polygon");
    expect(
      getGeometryType(wrap(new RealLeaflet.Marker([1, 2]), labelPoly) as never),
    ).toBe("point");
  });

  it("returns unknown when data exists but no leaf is a recognised geometry family", () => {
    expect(getGeometryType(wrap({ options: {} } as never) as never)).toBe("unknown");
    expect(getGeometryType(wrap({ getLatLngs: () => [] } as never) as never)).toBe(
      "unknown",
    );
  });

  it("returns unknown when an unrecognised non-label leaf sits beside a recognised family", () => {
    const opaque = { options: {} } as never;
    expect(getGeometryType(wrap(new RealLeaflet.Marker([1, 2]), opaque) as never)).toBe(
      "unknown",
    );
    expect(
      getGeometryType(wrap(new RealLeaflet.CircleMarker([1, 2], {}), opaque) as never),
    ).toBe("unknown");
    expect(
      getGeometryType(
        wrap(
          new RealLeaflet.Polyline([
            [0, 0],
            [1, 1],
          ]),
          opaque,
        ) as never,
      ),
    ).toBe("unknown");
    expect(
      getGeometryType(
        wrap(
          new RealLeaflet.Polygon([
            [0, 0],
            [1, 0],
            [0, 1],
          ]),
          opaque,
        ) as never,
      ),
    ).toBe("unknown");
    expect(
      getGeometryType(
        wrap(
          new RealLeaflet.Marker([1, 2]),
          new RealLeaflet.Polygon([
            [0, 0],
            [1, 0],
            [0, 1],
          ]),
          opaque,
        ) as never,
      ),
    ).toBe("unknown");
  });

  it.each([
    [
      "Point + Line",
      [
        new RealLeaflet.Marker([1, 2]),
        new RealLeaflet.Polyline([
          [0, 0],
          [1, 1],
        ]),
      ],
    ],
    [
      "Point + Polygon",
      [
        new RealLeaflet.Marker([1, 2]),
        new RealLeaflet.Polygon([
          [0, 0],
          [1, 0],
          [0, 1],
        ]),
      ],
    ],
    [
      "Line + Polygon",
      [
        new RealLeaflet.Polyline([
          [0, 0],
          [1, 1],
        ]),
        new RealLeaflet.Polygon([
          [0, 0],
          [1, 0],
          [0, 1],
        ]),
      ],
    ],
    [
      "Point + Line + Polygon",
      [
        new RealLeaflet.Marker([1, 2]),
        new RealLeaflet.Polyline([
          [0, 0],
          [1, 1],
        ]),
        new RealLeaflet.Polygon([
          [0, 0],
          [1, 0],
          [0, 1],
        ]),
      ],
    ],
  ])("returns unknown for %s", (_label, leaves) => {
    expect(getGeometryType(wrap(...(leaves as L.Layer[])) as never)).toBe("unknown");
  });

  it("classifies paths before the point capability (a path subclass with getLatLng)", () => {
    class PointLikePolygon extends RealLeaflet.Polygon {
      getLatLng = () => ({ lat: 0, lng: 0 });
    }
    const weird = new PointLikePolygon([
      [0, 0],
      [1, 0],
      [0, 1],
    ]);
    expect(getGeometryType(wrap(weird) as never)).toBe("polygon");
  });

  it("reads a real MultiPoint FeatureGroup as point and a mixed GeometryCollection as unknown", () => {
    const multi = RealLeaflet.geoJSON(
      feature({
        type: "MultiPoint",
        coordinates: [
          [1, 2],
          [3, 4],
        ],
      }) as Feature,
    );
    expect(getGeometryType(multi as never)).toBe("point");

    const mixed = RealLeaflet.geoJSON(
      feature({
        type: "GeometryCollection",
        geometries: [
          { type: "Point", coordinates: [1, 2] },
          {
            type: "LineString",
            coordinates: [
              [0, 0],
              [1, 1],
            ],
          },
        ],
      }) as Feature,
    );
    expect(getGeometryType(mixed as never)).toBe("unknown");
  });
});

describe("countFeatureGeometry", () => {
  it("counts Polygon and Polyline leaves", () => {
    const group = wrap(
      new RealLeaflet.Polygon([
        [0, 0],
        [1, 0],
        [0, 1],
      ]),
      new RealLeaflet.Polygon([
        [0, 0],
        [1, 0],
        [0, 1],
      ]),
      new RealLeaflet.Polyline([
        [0, 0],
        [1, 1],
      ]),
      new RealLeaflet.Rectangle([
        [0, 0],
        [1, 1],
      ]),
    );
    expect(countFeatureGeometry(group as never)).toBe(4);
  });

  it("counts every point-family leaf, with or without feature", () => {
    const group = wrap(
      new RealLeaflet.Marker([1, 2]),
      withFeature(new RealLeaflet.Marker([3, 4]), pointFeature()),
      new RealLeaflet.CircleMarker([5, 6], {}),
      new RealLeaflet.Circle([7, 8], { radius: 10 }),
      customPointLeaf(),
    );
    expect(countFeatureGeometry(group as never)).toBe(5);
  });

  it("counts a path subclass with getLatLng once as a path, not as a point too", () => {
    class PointLikePolygon extends RealLeaflet.Polygon {
      getLatLng = () => ({ lat: 0, lng: 0 });
    }
    const group = wrap(
      new PointLikePolygon([
        [0, 0],
        [1, 0],
        [0, 1],
      ]),
    );
    expect(countFeatureGeometry(group as never)).toBe(1);
    expect(getGeometryType(group as never)).toBe("polygon");
  });

  it("does not count unrecognised leaves while an unrecognised leaf still makes the type unknown", () => {
    const group = wrap(
      new RealLeaflet.Marker([1, 2]),
      new RealLeaflet.Polygon([
        [0, 0],
        [1, 0],
        [0, 1],
      ]),
      { options: {} } as never,
    );
    expect(countFeatureGeometry(group as never)).toBe(2);
    expect(getGeometryType(group as never)).toBe("unknown");
  });

  it("excludes label layers of every geometry kind", () => {
    const labelPoly = new RealLeaflet.Polygon([
      [0, 0],
      [1, 0],
      [0, 1],
    ]);
    (labelPoly as unknown as { isLabel: boolean }).isLabel = true;
    const labelMarker = new RealLeaflet.Marker([1, 2]);
    (labelMarker as unknown as { isLabel: boolean }).isLabel = true;
    const labelCircle = new RealLeaflet.CircleMarker([1, 2], {});
    (labelCircle as unknown as { isLabel: boolean }).isLabel = true;
    expect(
      countFeatureGeometry(wrap(labelPoly, labelMarker, labelCircle) as never),
    ).toBe(0);
  });

  it("counts features nested in a label sub-group (real LayerFactory structure)", () => {
    const dataPoly = new RealLeaflet.Polygon([
      [0, 0],
      [1, 0],
      [0, 1],
    ]);
    const labelPoly = new RealLeaflet.Polygon([
      [0, 0],
      [1, 0],
      [0, 1],
    ]);
    (labelPoly as unknown as { isLabel: boolean }).isLabel = true;
    const labelGroup = {
      eachLayer: (fn: (l: L.Layer) => void) => fn(labelPoly),
    };
    const mainGroup = {
      eachLayer: (fn: (l: L.Layer) => void) => {
        fn(dataPoly);
        fn(labelGroup as L.Layer);
      },
    };
    expect(countFeatureGeometry(mainGroup as never)).toBe(1);
  });

  it("counts a mixed group as the total of all non-label geometry leaves", () => {
    const label = new RealLeaflet.Polygon([
      [0, 0],
      [1, 0],
      [0, 1],
    ]);
    (label as unknown as { isLabel: boolean }).isLabel = true;
    const group = wrap(
      new RealLeaflet.Polygon([
        [0, 0],
        [1, 0],
        [0, 1],
      ]),
      new RealLeaflet.Polyline([
        [0, 0],
        [1, 1],
      ]),
      new RealLeaflet.Marker([1, 2]),
      new RealLeaflet.CircleMarker([3, 4], {}),
      customPointLeaf(),
      label,
    );
    expect(countFeatureGeometry(group as never)).toBe(5);
    expect(getGeometryType(group as never)).toBe("unknown");
  });

  it("returns 0 for an empty group", () => {
    expect(countFeatureGeometry({ eachLayer: () => {} } as never)).toBe(0);
  });

  it("counts real GeoJSON MultiPoint and GeometryCollection leaves", () => {
    const multi = RealLeaflet.geoJSON(
      feature({
        type: "MultiPoint",
        coordinates: [
          [1, 2],
          [3, 4],
          [5, 6],
        ],
      }) as Feature,
    );
    expect(countFeatureGeometry(multi as never)).toBe(3);

    const gc = RealLeaflet.geoJSON(
      feature({
        type: "GeometryCollection",
        geometries: [
          { type: "Point", coordinates: [1, 2] },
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
      }) as Feature,
    );
    expect(countFeatureGeometry(gc as never)).toBe(3);
  });
});

describe("geometry family vs consumable point contract", () => {
  it("a bare Marker is point geometry and type point, though not a consumable feature", () => {
    const marker = new RealLeaflet.Marker([1, 2]);
    const group = wrap(marker);
    expect(countFeatureGeometry(group as never)).toBe(1);
    expect(getGeometryType(group as never)).toBe("point");
    expect(isPointGeometryLeaf(marker)).toBe(true);
    expect(isPointFeatureLeaf(marker)).toBe(false);
  });

  it("a Marker with feature is both point geometry and a consumable point feature", () => {
    const marker = withFeature(new RealLeaflet.Marker([1, 2]), pointFeature());
    const group = wrap(marker);
    expect(countFeatureGeometry(group as never)).toBe(1);
    expect(getGeometryType(group as never)).toBe("point");
    expect(isPointFeatureLeaf(marker)).toBe(true);
  });
});

// What is worth pinning here is the other half: nothing in this module touches
// a private field through a double assertion any more.
describe("source pins", () => {
  it("layer/geometry.ts: no double assertions left", () => {
    expect(geometrySource.match(/as unknown as/g)).toBeNull();
  });
});
