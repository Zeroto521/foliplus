// control/HeatmapControl/manager/state — local helpers take the manager as their first argument; persistence helpers are aliased as-is.
import * as CONST from "../const.js";
import type { HeatmapManager } from "./core.js";
import { applySavedConfig, resolveClassifyMethod } from "./persistence.js";
import type { FilterResetScope } from "./type.js";
import { EVENTS, INTENT_VIA, ORIGIN_KIND, publish } from "#core/event/index.js";
import { LAYER_COMMAND } from "#core/layer/index.js";
import type { ConfigHeatmap } from "#foliplus/config-schema.js";

// HeatmapManager's prototype methods delegate to them, so instance spies stay interceptable.

/** Reset selection + style state to the defaults declared in `config`. The
 *  panel's Clear button resets the filter of the source it was showing; the
 *  LAYER_DELETED path passes `"all"` because the layer is gone. */
const resetState = (
  m: HeatmapManager,
  config: ConfigHeatmap,
  scope: FilterResetScope = "source",
) => {
  // Capture the source before the selection is dropped: Clear resets only the
  // source it was showing, never a sibling surface's intent.
  const sourceId = m.selectedLayerId;
  // A whole-layer reset drops the record without repainting, so it owns the
  // notification. A per-source reset is announced by the host's apply.
  const sources = new Set<string>([
    ...(sourceId ? [sourceId] : []),
    ...m.pointLayers.map(layer => layer.id),
    ...m.filterHostDisposers.keys(),
  ]);
  const clearedFilter =
    scope === "all" &&
    [...sources].some(src => {
      const slot = m.layerApi.getFilterSlot(m.layerId, src);
      return slot !== null && (slot.owned || slot.value !== undefined);
    });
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
  if (scope === "all") {
    // A layer delete: the whole layer's intents and declarations go.
    m.layerApi.dispatch({ kind: LAYER_COMMAND.FILTER_RESET, id: m.layerId });
  } else if (sourceId !== null) {
    // Clear resets one source: its intent goes, its declaration survives, and
    // sibling sources are other surfaces' intents and stay untouched.
    m.layerApi.dispatch({
      kind: LAYER_COMMAND.FILTER_RESET,
      id: m.layerId,
      source: sourceId,
    });
  }
  m.cache.snapshot = null;
  m.cache.snapshotLayerId = null;
  // Reset does NOT re-open the one-shot starting-selection guard. Clear is an
  // explicit user decision, and the rebuild that follows would otherwise
  // re-select the single (or declared) layer and redraw it, making Clear look
  // dead. The selected source's intent is gone (its declaration may re-seed);
  // a layer delete drops the record entirely.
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
  m.saved.save(m);
};

/** Flush any pending write through the binding — idempotent and teardown-safe. */
const flush = (m: HeatmapManager) => {
  m.saved.flush();
};

/** Load the durable record through the owner handle. */
const loadSavedConfig = (m: HeatmapManager) => m.saved.load();

/** Drop the durable record (the panel's Clear owns this decision). */
const clearSavedConfig = (m: HeatmapManager) => m.saved.clear();

/** Teardown: flush this instance's dirty state, then release the record. */
const disposePersistence = (m: HeatmapManager) => {
  m.saved.flush();
  m.saved.dispose();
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
  m.map.foliplus?.LayerAPI?.dropPersisted(m.layerId, "all");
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
  disposePersistence,
  clearLayerState,
  syncSourceMeta,
  applySavedConfig,
};

export { stateMethods };
