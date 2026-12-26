import * as RealLeaflet from "leaflet";
import type * as L from "leaflet";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LAYER_KIND,
  type LayerRecord,
  countChildLayersOf,
  countVisibleChildLayers,
  isGroupLayer,
  isGroupRow,
} from "#core/layer/index.js";
import traverseSource from "#core/layer/runtime/traverse?raw";

/** The leaflet global these suites stub classes on: the two class slots the
 *  instanceof probes read, restated at their stub shapes; the rest is the
 *  genuine namespace. */
type TraverseLeaflet = Omit<typeof L, "FeatureGroup" | "GeoJSON"> & {
  FeatureGroup: new () => RealLeaflet.LayerGroup;
  GeoJSON: new () => RealLeaflet.LayerGroup;
};
const leafletOf = (w: Window): TraverseLeaflet => w.L as TraverseLeaflet;

describe("core/layer traverse: isGroupLayer", () => {
  // Genuine group: a real LayerGroup whose children are registered through
  // the real addLayer path. Feature-envelope children are genuine markers
  // carrying a feature property, the shape the GeoJSON fallback probes.
  const featureChild = (): RealLeaflet.Marker => {
    const marker = new RealLeaflet.Marker([0, 0]);
    Object.assign(marker, { feature: { type: "Feature" } });
    return marker;
  };
  const makeGroupStub = (children: RealLeaflet.Layer[] = []): RealLeaflet.LayerGroup => {
    const group = new RealLeaflet.LayerGroup();
    for (const child of children) group.addLayer(child);
    return group;
  };

  it("isGroupLayer: group-like true, plain polygon false, GeoJSON shape false", () => {
    const poly = new RealLeaflet.Polygon([
      [0, 0],
      [0, 1],
      [1, 1],
    ]);
    const group = makeGroupStub([poly]);
    const geoShape = makeGroupStub([featureChild(), featureChild()]);
    expect(isGroupLayer(group)).toBe(true);
    expect(isGroupLayer(poly)).toBe(false);
    // GeoJSON shape: every child carries a feature envelope.
    expect(isGroupLayer(geoShape)).toBe(false);
  });

  it("isGroupLayer: a real L.FeatureGroup (not GeoJSON) with feature-leaf children is a group", () => {
    // Real-runtime class hierarchy: L.GeoJSON extends L.FeatureGroup extends L.LayerGroup.
    // A folium FeatureGroup is instanceof L.FeatureGroup but NOT instanceof L.GeoJSON. Its
    // direct children may carry .feature (feature leaves) — the GeoJSON SHAPE fallback would
    // wrongly exclude such a group. The canonical L.FeatureGroup branch must win.
    // The global slots the predicate reads get the genuine classes for the
    // duration of the case.
    const prevFG = leafletOf(window).FeatureGroup;
    const prevGJ = leafletOf(window).GeoJSON;
    leafletOf(window).FeatureGroup = RealLeaflet.FeatureGroup;
    leafletOf(window).GeoJSON = RealLeaflet.GeoJSON;
    try {
      const fg = new RealLeaflet.FeatureGroup([featureChild(), featureChild()]);
      expect(isGroupLayer(fg)).toBe(true);
    } finally {
      leafletOf(window).FeatureGroup = prevFG;
      leafletOf(window).GeoJSON = prevGJ;
    }
  });
  it("isGroupLayer: excludes a real L.GeoJSON instance", () => {
    const prev = leafletOf(window).GeoJSON;
    leafletOf(window).GeoJSON = RealLeaflet.GeoJSON;
    try {
      const geo = new RealLeaflet.GeoJSON({
        type: "Feature",
        geometry: { type: "Point", coordinates: [0, 0] },
        properties: {},
      });
      expect(isGroupLayer(geo)).toBe(false);
    } finally {
      leafletOf(window).GeoJSON = prev;
    }
  });
  it("isGroupLayer: a GeoJSON is not a group even when it is also a FeatureGroup", () => {
    // Real Leaflet: L.GeoJSON extends L.FeatureGroup, so a GeoJson layer is
    // instanceof L.GeoJSON AND instanceof L.FeatureGroup. The canonical
    // L.FeatureGroup branch must not claim a GeoJSON data layer as a group.
    const prevFG = leafletOf(window).FeatureGroup;
    const prevGJ = leafletOf(window).GeoJSON;
    leafletOf(window).FeatureGroup = RealLeaflet.FeatureGroup;
    leafletOf(window).GeoJSON = RealLeaflet.GeoJSON;
    try {
      const geo = new RealLeaflet.GeoJSON({
        type: "Feature",
        geometry: { type: "Point", coordinates: [0, 0] },
        properties: {},
      });
      expect(isGroupLayer(geo)).toBe(false);
    } finally {
      leafletOf(window).FeatureGroup = prevFG;
      leafletOf(window).GeoJSON = prevGJ;
    }
  });
});
describe("core/layer traverse: isGroupRow", () => {
  const makeGroup = (): RealLeaflet.LayerGroup => new RealLeaflet.LayerGroup();
  const info = (
    extra: Partial<LayerRecord> = {},
  ): LayerRecord => ({
    id: "L1",
    name: "L1",
    authorName: "L1",
    layer: null,
    kind: LAYER_KIND.VECTOR,
    carrier: { layer: null, canvas: null, element: null, custom: undefined },
    role: "overlay",
    paneName: null,
    paneSpecs: [],
    iconSvg: null,
    type: null,
    ...extra,
  });

  it("is a group row only when the entry declares no featureCountProvider", () => {
    const group = makeGroup();
    expect(isGroupRow(info(), group)).toBe(true);
    // MeasureControl and HeatmapControl register a group with a provider: the
    // count is provider-driven, so the row is data, not a sub-layer group.
    expect(isGroupRow(info({ featureCountProvider: () => 3 }), group)).toBe(false);
  });

  it("is never a group row without an entry or a layer", () => {
    const group = makeGroup();
    expect(isGroupRow(null, group)).toBe(false);
    expect(isGroupRow(undefined, group)).toBe(false);
    expect(isGroupRow(info(), null)).toBe(false);
    expect(isGroupRow(info(), undefined)).toBe(false);
  });
});
describe("core/layer traverse: countVisibleChildLayers", () => {
  const liveContainers: HTMLElement[] = [];
  afterEach(() => {
    for (const el of liveContainers.splice(0)) el.remove();
  });
  const makeMap = (): RealLeaflet.Map => {
    const el = document.createElement("div");
    Object.defineProperties(el, {
      clientWidth: { value: 800, configurable: true },
      clientHeight: { value: 600, configurable: true },
    });
    el.getBoundingClientRect = () =>
      ({
        width: 800,
        height: 600,
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 800,
        bottom: 600,
        toJSON: () => ({}),
      }) as DOMRect;
    document.body.appendChild(el);
    liveContainers.push(el);
    return RealLeaflet.map(el, {
      zoomAnimation: false,
      fadeAnimation: false,
      markerZoomAnimation: false,
    }).setView([0, 0], 2);
  };
  const marker = (): RealLeaflet.Marker => new RealLeaflet.Marker([0, 0]);

  it("counts only children the map still owns (eachLayer path)", () => {
    const a = marker();
    const b = marker();
    const c = marker();
    const layer = new RealLeaflet.LayerGroup([a, b, c]);
    const map = makeMap();
    map.addLayer(a);
    map.addLayer(b);
    expect(countVisibleChildLayers(layer, map)).toBe(2);
  });

  it("falls back to the internal registry when there is no eachLayer", () => {
    const a = marker();
    const b = marker();
    const layer = new RealLeaflet.LayerGroup([a, b]);
    const map = makeMap();
    map.addLayer(b);
    expect(countVisibleChildLayers(layer, map)).toBe(1);
  });

  it("returns 0 when the child enumeration throws", () => {
    const layer = new RealLeaflet.LayerGroup([marker()]);
    vi.spyOn(layer, "eachLayer").mockImplementation(() => {
      throw new Error("boom");
    });
    const map = makeMap();
    expect(countVisibleChildLayers(layer, map)).toBe(0);
  });

  it("returns 0 when the layer has no children at all", () => {
    const layer = new RealLeaflet.LayerGroup();
    const map = makeMap();
    expect(countVisibleChildLayers(layer, map)).toBe(0);
  });

  it("returns 0 when the map cannot answer membership", () => {
    // A map whose hasLayer cannot answer membership yields a 0 count rather
    // than a throw.
    const a = marker();
    const layer = new RealLeaflet.LayerGroup([a]);
    const map = makeMap();
    vi.spyOn(map, "hasLayer").mockImplementation(() => {
      throw new Error("boom");
    });
    expect(countVisibleChildLayers(layer, map)).toBe(0);
  });
});

// What is worth pinning here is the other half: nothing in this module touches
// a private field through a double assertion any more.
describe("source pins", () => {
  it("layer/traverse.ts: no double assertions left", () => {
    expect(traverseSource.match(/as unknown as/g)).toBeNull();
  });
});

describe("core/layer traverse: maxDepth forwarding", () => {
  const outer = () => {
    const innerChild = new RealLeaflet.Marker([0, 0]);
    const inner = new RealLeaflet.LayerGroup([innerChild]);
    const own = new RealLeaflet.Marker([1, 1]);
    return {
      inner,
      innerChild,
      own,
      layer: new RealLeaflet.LayerGroup([inner, own]),
    };
  };

  it("countChildLayersOf forwards maxDepth (1 stays the row default)", () => {
    const { layer } = outer();
    expect(countChildLayersOf(layer)).toBe(2);
    expect(countChildLayersOf(layer, 2)).toBe(3);
  });

  it("countVisibleChildLayers forwards maxDepth to the same enumeration", () => {
    const { layer, inner, innerChild, own } = outer();
    const el = document.createElement("div");
    Object.defineProperties(el, {
      clientWidth: { value: 800, configurable: true },
      clientHeight: { value: 600, configurable: true },
    });
    el.getBoundingClientRect = () =>
      ({
        width: 800,
        height: 600,
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 800,
        bottom: 600,
        toJSON: () => ({}),
      }) as DOMRect;
    document.body.appendChild(el);
    const map = RealLeaflet.map(el, {
      zoomAnimation: false,
      fadeAnimation: false,
      markerZoomAnimation: false,
    }).setView([0, 0], 2);
    map.addLayer(innerChild);
    map.addLayer(own);
    expect(countVisibleChildLayers(layer, map)).toBe(1);
    expect(countVisibleChildLayers(layer, map, 2)).toBe(2);
    expect(inner).toBeTruthy();
    el.remove();
  });
});
