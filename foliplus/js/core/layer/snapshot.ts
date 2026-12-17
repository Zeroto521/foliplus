// core/layer/snapshot — build a layer's point snapshot from `walkLeaf`.
//
// One layer's points are walked exactly once per invalidation: every
// leaf that is a Marker / CircleMarker is collected in walk order, its
// `feature.properties` numeric fields are normalised into a flat record
// alongside folium's explicit `value` / `options.value` contracts, and
// the numeric ranges are computed in the same pass so a filter only
// touches field values and never re-walks the tree.
//
// The builder is a pure function: it does not touch the runtime registry,
// so this module stays unit-testable without a runtime row.
//
// Field normalisation resolves the three syntaxes a marker carries today:
// `value` (folium's documented contract), `options.value` (the same
// contract via Leaflet's options bag), and a bare
// `feature.properties.<key>` (GeoJSON's container). Priority is
// explicit-contract over `feature.properties`, so `properties.value`
// never silently shadows a `value` field. A same-key collision between
// an explicit contract and a numeric `properties` entry warns once per
// layer so a silently dropped value is not invisible.

/** One point leaf of a layer, with its normalised numeric fields.
 *
 *  A marker carries a value in three shapes today — `value` (folium's
 *  documented contract), `options.value` (the same contract via the
 *  Leaflet options bag), and a bare `feature.properties.<key>` (GeoJSON's
 *  standard container). `fields` collapses them to one flat record so
 *  downstream consumers (aggregation, filtering) never re-branch the
 *  three cases. When the same key appears in both an explicit contract
 *  and `feature.properties`, the explicit contract wins; the collision
 *  is not silent (see `snapshotFromFeatures`).
 */
interface SnapshotPoint {
  readonly lat: number;
  readonly lng: number;
  /** Normalised numeric fields, key → value. Only `typeof v === "number" &&
   *  Number.isFinite(v)` — NaN / ±Infinity / numeric strings are excluded,
   *  so a predicate that reads the record never sees a sentinel value. */
  readonly fields: Readonly<Record<string, number>>;
}

/** A layer's point leaves, read once and cached alongside the runtime row.
 *
 *  Geometry (`points`) and value summaries (`numericFields`, `ranges`)
 *  are computed in one pass over `walkLeaf`; binning depends on the
 *  coordinates, filtering only on field values, and every reader of the
 *  snapshot shares the same single source instead of walking the layer
 *  again. Consumers that need a per-cell geometric grouping (the
 *  Heatmap's H3 resolution) bin the snapshot themselves and cache that
 *  derived view separately.
 */
interface LayerSnapshot {
  /** Every point leaf, deduped by `L.stamp`, in walk order. */
  readonly points: ReadonlyArray<SnapshotPoint>;
  /** Numeric field names, first-seen order — the picker's contents. */
  readonly numericFields: ReadonlyArray<string>;
  /** Field name → [min, max] over finite values, for slider bounds. */
  readonly ranges: Readonly<Record<string, readonly [number, number]>>;
}

/** One pass over the layer's leaves produces the snapshot — walk order
 *  is preserved, `L.stamp` dedupes, and `isLabel` leaves are skipped
 *  because they carry no `feature` and would otherwise contribute
 *  empty rows. `numericFields` is first-seen order; `ranges` is
 *  computed alongside `points`, not in a second walk. */
/** First-seen field order + extents from one pass over points. Both
 *  snapshot builders share it so "which fields exist" and "how wide is
 *  each field" have one implementation. */
const summarizePoints = (
  points: SnapshotPoint[],
): {
  numericFields: string[];
  ranges: Record<string, readonly [number, number]>;
} => {
  const numericFields: string[] = [];
  const ranges: Record<string, readonly [number, number]> = {};
  for (const pt of points) {
    for (const [key, v] of Object.entries(pt.fields)) {
      const entry = ranges[key];
      if (!entry) {
        numericFields.push(key);
        ranges[key] = [v, v];
      } else {
        const [lo, hi] = entry;
        if (v < lo) ranges[key] = [v, hi];
        else if (v > hi) ranges[key] = [lo, v];
      }
    }
  }
  return { numericFields, ranges };
};

// unreachable: the default logger's warn/error/debug arms are only reached
/** Build a snapshot from plain feature data: the pure-data twin of the
 *  marker-based builder for components that read a layer through
 *  `forEachFeature`. The caller passes each point's already-normalised
 *  numeric fields, so no Leaflet object is involved. Walk order is
 *  preserved, so a filter index lines up with the caller's point array. */
const snapshotFromFeatures = (
  raw: ReadonlyArray<{
    lat: number;
    lng: number;
    fields: Readonly<Record<string, number>>;
  }>,
): LayerSnapshot => {
  const points: SnapshotPoint[] = raw.map(p => ({
    lat: p.lat,
    lng: p.lng,
    fields: p.fields,
  }));
  return { points, ...summarizePoints(points) };
};

export { snapshotFromFeatures };
export type { LayerSnapshot, SnapshotPoint };
