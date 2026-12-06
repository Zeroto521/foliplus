// control/LayerControl/domain/queryWalk — the read-only layer traversal surface.
//
// Pure relocation from controller.ts (G7). The resolver is injected so the
// orchestration's findLayer stays the single source of id resolution; this
// module only walks the resolved leaf tree and builds point projections.
import { type LabelAwareLayer, type LayerInfo, walkLeaf } from "#core/layer/index.js";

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

  /** Lazy twin of extractPoints: same filter, no per-point allocation. */
  const forEachPoint = (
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

  const extractPoints = (
    id: string,
  ): Array<{ lat: number; lng: number; marker: L.Marker | L.CircleMarker }> => {
    const pts: Array<{ lat: number; lng: number; marker: L.Marker | L.CircleMarker }> =
      [];
    forEachPoint(id, marker => {
      const ll = marker.getLatLng();
      pts.push({ lat: ll.lat, lng: ll.lng, marker });
    });
    return pts;
  };

  return { extractPoints, findLayer, forEachLeaf, forEachPoint };
};

export { createQueryWalk };
