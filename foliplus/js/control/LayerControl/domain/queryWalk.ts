// control/LayerControl/domain/queryWalk — the read-only layer traversal surface.
//
// Pure relocation from controller.ts (G7). The resolver is injected so the
// orchestration's findLayer stays the single source of id resolution; this
// module only walks the resolved leaf tree and builds point projections.
import {
  type LayerFeatureData,
  type LayerRecord,
  walkLeaf,
} from "#core/layer/index.js";
import type { LabelAwareLayer } from "#core/layer/model/layer.js";
import { isInternalProperty } from "#core/value/index.js";

interface QueryWalkDeps {
  resolveLayer: (idOrInfo: string | LayerRecord) => L.Layer | null;
}

/** A point-bearing leaf: any Leaflet layer that can answer a coordinate.
 *  The old shape whitelist (Marker/CircleMarker) happened to admit the real
 *  `L.Circle` - it extends `L.CircleMarker` - but it encoded "point" as a
 *  class list while the data contract is feature + coordinate. The capability
 *  shape keeps a future non-subclass point carrier (a plugin's pointToLayer
 *  result) admissible without editing the walk. */
type PointLeaf = L.Layer & { getLatLng: () => L.LatLng };

const createQueryWalk = (deps: QueryWalkDeps) => {
  const { resolveLayer } = deps;
  const findLayer = (idOrInfo: string | LayerRecord): L.Layer | null =>
    resolveLayer(idOrInfo);

  const forEachLeaf = (id: string, fn: (layer: L.Layer) => void): void => {
    const layer = findLayer(id);
    if (layer) walkLeaf(layer, fn);
  };

  /** The feature attached to the leaf, or inherited from the FeatureGroup
   *  Leaflet builds for a MultiPoint/GeometryCollection: that group owns the
   *  feature, while its child markers only carry `_eventParents`. */
  const featureOf = (leaf: L.Layer): GeoJSON.Feature | undefined => {
    const own = (leaf as L.Layer & { feature?: GeoJSON.Feature }).feature;
    if (own) return own;
    const parents = (leaf as L.Layer & { _eventParents?: Record<number, L.Layer> })
      ._eventParents;
    if (!parents) return undefined;
    for (const parent of Object.values(parents)) {
      const inherited = (parent as L.Layer & { feature?: GeoJSON.Feature }).feature;
      if (inherited) return inherited;
    }
    return undefined;
  };

  /** Only a point geometry is a point feature; a feature without any geometry
   *  is legal (a hand-built marker), so it stays acceptable. A
   *  GeometryCollection is allowed because its leaf members are judged one by
   *  one: the point members are markers with `getLatLng`, while the line and
   *  polygon members are paths without it. */
  const isPointGeometry = (feature: GeoJSON.Feature): boolean => {
    const type = feature.geometry?.type;
    return (
      type === undefined ||
      type === "Point" ||
      type === "MultiPoint" ||
      type === "GeometryCollection"
    );
  };

  /** The one point predicate: label-aware leaves skipped, a point feature
   *  required, a coordinate read required. It replaces the marker whitelist so
   *  the data contract - not the Leaflet class - decides, and it matches the
   *  rule the label anchor already uses for the same leaves. */
  const isPointLeaf = (leaf: L.Layer): leaf is PointLeaf => {
    if ((leaf as LabelAwareLayer).isLabel) return false;
    const feature = featureOf(leaf);
    if (!feature || !isPointGeometry(feature)) return false;
    return typeof (leaf as { getLatLng?: unknown }).getLatLng === "function";
  };

  /** The one point walk: each accepted leaf stamped once. The coordinate read
   *  and the plain-data read both consume it instead of copying the filter. */
  const forEachPoint = (id: string, fn: (marker: PointLeaf) => void): void => {
    const seen = new Set<number>();
    forEachLeaf(id, (l: L.Layer) => {
      if (!isPointLeaf(l)) return;
      const stamp = L.stamp(l);
      if (seen.has(stamp)) return;
      seen.add(stamp);
      fn(l);
    });
  };

  const extractPoints = (
    id: string,
  ): Array<{ lat: number; lng: number; marker: PointLeaf }> => {
    const pts: Array<{ lat: number; lng: number; marker: PointLeaf }> = [];
    forEachPoint(id, marker => {
      const ll = marker.getLatLng();
      pts.push({ lat: ll.lat, lng: ll.lng, marker });
    });
    return pts;
  };

  /** One shared frozen empty record: a marker with no numeric fields must not
   *  allocate a fresh object per point on a large layer. */
  const EMPTY_PROPERTIES: Readonly<Record<string, number>> = Object.freeze({});

  /** Normalised numeric fields: GeoJSON properties first, then the explicit
   *  marker contract, so an explicit field wins a same-named GeoJSON property.
   *  Reads the same feature the walk admitted (own or inherited). */
  const propertiesOf = (marker: PointLeaf): Readonly<Record<string, number>> => {
    const properties: Record<string, number> = {};
    let count = 0;
    const declared = featureOf(marker)?.properties;
    if (declared) {
      for (const name in declared) {
        const value = (declared as Record<string, unknown>)[name];
        if (typeof value === "number" && !isInternalProperty(name)) {
          properties[name] = value;
          count += 1;
        }
      }
    }
    const extended = marker as {
      value?: unknown;
      options?: { value?: unknown };
    };
    if (typeof extended.value === "number") {
      properties.value = extended.value;
      count += 1;
    }
    if (typeof extended.options?.value === "number") {
      properties["options.value"] = extended.options.value;
      count += 1;
    }
    return count === 0 ? EMPTY_PROPERTIES : properties;
  };

  const forEachFeature = (
    id: string,
    fn: (feature: LayerFeatureData) => void,
  ): void => {
    let index = 0;
    forEachPoint(id, marker => {
      const ll = marker.getLatLng();
      fn({
        id: `${id}:${index}`,
        layerId: id,
        geometry: { type: "point", lat: ll.lat, lng: ll.lng },
        properties: propertiesOf(marker),
      });
      index += 1;
    });
  };

  return {
    extractPoints,
    findLayer,
    forEachFeature,
    forEachLeaf,
    forEachPoint,
  };
};

export { createQueryWalk };
export type { PointLeaf };
