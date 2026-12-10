// control/HeatmapControl/manager/state — local helpers take the manager as their first argument; persistence helpers are aliased as-is.
import * as CONST from "../const.js";
import type { HeatmapManager } from "./core.js";
import {
  applySavedConfig,
  clearSavedConfig,
  loadSavedConfig,
  resolveClassifyMethod,
} from "./persistence.js";
import { EVENTS, INTENT_VIA, ORIGIN_KIND, publish } from "#core/event/index.js";
import { type ConfigHeatmap } from "#foliplus/config-schema.js";

// HeatmapManager's prototype methods delegate to them, so instance spies stay interceptable.

/** Reset selection + style state to the defaults declared in `config`. Both
 *  clear entries (the panel's Clear button and LayerControl's more-menu
 *  delete) go through here, so the two can never drift apart. */
const resetState = (m: HeatmapManager, config: ConfigHeatmap) => {
  // Was any source carrying a filter (owned or declared)? The whole-layer
  // reset below drops the record without repainting; the notification
  // fires only when there was something to clear.
  const clearedFilter = m.filterStore
    .sources(m.layerId)
    .some(
      src =>
        m.filterStore.isOwned(m.layerId, src) ||
        m.filterStore.getFilter(m.layerId, src) !== undefined,
    );
  m.selectedLayerId = null;
  m.agg = config.agg;
  m.field = "";
  // Reset returns to the declared state: the field list belongs to the
  // selection that just went away, and the resolved field must come from
  // the declaration (or stay empty), never from a stale scan.
  m.availableFields = [];
  m.invalidateEffectiveField();
  m.numClasses = config.num_classes;
  m.method = resolveClassifyMethod(config.method);
  m.scheme = config.color_scheme;
  // The clear wipes the row's data — every source's filter (and its
  // declaration) is a statement about data that no longer exists. The
  // store's whole-layer reset drops the record + declarations; the next
  // seed re-establishes the declaration against the fresh snapshot.
  m.filterStore.reset(m.layerId);
  m.cachedSnapshot = null;
  m.cachedSnapshotLayerId = null;
  // Reset does NOT re-open the one-shot starting-selection guard. Clear is an
  // explicit user decision, and the rebuild that follows would otherwise
  // re-select the single (or declared) layer and redraw it, making Clear look
  // dead. The record is deleted, so the next fresh session (a reload with no
  // record) can apply the declaration again; this session stays cleared. The
  // filter slot's ownership still goes with the reset.
  if (clearedFilter) {
    publish(
      m.events,
      EVENTS.LAYER_FILTER_CHANGE,
      { id: m.layerId },
      { kind: ORIGIN_KIND.INTENT, via: INTENT_VIA.PANEL },
    );
  }
};

/** Save the current manager state to localStorage through the write-through
 *  binding, so the flat inline-version record stays durable the moment a UI
 *  change lands. The binding reads live state at save time, so callers just
 *  signal a change without restating the fields. */
const saveConfig = (m: HeatmapManager) => {
  // The record carries `field`, so a write can be the moment the user's
  // pick changed: re-resolve on the next read instead of trusting a value
  // computed before the pick moved.
  m.invalidateEffectiveField();
  m.persist.schedule();
};

/** Flush any pending write through the binding — idempotent and teardown-safe. */
const flush = (m: HeatmapManager) => {
  m.persist.flush();
};

/** Drop the LayerControl-side record this draw left behind — visibility,
 *  opacity, zoom range with their provenance, plus the stored order slot —
 *  so a fresh draw of the same id starts from the author's defaults instead
 *  of inheriting the tuning the user arranged for the previous one.
 *
 * Only the panel's Clear button calls it. LayerControl's overflow Clear Data
 * reaches the same prune from `deleteLayer`, and the reload path must never
 * run it — a reload is not a clear.
 */
const clearLayerState = (m: HeatmapManager) => {
  m.map.foliplus?.LayerAPI?.dropPersistedLayerState?.(m.layerId);
};

/**
 * Publish the current source layer name + aggregation field into
 * `sourceMeta` (the object createCanvas registered), so LayerControl's
 * attributes panel can answer "where did this heatmap come from?".
 * Empty values are written too — the attrs panel drops blank rows.
 * `touchLayer` fires only when a published value actually changed, so a
 * no-op dropdown rebuild does not bump the panel's Updated stamp.
 */
const syncSourceMeta = (m: HeatmapManager) => {
  const layerName = m.selectedLayerId
    ? (m.pointLayers.find(i => i.id === m.selectedLayerId)?.name ?? "")
    : "";
  let fieldLabel = "";
  if (m.selectedLayerId && m.agg !== CONST.AGG.COUNT) {
    const key = m.effectiveField();
    if (key) fieldLabel = key;
  }

  const sourceKey = m.T("meta_source_layer");
  const fieldKey = m.T("meta_agg_field");
  const changed =
    m.sourceMeta[sourceKey] !== layerName || m.sourceMeta[fieldKey] !== fieldLabel;
  m.sourceMeta[sourceKey] = layerName;
  m.sourceMeta[fieldKey] = fieldLabel;

  if (!changed) return;
  // Stamp updatedAt so the panel's "Updated" row tracks the latest binding.
  // Free `map` (window.map) — same channel createCanvas / scanMapLayers use;
  // `m.map` is the Leaflet instance and may not carry the foliplus namespace.
  map.foliplus?.LayerAPI?.touchLayer?.(m.layerId);
};

const stateMethods = {
  resetState,
  loadSavedConfig,
  saveConfig,
  flush,
  clearSavedConfig,
  clearLayerState,
  syncSourceMeta,
  applySavedConfig,
};

export { stateMethods };
