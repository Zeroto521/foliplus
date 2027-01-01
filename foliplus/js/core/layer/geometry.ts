// core/layer/geometry — the geometry type and the feature count of a layer tree.
//
// Both read the same leaf walk: the type is the single geometry family every
// data leaf belongs to (any unrecognised leaf or mix of families is unknown),
// the count is how many recognised geometry-family leaves the tree holds.
// The family predicates below are the one place "what is a point leaf" is
// decided. The panel icon/count, the label anchor and the point-feature walk
// all read them instead of re-deriving a Leaflet class list or a `.feature`
// test. `.feature` marks a consumable point feature (walk / Heatmap / export);
// it does not decide geometric family membership.
import * as CONST from "./const.js";
import type { LabelAwareLayer } from "./model/type.js";
import { walkLeaf } from "./runtime/walkLeaf.js";
import { eventParentsOf } from "#core/leafletAdapter.js";
import { isObjectLike as isNonNullObject } from "#platform/object.js";

/** A point-capable leaf: any layer that can answer a coordinate. The contract
 *  is the capability (`getLatLng`), not the class: L.Marker, L.CircleMarker,
 *  L.Circle (a CircleMarker subclass) and third-party pointToLayer results
 *  all qualify. Callers that also classify paths must check Polygon/Polyline
 *  first (L.Polygon extends L.Polyline; neither is a point branch). */
type PointGeometryLeaf = L.Layer & { getLatLng: () => L.LatLng };

/** The private parent registry Leaflet 1.9 FeatureGroup.addLayer fills via
 *  addEventParent is read through the leaflet adapter (`eventParentsOf`), not
 *  named here. GeoJSON puts a MultiPoint/GeometryCollection feature on the
 *  FeatureGroup it builds, while the child leaves only carry that parent
 *  registry. This is a best-effort inheritance fallback, not the primary
 *  contract: a leaf's own `.feature` always wins, and a future Leaflet that
 *  stops keeping the parent registry would simply lose the inherited envelope
 *  (the leaf's own geometry/capability still decides its family). */
type FeatureBearing = L.Layer & {
  feature?: GeoJSON.Feature;
};

/** Deepest ancestor chain pointFeatureOf walks. MultiPoint/GeometryCollection
 *  nests at most a couple of FeatureGroups; the cap plus the visited set make
 *  a cyclic or hostile parent-registry graph finite. */
const MAX_FEATURE_ANCESTOR_DEPTH = 32;

const isObjectLike = (value: unknown): value is object =>
  isNonNullObject(value) || typeof value === "function";

/** A polygon-family leaf: L.Polygon (and L.Rectangle, which extends it). The
 *  path half of the shared geometry-family predicates; no feature requirement. */
const isPolygonGeometryLeaf = (leaf: unknown): boolean =>
  typeof L !== "undefined" &&
  typeof L.Polygon === "function" &&
  leaf instanceof L.Polygon;

/** A line-family leaf: L.Polyline that is NOT an L.Polygon. Leaflet's
 *  L.Polygon extends L.Polyline, so Polygon must win before Polyline; this
 *  predicate is the one place that ordering is encoded for callers that ask
 *  "is this a line?". No feature requirement. */
const isLineGeometryLeaf = (leaf: unknown): boolean =>
  typeof L !== "undefined" &&
  typeof L.Polyline === "function" &&
  leaf instanceof L.Polyline &&
  !isPolygonGeometryLeaf(leaf);

/** Any path-family leaf (Polygon first, then the non-polygon Polyline). */
const isPathGeometryLeaf = (leaf: unknown): boolean =>
  isPolygonGeometryLeaf(leaf) || isLineGeometryLeaf(leaf);

/** A point-family leaf: non-label, not a Polygon/Polyline path family, and
 *  coordinate-capable (`getLatLng`). `.feature` is deliberately not consulted,
 *  and neither is `instanceof` for the point class: a bare L.Marker/
 *  CircleMarker or a custom getLatLng leaf is point geometry even when
 *  downstream cannot consume it as a point feature yet. Polygon/Polyline
 *  families are excluded even if a subclass adds getLatLng; note L.CircleMarker
 *  and L.Circle extend L.Path but NOT L.Polygon/L.Polyline, so they remain
 *  point family (only the polygon/polyline families are excluded, not every
 *  Path subclass). */
const isPointGeometryLeaf = (leaf: unknown): leaf is PointGeometryLeaf => {
  if (!isObjectLike(leaf)) return false;
  if (isPathGeometryLeaf(leaf)) return false;
  if ((leaf as LabelAwareLayer).isLabel) return false;
  return typeof (leaf as { getLatLng?: unknown }).getLatLng === "function";
};

/** The GeoJSON feature a leaf carries: its own `.feature` first, otherwise the
 *  first ancestor feature reachable through Leaflet's parent registry
 *  links (breadth-first, cycle/depth guarded). Returns undefined for a leaf
 *  without an envelope. The read is a query: null/non-object input is safe. */
const collectParents = (
  record: Record<number, L.Layer> | null | undefined,
  seen: Set<object>,
  into: L.Layer[],
): void => {
  if (!record) return;
  for (const parent of Object.values(record)) {
    if (!isObjectLike(parent) || seen.has(parent)) continue;
    seen.add(parent);
    into.push(parent);
  }
};

const pointFeatureOf = (leaf: unknown): GeoJSON.Feature | undefined => {
  if (!isObjectLike(leaf)) return undefined;
  const own = (leaf as FeatureBearing).feature;
  if (own) return own;
  const parents = eventParentsOf(leaf as L.Layer);
  if (!parents) return undefined;
  const seen = new Set<object>([leaf]);
  let level: L.Layer[] = [];
  collectParents(parents, seen, level);
  for (
    let depth = 1;
    depth <= MAX_FEATURE_ANCESTOR_DEPTH && level.length > 0;
    depth++
  ) {
    const next: L.Layer[] = [];
    for (const parent of level) {
      const inherited = (parent as FeatureBearing).feature;
      if (inherited) return inherited;
      if (depth < MAX_FEATURE_ANCESTOR_DEPTH) {
        collectParents(eventParentsOf(parent), seen, next);
      }
    }
    level = next;
  }
  return undefined;
};

/** A consumable point feature: a point-family leaf whose own or inherited
 *  feature has a point-admitting geometry. A missing geometry is legal (a
 *  hand-built marker feature may carry only properties); a GeometryCollection
 *  is admitted because its leaf members are judged one by one - point members
 *  are coordinate-capable, line/polygon members are paths without getLatLng. */
const isPointFeatureLeaf = (leaf: unknown): leaf is PointGeometryLeaf => {
  if (isPathGeometryLeaf(leaf)) return false;
  if (!isPointGeometryLeaf(leaf)) return false;
  const feature = pointFeatureOf(leaf);
  if (!feature) return false;
  const type = feature.geometry?.type;
  return (
    type === undefined ||
    type === "Point" ||
    type === "MultiPoint" ||
    type === "GeometryCollection"
  );
};

const getGeometryType = (layer: L.Layer): string => {
  let hasData = false; // any non-label leaf — labels are not data geometry
  let hasPoly = false;
  let hasLine = false;
  let hasPoint = false;
  let hasUnrecognized = false;
  walkLeaf(layer, (leaf: L.Layer) => {
    // Labels are non-geometry nodes — same rule as countFeatureGeometry.
    if ((leaf as LabelAwareLayer).isLabel) return;
    hasData = true;
    // Paths first: L.Polygon extends L.Polyline, and a point leaf is decided
    // by its coordinate capability, never by a `.feature` envelope.
    if (isPolygonGeometryLeaf(leaf)) hasPoly = true;
    else if (isLineGeometryLeaf(leaf)) hasLine = true;
    else if (isPointGeometryLeaf(leaf)) hasPoint = true;
    else hasUnrecognized = true;
  });
  // Empty group or all-label layer → no data geometry.
  if (!hasData) return CONST.GEOM_TYPE.EMPTY;
  // Every non-label leaf must belong to the one geometry family for its icon:
  // any unrecognised leaf (tile, opaque custom leaf, ...) makes the type
  // unknown, even when it sits beside one recognised family. A group of only
  // unrecognised leaves also lands here, distinct from empty.
  if (hasUnrecognized) return CONST.GEOM_TYPE.UNKNOWN;
  const typeCount = Number(hasPoly) + Number(hasLine) + Number(hasPoint);
  // Any mix of families is unknown; there is no MIXED value and no per-pair
  // enumeration. The count column still reports the geometry census.
  if (typeCount > 1) return CONST.GEOM_TYPE.UNKNOWN;
  return hasPoly
    ? CONST.GEOM_TYPE.POLYGON
    : hasLine
      ? CONST.GEOM_TYPE.LINE
      : CONST.GEOM_TYPE.POINT;
};

/** The structural shape a group exposes: a child registry (Leaflet's
 *  `_layers` object, read through the adapter's own `internalLayers`) or the
 *  add/remove pair a group owns. */

const countFeatureGeometry = (layer: L.Layer): number => {
  let count = 0;
  walkLeaf(layer, (leaf: L.Layer) => {
    if ((leaf as LabelAwareLayer).isLabel) return;
    // One geometry census of RECOGNISED geometry-family leaves: paths first,
    // then the point-family capability. `.feature` is not required — a bare
    // Marker/CircleMarker is still data geometry, and the count never shrinks
    // to the consumable point subset. An unrecognised/opaque leaf is not
    // counted here, but it still makes getGeometryType return UNKNOWN.
    if (isPathGeometryLeaf(leaf) || isPointGeometryLeaf(leaf)) count++;
  });
  return count;
};

export {
  countFeatureGeometry,
  getGeometryType,
  isLineGeometryLeaf,
  isPathGeometryLeaf,
  isPointFeatureLeaf,
  isPointGeometryLeaf,
  pointFeatureOf,
};
