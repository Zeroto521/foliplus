// control/LayerControl/domain/queryWalk — the read-only layer traversal surface.
//
// Pure relocation from controller.ts (G7). The resolver is injected so the
// orchestration's findLayer stays the single source of id resolution; this
// module only walks the resolved leaf tree and builds point projections.
import {
  type LayerFeatureData,
  type LayerRecord,
  isPointFeatureLeaf,
  pointFeatureOf,
  walkLeaf,
} from "#core/layer/index.js";
import { isInternalProperty } from "#core/value/index.js";

interface QueryWalkDeps {
  resolveLayer: (idOrInfo: string | LayerRecord) => L.Layer | null;
}

/** A point-bearing leaf: any Leaflet layer that can answer a coordinate.
 *  The predicate itself lives in core/layer/geometry (shared with the panel
 *  census and the label anchor); this alias is only the callback type the
 *  controller re-exports to its callers. */
type PointLeaf = L.Layer & { getLatLng: () => L.LatLng };

const createQueryWalk = (deps: QueryWalkDeps) => {
  const { resolveLayer } = deps;
  const findLayer = (idOrInfo: string | LayerRecord): L.Layer | null =>
    resolveLayer(idOrInfo);

  const forEachLeaf = (id: string, fn: (layer: L.Layer) => void): void => {
    const layer = findLayer(id);
    if (layer) walkLeaf(layer, fn);
  };

  /** The one point walk: each consumable point leaf stamped once. Admission
   *  is the shared core predicate (own/inherited point feature + getLatLng +
   *  label skip), so the walk, the panel geometry family and the label anchor
   *  cannot drift; the coordinate read and the plain-data read both consume
   *  this walk instead of copying the filter. */
  const forEachPoint = (id: string, fn: (marker: PointLeaf) => void): void => {
    const seen = new Set<number>();
    forEachLeaf(id, (l: L.Layer) => {
      if (!isPointFeatureLeaf(l)) return;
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
    const declared = pointFeatureOf(marker)?.properties;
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
