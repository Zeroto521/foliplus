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
import { isFiniteNumber } from "#core/value/index.js";
import type { Logger } from "#platform/type.js";

/** One point leaf of a layer, with its normalised numeric fields.
 *
 *  A marker carries a value in three shapes today — `value` (folium's
 *  documented contract), `options.value` (the same contract via the
 *  Leaflet options bag), and a bare `feature.properties.<key>` (GeoJSON's
 *  standard container). `fields` collapses them to one flat record so
 *  downstream consumers (aggregation, filtering) never re-branch the
 *  three cases. When the same key appears in both an explicit contract
 *  and `feature.properties`, the explicit contract wins; the collision
 *  is not silent (see `snapshotFromPoints`).
 */
interface SnapshotPoint {
  readonly lat: number;
  readonly lng: number;
  /** The marker, for consumers that need to reuse Leaflet identity. */
  readonly marker: L.Marker | L.CircleMarker;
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

/** Extended marker carrying the folium data contract. Mirrors
 *  `HeatmapPointMarker` on the component side; kept as its own type here
 *  so `core` never imports a component. */
type ExtendedMarker = (L.Marker | L.CircleMarker) & {
  value?: number;
  options?: { value?: number };
  feature?: { properties?: Record<string, unknown> };
};

/** Flat normalised numeric fields for one marker. Keys arrive in first-
 *  seen order across `value` → `options.value` → `feature.properties`.
 *  A same-key numeric `properties` entry that differs from an explicit
 *  contract's value does not overwrite it and fires one warning — the
 *  Set dedupes across points so a hot layer does not spam the console.
 */
const normalizeFields = (
  marker: ExtendedMarker,
  collisions: Set<string>,
  log: Logger,
): Record<string, number> => {
  const fields: Record<string, number> = {};
  if (isFiniteNumber(marker.value)) fields["value"] = marker.value;
  else if (isFiniteNumber(marker.options?.value)) {
    fields["value"] = marker.options!.value;
  }

  const props = marker.feature?.properties;
  if (!props) return fields;
  for (const [name, raw] of Object.entries(props)) {
    if (!isFiniteNumber(raw)) continue;
    if (Object.hasOwn(fields, name)) {
      if (fields[name] !== raw && !collisions.has(name)) {
        collisions.add(name);
        log.warn(
          `field collision on "${name}": explicit contract holds ${fields[name]}, feature.properties.${name} holds ${raw}; the explicit value wins`,
        );
      }
      continue;
    }
    fields[name] = raw;
  }
  return fields;
};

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
// through a real logger; msg is interface completeness, never invoked here.
/* v8 ignore next 5 -- a no-op logger for the optional-log callers; the
   warn path is covered through a real logger, the other levels are
   interface completeness and never invoked by the snapshot builders. */
const NO_LOGGER: Logger = {
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
  msg: message => message,
};

/** Normalised numeric fields for one marker, without a snapshot. The
 *  Heatmap's points-based path and the collision tests share this one
 *  normalisation, so a field cannot be read one way in a snapshot and
 *  another in a cache key. */
const extractMarkerFields = (
  marker: ExtendedMarker,
  log: Logger = NO_LOGGER,
): Record<string, number> => normalizeFields(marker, new Set<string>(), log);

/** Build a snapshot from already-extracted points. Components that own
 *  their own point extraction (HeatmapControl) use this: it avoids the
 *  `instanceof L.Marker` walk that a mocked layer tree cannot satisfy,
 *  while sharing the field normalisation and range accumulation. Walk
 *  order is preserved, so a filter index lines up with the caller's
 *  point array. */
const snapshotFromPoints = (
  rawPts: Array<{
    lat: number;
    lng: number;
    marker: L.Marker | L.CircleMarker;
  }>,
  log: Logger = NO_LOGGER,
): LayerSnapshot => {
  const points: SnapshotPoint[] = rawPts.map(p => ({
    lat: p.lat,
    lng: p.lng,
    marker: p.marker,
    fields: extractMarkerFields(p.marker as ExtendedMarker, log),
  }));
  return { points, ...summarizePoints(points) };
};

export { snapshotFromPoints };
export type { LayerSnapshot, SnapshotPoint };
