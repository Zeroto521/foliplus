// test/js/control/HeatmapControl/scan/extract.points.test.ts — Heatmap selects vector layers by consumable points, never by the panel geometry type.
import { initFixture, trackMembership } from "#test/control/LayerControl/ui/fixture.js";
import { asLayer } from "#test/core/fixture.js";
import { makeManagerOn } from "../fixture.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GEOM_TYPE,
  layerControlOf,
  registerLayerControl,
  unregisterLayerControl,
} from "#core/layer/index.js";
import * as CONST from "#control/HeatmapControl/const.js";
import type { HeatmapManager } from "#control/HeatmapControl/manager/index.js";
import type { LayerController } from "#control/LayerControl/controller.js";

type LeafBox = {
  children: L.Layer[];
  options: Record<string, unknown>;
  eachLayer: (fn: (layer: L.Layer) => void) => void;
  getBounds: ReturnType<typeof vi.fn>;
};

const box = (): LeafBox => {
  const b: LeafBox = {
    children: [],
    options: {},
    eachLayer: fn => b.children.forEach(fn),
    getBounds: vi.fn(),
  };
  return b;
};

const feature = (
  geometry: GeoJSON.Geometry | undefined,
  properties: Record<string, number> = {},
): GeoJSON.Feature =>
  ({
    type: "Feature",
    properties,
    ...(geometry ? { geometry } : {}),
  }) as GeoJSON.Feature;

const pointFeature = (value: number): GeoJSON.Feature =>
  feature({ type: "Point", coordinates: [119, 26] }, { value });

const polygonFeature = (value: number): GeoJSON.Feature =>
  feature({ type: "Polygon", coordinates: [] }, { value });

/** A real fixture-class point leaf: Marker or CircleMarker shape carrying
 *  getLatLng, optionally with an own feature. */
const pointLeaf = (
  ctor: new () => object,
  lat: number,
  lng: number,
  featureEnvelope?: GeoJSON.Feature,
): L.Layer => {
  const leaf = new ctor() as Record<string, unknown>;
  leaf.options = {};
  leaf.getLatLng = () => ({ lat, lng });
  leaf.getElement = () => null;
  if (featureEnvelope) leaf.feature = featureEnvelope;
  return asLayer(leaf);
};

/** A point leaf whose feature lives on a parent group (MultiPoint /
 *  GeometryCollection): Leaflet stores the envelope on the FeatureGroup, not
 *  the child markers. */
const inheritedPointLeaf = (
  lat: number,
  lng: number,
  parentFeature: GeoJSON.Feature,
): L.Layer => {
  const leaf = pointLeaf(window.L.CircleMarker, lat, lng) as unknown as Record<
    string,
    unknown
  >;
  leaf._eventParents = { 1: { feature: parentFeature } };
  return asLayer(leaf);
};

const polygonLeaf = (value: number): L.Layer =>
  Object.assign(new window.L.Polygon(), { feature: polygonFeature(value) });

const polylineLeaf = (value: number): L.Layer =>
  Object.assign(new window.L.Polyline(), {
    feature: feature({ type: "LineString", coordinates: [] }, { value }),
  });

describe("Heatmap source scan follows consumable points, not the panel type", () => {
  let ctrl: LayerController;
  let map: any;
  let mgr: HeatmapManager;
  let originalFoliplus: any;

  afterEach(() => {
    mgr?.onSourceContentChange?.cancel?.();
    mgr?.onLayerChange?.cancel?.();
    ctrl?.debouncedEnforce?.cancel?.();
    const owner = layerControlOf(window.map);
    if (owner) unregisterLayerControl(window.map, owner);
    window.map.foliplus = originalFoliplus;
    document.body.innerHTML = "";
  });

  const setup = (ids: string[]): Record<string, LeafBox> => {
    const boxes: Record<string, LeafBox> = {};
    const data = ids.map(id => {
      const b = box();
      boxes[id] = b;
      return { id, name: id, role: "overlay", layer: b };
    });
    const fixture = initFixture({ data });
    ctrl = fixture.manager;
    map = fixture.map;
    trackMembership(map);
    mgr = makeManagerOn(map);
    originalFoliplus = window.map.foliplus;
    window.map.foliplus = map.foliplus;
    registerLayerControl(window.map, map.foliplus!.layerApi!);
    return boxes;
  };

  /** Drop any probe cached while the fixture layer was still empty. */
  const refresh = (...ids: string[]) => ids.forEach(id => ctrl.invalidateType(id));

  it("selects a mixed Marker + CircleMarker + Polygon layer and counts only consumable points", () => {
    const boxes = setup(["mixed"]);
    boxes.mixed.children.push(
      pointLeaf(window.L.Marker, 26, 119, pointFeature(10)),
      pointLeaf(window.L.CircleMarker, 26.1, 119.1, pointFeature(20)),
      polygonLeaf(99),
    );
    refresh("mixed");

    mgr.scanMapLayers();

    expect(mgr.pointLayers.map(info => info.id)).toEqual(["mixed"]);
    expect(mgr.pointLayers[0].count).toBe(2);
    expect(mgr.pointLayers[0].extent).toEqual([
      { lat: 26, lng: 119 },
      { lat: 26.1, lng: 119.1 },
    ]);
    // Panel facts stay distinct: mixed geometry icon = unknown, census = 3.
    expect(ctrl.getLayerType("mixed")).toBe(GEOM_TYPE.UNKNOWN);
    expect(ctrl.getFeatureCount("mixed")).toBe(3);
    // The selected source yields only the two consumable points.
    mgr.selectedLayerId = "mixed";
    expect(mgr.getSelectedPoints()).toHaveLength(2);
  });

  it("excludes bare Markers from the heatmap count while the geometry census still counts them", () => {
    const boxes = setup(["mixed-bare", "bare-only"]);
    boxes["mixed-bare"].children.push(
      pointLeaf(window.L.Marker, 26, 119), // no feature: not consumable
      pointLeaf(window.L.CircleMarker, 26.1, 119.1, pointFeature(20)),
    );
    boxes["bare-only"].children.push(
      pointLeaf(window.L.Marker, 27, 120),
      pointLeaf(window.L.CircleMarker, 27.1, 120.1),
    );
    refresh("mixed-bare", "bare-only");

    mgr.scanMapLayers();

    // Only the layer with at least one consumable point is a source, and only
    // its consumable point counts; the bare-only layer contributes no source.
    expect(mgr.pointLayers.map(info => info.id)).toEqual(["mixed-bare"]);
    expect(mgr.pointLayers[0].count).toBe(1);
    // Both layers are point geometry: the panel icon is point and the census
    // includes every geometry leaf, bare Markers included.
    expect(ctrl.getLayerType("mixed-bare")).toBe(GEOM_TYPE.POINT);
    expect(ctrl.getFeatureCount("mixed-bare")).toBe(2);
    expect(ctrl.getLayerType("bare-only")).toBe(GEOM_TYPE.POINT);
    expect(ctrl.getFeatureCount("bare-only")).toBe(2);
  });

  it("counts inherited MultiPoint and GeometryCollection point members, ignoring path members", () => {
    const boxes = setup(["inherited"]);
    const multiPoint = feature({ type: "MultiPoint", coordinates: [] }, { value: 5 });
    const collection = feature(
      { type: "GeometryCollection", geometries: [] },
      { value: 7 },
    );
    const pathMember = polylineLeaf(8) as unknown as Record<string, unknown>;
    pathMember._eventParents = { 1: { feature: collection } };
    boxes.inherited.children.push(
      inheritedPointLeaf(26, 119, multiPoint),
      inheritedPointLeaf(26.1, 119.1, multiPoint),
      inheritedPointLeaf(26.2, 119.2, collection),
      asLayer(pathMember),
    );
    refresh("inherited");

    mgr.scanMapLayers();

    expect(mgr.pointLayers.map(info => info.id)).toEqual(["inherited"]);
    expect(mgr.pointLayers[0].count).toBe(3);
    mgr.selectedLayerId = "inherited";
    mgr.agg = CONST.AGG.SUM;
    mgr.field = "value";
    mgr.availableFields = ["value"];
    const pts = mgr.getSelectedPoints();
    expect(pts).toHaveLength(3);
    expect(pts.map(p => p.value)).toEqual([5, 5, 7]);
    // Point markers + the line member are a mixed geometry layer (unknown),
    // while the heatmap still takes only the three point features.
    expect(ctrl.getLayerType("inherited")).toBe(GEOM_TYPE.UNKNOWN);
    expect(ctrl.getFeatureCount("inherited")).toBe(4);
  });

  it("does not select pure Polygon or Polyline layers", () => {
    const boxes = setup(["polys", "lines", "custom-path"]);
    boxes.polys.children.push(polygonLeaf(1), polygonLeaf(2));
    boxes.lines.children.push(polylineLeaf(3), polylineLeaf(4));
    // A Polygon that adds getLatLng + a Point feature is still polygon
    // geometry: the path family is excluded before the point capability, so
    // it is neither a census point nor a consumable heatmap point.
    boxes["custom-path"].children.push(
      Object.assign(new window.L.Polygon(), {
        getLatLng: () => ({ lat: 26, lng: 119 }),
        feature: pointFeature(9),
      }),
    );
    refresh("polys", "lines", "custom-path");

    mgr.scanMapLayers();

    expect(mgr.pointLayers).toEqual([]);
    expect(ctrl.getLayerType("polys")).toBe(GEOM_TYPE.POLYGON);
    expect(ctrl.getFeatureCount("polys")).toBe(2);
    expect(ctrl.getLayerType("lines")).toBe(GEOM_TYPE.LINE);
    expect(ctrl.getFeatureCount("lines")).toBe(2);
    expect(ctrl.getLayerType("custom-path")).toBe(GEOM_TYPE.POLYGON);
    expect(ctrl.getFeatureCount("custom-path")).toBe(1);
  });

  it("never gates the scan on the panel geometry type", () => {
    const boxes = setup(["mixed"]);
    boxes.mixed.children.push(
      pointLeaf(window.L.Marker, 26, 119, pointFeature(10)),
      polygonLeaf(99),
    );
    refresh("mixed");
    // If a pure-type gate were injected, these reads would be the gate and
    // the mixed (unknown) layer would drop out of pointLayers.
    const typeSpy = vi.spyOn(ctrl, "getLayerType");
    const byTypeSpy = vi.spyOn(ctrl, "getLayersByType");

    mgr.scanMapLayers();

    expect(mgr.pointLayers.map(info => info.id)).toEqual(["mixed"]);
    expect(typeSpy).not.toHaveBeenCalled();
    expect(byTypeSpy).not.toHaveBeenCalled();
    // Source guard: the scan module does not even name the panel type probe.
    const source = readFileSync(
      resolve("foliplus/js/control/HeatmapControl/scan/extract.ts"),
      "utf8",
    );
    expect(source).not.toMatch(/getGeometryType|getLayerType|getLayersByType/);
  });
});
