// control/LayerControl/domain/queryWalk — the read-only layer traversal surface.
//
// Pure relocation from controller.ts (G7). The resolver is injected so the
// orchestration's findLayer stays the single source of id resolution; this
// module only walks the resolved leaf tree and builds point projections.
import {
  type LabelAwareLayer,
  type LayerFeatureData,
  walkLeaf,
} from "#core/layer/index.js";
import type { LayerInfo } from "#core/layer/model/layer.js";
import { isInternalProperty } from "#core/value/index.js";

interface QueryWalkDeps {
  resolveLayer: (idOrInfo: string | LayerInfo) => L.Layer | null;
}

const createQueryWalk = (deps: QueryWalkDeps) => {
  const { resolveLayer } = deps;
  const findLayer = (idOrInfo: string | LayerInfo): L.Layer | null =>
    resolveLayer(idOrInfo);

  const forEachLeaf = (id: string, fn: (layer: L.Layer) => void): void => {
    const layer = findLayer(id);
    if (layer) walkLeaf(layer, fn);
  };

  /** The one marker walk: label-aware leaves skipped, Marker/CircleMarker only,
   *  a feature required, each leaf stamped once. The coordinate read and the
   *  plain-data read both consume it instead of copying the filter - and the
   *  `l.feature` test lives here, so a feature-bearing marker is picked the
   *  same way whichever shape the caller asks for. */
  const forEachMarker = (
    id: string,
    fn: (marker: L.Marker | L.CircleMarker) => void,
  ): void => {
    const seen = new Set<number>();
    forEachLeaf(id, (l: L.Layer) => {
      if ((l as LabelAwareLayer).isLabel) return;
      if (!(l instanceof L.Marker || l instanceof L.CircleMarker)) return;
      if (!l.feature) return;
      const stamp = L.stamp(l);
      if (seen.has(stamp)) return;
      seen.add(stamp);
      fn(l);
    });
  };

  /** Lazy twin of extractPoints: same filter, no per-point allocation. */
  const forEachPoint = forEachMarker;

  const extractPoints = (
    id: string,
  ): Array<{ lat: number; lng: number; marker: L.Marker | L.CircleMarker }> => {
    const pts: Array<{ lat: number; lng: number; marker: L.Marker | L.CircleMarker }> =
      [];
    forEachMarker(id, marker => {
      const ll = marker.getLatLng();
      pts.push({ lat: ll.lat, lng: ll.lng, marker });
    });
    return pts;
  };

  /** One shared frozen empty record: a marker with no numeric fields must not
   *  allocate a fresh object per point on a large layer. */
  const EMPTY_PROPERTIES: Readonly<Record<string, number>> = Object.freeze({});

  /** Normalised numeric fields: GeoJSON properties first, then the explicit
   *  marker contract, so an explicit field wins a same-named GeoJSON property. */
  const propertiesOf = (
    marker: L.Marker | L.CircleMarker,
  ): Readonly<Record<string, number>> => {
    const properties: Record<string, number> = {};
    let count = 0;
    const declared = marker.feature?.properties;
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
    forEachMarker(id, marker => {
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
