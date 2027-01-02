// control/HeatmapControl/scan/extract — arrow functions that take the manager as their first argument.
import * as CONST from "../const.js";
import type { HeatmapManager } from "../manager/index.js";
import type { HeatmapPoint, SelectedPoint } from "../type.js";
import { readFeatureField } from "./data.js";
import { LAYER_KIND, isLeafKind, snapshotFromFeatures } from "#core/layer/index.js";
import { isFiniteNumber } from "#core/value/index.js";

// HeatmapManager's prototype methods delegate to them, so instance spies stay interceptable.

const finitePoint = (pt: {
  lat?: number;
  lng?: number;
}): pt is { lat: number; lng: number } =>
  isFiniteNumber(pt.lat) && isFiniteNumber(pt.lng);

const scanMapLayers = (m: HeatmapManager) => {
  m.pointLayers = [];
  const api = map.foliplus!.layerApi!;
  // The published View is the only order/role source. Geometry kind comes
  // from the narrow public layer lookup, not from a second registry scan.
  // Selection is capability-based, never a pure-type gate: any vector layer
  // with at least one consumable point feature (LayerApi.forEachFeature) is
  // a source, including a mixed layer the panel shows as unknown. The scan
  // must not read the panel's geometry-type probe: a pure line/polygon layer
  // simply yields zero points, a mixed layer yields only its point features,
  // and a bare Marker without `.feature` yields none.
  // `count` is that consumable-point total; the panel's feature count is the
  // larger geometry census and may include leaves this scan cannot consume.
  // LayerControl visibility is deliberately NOT read: it only controls the
  // map draw, while the heatmap owns its own layer selection (a hidden point
  // layer is still a selectable source). A lightweight/stub API has no view,
  // so it keeps the historical empty-source behavior.
  const view = api.view?.() ?? { rows: [], version: 0 };
  m.viewVersion = view.version;
  const seenIds = new Set<string>();
  for (const row of view.rows) {
    if (!isLeafKind(row.kind) || !row.id || seenIds.has(row.id)) continue;
    seenIds.add(row.id);
    const layerInfo = api.getLayer?.(row.id) ?? null;
    if (!layerInfo) continue;
    if (layerInfo.kind !== LAYER_KIND.VECTOR) continue;

    const extent: Array<{ lat: number; lng: number }> = [];
    let count = 0;
    api.forEachFeature?.(row.id, feature => {
      count += 1;
      const { lat, lng } = feature.geometry;
      if (finitePoint({ lat, lng })) extent.push({ lat, lng });
    });
    if (count === 0) continue;
    m.pointLayers.push({
      id: row.id,
      name: layerInfo.name ?? row.name,
      // Coordinates come from the same public feature walk; no Leaflet
      // handle is retained, so a source cannot be read back from its DOM/map
      // carrier later.
      extent,
      count,
    });
  }
};

/** Drop a selection the current scan does not offer, returning the dropped id
 *  (or null when the selection is still valid). A persisted record can name a
 *  layer deleted while this control was not mounted; keeping the ghost id
 *  would make the panel read an empty field list for it — rewriting the
 *  aggregation to COUNT and writing it back — and register a filter host under
 *  a source the scan never found. One predicate serves both callers: the panel
 *  rebuild after a scan and the membership-change departure branch. */
const reconcileSelection = (m: HeatmapManager): string | null => {
  const selected = m.selectedLayerId;
  if (!selected || m.pointLayers.some(pointLayer => pointLayer.id === selected)) {
    return null;
  }
  m.selectedLayerId = null;
  return selected;
};

const collectFields = (m: HeatmapManager, layers: Array<{ id: string }>) => {
  const fields: string[] = [];
  const seen = new Set<string>();
  const api = map.foliplus!.layerApi!;
  // forEachFeature is the lazy plain-data walk: the scan only reads fields,
  // so it must not allocate a marker or call getLatLng just to drop the
  // coordinates again. An older common bundle (or a test stub) that lacks it
  // yields no fields, the same graceful degradation as the empty view above.
  layers.forEach(pointLayer => {
    api.forEachFeature?.(pointLayer.id, feature => {
      // The walk normalizes numeric fields (explicit "value"/"options.value"
      // plus GeoJSON properties, internal names excluded), so first-seen
      // order here is exactly the picker's contents.
      for (const fieldName in feature.properties) {
        if (!seen.has(fieldName)) {
          seen.add(fieldName);
          fields.push(fieldName);
        }
      }
    });
  });
  return fields;
};

const getSelectedPoints = (m: HeatmapManager) => {
  m.hasWarnedValueFallback = false;
  const key = `${m.selectedLayerId}|${m.agg}|${m.effectiveField()}`;
  if (m.cache.points?.key === key) {
    return m.cache.points.pts;
  }

  const pts: SelectedPoint[] = [];
  if (!m.selectedLayerId) return pts;
  const pointLayer = m.pointLayers.find(i => i.id === m.selectedLayerId);
  if (!pointLayer) return pts;

  const rawPts: Array<{
    lat: number;
    lng: number;
    fields: Readonly<Record<string, number>>;
  }> = [];
  map.foliplus!.layerApi!.forEachFeature?.(pointLayer.id, feature => {
    const { lat, lng } = feature.geometry;
    pts.push({ lat, lng, value: m.getPointValue(feature) });
    rawPts.push({ lat, lng, fields: feature.properties });
  });
  m.cache.points = { key, pts };
  // Build/cache the snapshot from the same walk — same order as `pts`, so
  // filter indices align, and the fields are the walk's normalized numeric
  // properties (no marker, no second normalisation).
  if (m.cache.snapshotLayerId !== m.selectedLayerId) {
    m.cache.snapshot = snapshotFromFeatures(rawPts);
    m.cache.snapshotLayerId = m.selectedLayerId;
  }
  return pts;
};

const getPointValue = (m: HeatmapManager, feature: HeatmapPoint) => {
  if (m.agg === CONST.AGG.COUNT) return 1;
  // Memoised: this runs once per feature (20k points on a large layer).
  const key = m.effectiveField();
  const value = readFeatureField(feature, key);
  if (value === undefined || isNaN(value)) {
    if (!m.hasWarnedValueFallback) {
      m.hasWarnedValueFallback = true;
      m.log.warn("value fallback to 1", key);
    }
    return 1;
  }
  return Number(value);
};

// --- Data Extraction ---

/** Geographic extent of the heatmap, so LayerControl can focus this canvas
 *  layer (it has no Leaflet layer to derive bounds from). Uses the hexagon
 *  polygon rings when rendered (exact, includes the hexagon radius that the
 *  centroid alone would omit); falls back to the source point layers. */
const computeBounds = (m: HeatmapManager) => {
  const acc = L.latLngBounds([]);
  if (m.cache.features?.length) {
    for (const feat of m.cache.features) {
      const ring = feat.geometry?.coordinates?.[0];
      if (ring?.length) {
        // GeoJSON order [lng, lat].
        for (const [lng, lat] of ring) acc.extend([lat, lng]);
      } else {
        const pt = feat.properties.centroid;
        if (pt) acc.extend([pt[0], pt[1]]);
      }
    }
  } else {
    for (const pointLayer of m.pointLayers) {
      for (const pt of pointLayer.extent) {
        if (finitePoint(pt)) acc.extend([pt.lat, pt.lng]);
      }
    }
  }
  return acc.isValid() ? acc : null;
};

/** Numeric property keys on the source points — bare `feature.properties`
 *  keys plus the two foliplus data-contract shapes (`value`, `options.value`).
 *  Same contract as LayerControl's label field picker for the bare keys. */
/** Resolve the Python-declared starting layer against the scanned point
 *  layers. Null when nothing was declared, when the name matches no point
 *  layer (warned once — the panel then falls back to its normal
 *  auto-selection), or after a persisted record consumed the guard. */
const resolveDeclaredLayer = (m: HeatmapManager) => {
  if (!m.state.declaredLayer || m.state.hasScanned) return null;
  const hit = m.pointLayers.find(
    pointLayer => pointLayer.name === m.state.declaredLayer,
  );
  if (!hit) {
    m.warnDeclaration("layer", m.state.declaredLayer);
    return null;
  }
  return hit.id;
};

/** Resolve the aggregation field for `fields`, without touching the cache:
 *  the user's stored pick while the data still offers it, else the Python
 *  declaration, else the first numeric field. Pure — it never writes to
 *  {@link field}, so neither the guess nor the declaration can become a
 *  persisted record. Public so the cache test can count resolutions.
 *
 *  With no field list (before the first scan, or a caller driving the
 *  manager directly) the stored names are trusted as-is. */
const resolveEffectiveField = (m: HeatmapManager, fields: readonly string[]) => {
  if (fields.length === 0) {
    // "" is "no user pick", not a pick: fall through to the declaration.
    // (?? would stop at the empty string and hide the declared field.)
    if (m.field !== "") return m.field;
    return m.state.declaredField ?? "";
  }
  if (m.field && fields.includes(m.field)) return m.field;
  if (m.state.declaredField) {
    if (fields.includes(m.state.declaredField)) return m.state.declaredField;
    m.warnDeclaration("field", m.state.declaredField);
  }
  return fields[0] ?? "";
};

/** The field the render actually aggregates by — see
 *  {@link resolveEffectiveField} for the precedence. Memoised because
 *  `getPointValue` runs once per feature: re-resolving a list scan for 20k
 *  points would cost more than the guess it replaces. */
const effectiveField = (m: HeatmapManager) => {
  return (m.cache.effectiveField ??= m.resolveEffectiveField(m.availableFields));
};

/** Publish the fields the current scan offers and resolve the effective
 *  field once. Returns it so the panel can render the same value it just
 *  handed over (one resolver, no second opinion). */
const setAvailableFields = (m: HeatmapManager, fields: readonly string[]) => {
  m.availableFields = [...fields];
  m.cache.effectiveField = m.resolveEffectiveField(m.availableFields);
  return m.cache.effectiveField;
};

/** Drop the memoised field (next read re-resolves). Called wherever the
 *  inputs move: a new field list, a persistence write, Reset. */
const invalidateEffectiveField = (m: HeatmapManager) => {
  m.cache.effectiveField = null;
};

/** One warning per missing declared name: the scan runs more than once on
 *  the way to the first render, and a per-rebuild warn would flood. */
const warnDeclaration = (m: HeatmapManager, kind: "layer" | "field", name: string) => {
  const key = `${kind}:${name}`;
  if (m.state.declarationWarned.has(key)) return;
  m.state.declarationWarned.add(key);
  m.log.warn(`declared ${kind} not found:`, name);
};

const EXTRACT_METHODS = {
  scanMapLayers,
  reconcileSelection,
  collectFields,
  getSelectedPoints,
  getPointValue,
  computeBounds,
  resolveDeclaredLayer,
  resolveEffectiveField,
  effectiveField,
  setAvailableFields,
  invalidateEffectiveField,
  warnDeclaration,
};

export { EXTRACT_METHODS };
