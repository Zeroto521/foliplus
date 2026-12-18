// control/MeasureControl/manager/filter — measurement-type filter methods; take the host as their first argument.
import * as CONST from "../const.js";
import type { MeasureHost } from "./type.js";
import {
  FILTER_KIND,
  FILTER_SOURCE,
  LAYER_COMMAND,
  type FilterEnumDimension,
  type LayerFilter,
  type LayerFilterModel,
  matchesValues,
  parsePersistedFilter,
} from "#core/layer/index.js";

const TYPE_LABELS: ReadonlyArray<readonly [string, string]> = [
  [CONST.MEASURE_MODE.MARKER, "tool_marker"],
  [CONST.MEASURE_MODE.DISTANCE, "tool_distance"],
  [CONST.MEASURE_MODE.POLYGON, "tool_polygon"],
  [CONST.MEASURE_MODE.CIRCLE, "tool_circle"],
];
const MEASURE_TYPES: ReadonlySet<string> = new Set(TYPE_LABELS.map(([value]) => value));

const filterDimension = (host: MeasureHost): FilterEnumDimension => {
  const present = new Set(host.store.all().map(measurement => measurement.type));
  const options = TYPE_LABELS.filter(([value]) => present.has(value)).map(
    ([value, key]) => ({ value, label: host.T(key) }),
  );
  return {
    kind: FILTER_KIND.ENUM,
    field: CONST.FILTER.FIELD,
    multi: true,
    options,
  };
};

const normalizeMeasureFilter = (
  host: MeasureHost,
  filter: LayerFilter,
): LayerFilter => {
  if (filter?.kind !== FILTER_KIND.ENUM || filter.field !== CONST.FILTER.FIELD) {
    return undefined;
  }
  // The persisted domain is the component's full type set, not the types
  // that happen to exist right now: deleting the last measurement of a
  // selected type must not silently drop it from the filter (it comes back
  // when such a measurement appears again).
  const values = filter.values.filter(value => MEASURE_TYPES.has(value));
  return values.length > 0
    ? { kind: FILTER_KIND.ENUM, field: CONST.FILTER.FIELD, values }
    : undefined;
};

const itemMatchesFilter = (host: MeasureHost, measurement: MeasureData): boolean => {
  return matchesValues({ type: measurement.type }, host.measureFilter);
};

const filterCounts = (host: MeasureHost): { kept: number; total: number } => {
  host.pruneItemLeaves();
  let kept = 0;
  for (const measurement of host.store.all()) {
    if (host.itemMatchesFilter(measurement)) kept += 1;
  }
  return { kept, total: host.store.count() };
};

const filterModel = (host: MeasureHost): LayerFilterModel => {
  const model = host.layerApi.getFilterModel(host.layerId, FILTER_SOURCE.MEASURE);
  if (!model) {
    return {
      dimensions: [],
      filter: host.normalizeMeasureFilter(undefined),
      kept: 0,
      total: 0,
    };
  }
  return { ...model, filter: host.normalizeMeasureFilter(model.filter) };
};

const visibleMeasurements = (host: MeasureHost): MeasureData[] => {
  return host.store.all().filter(measurement => {
    const rendered = host.itemVisible.get(measurement.id!);
    return rendered ?? host.itemMatchesFilter(measurement);
  });
};

const setFilter = (host: MeasureHost, filter: LayerFilter): void => {
  host.flushFilterFrame();
  commitFilter(host, filter);
};

/** The committed half — the store is the single write funnel. */
const commitFilter = (host: MeasureHost, filter: LayerFilter): void => {
  const result =
    filter === undefined
      ? host.layerApi.dispatch({
          kind: LAYER_COMMAND.FILTER_RESET,
          id: host.layerId,
          source: FILTER_SOURCE.MEASURE,
        })
      : host.layerApi.dispatch({
          kind: LAYER_COMMAND.FILTER,
          id: host.layerId,
          source: FILTER_SOURCE.MEASURE,
          value: filter,
        });
  if (!result.ok) return;
  if (filter === undefined) {
    // Panel Reset deletes the intent; the declaration seeds again.
    host.requestLabelPlan();
    return;
  }
  if (result.changed === true) host.requestLabelPlan();
};

/** Panel-originated writes are coalesced: one store write per frame.
 *  The public setFilter stays synchronous and flushes pending first. */
const queueFilter = (host: MeasureHost, filter: LayerFilter): void => {
  host.filterFrame.add(FILTER_SOURCE.MEASURE, filter);
};

const flushFilterFrame = (host: MeasureHost): void => {
  host.filterFrame.flushNow();
};

const disposeFilterFrame = (host: MeasureHost): void => {
  host.filterFrame.dispose();
};

const registerItemLayers = (
  host: MeasureHost,
  id: string,
  leaves: ReadonlyArray<L.Layer | null | undefined>,
): void => {
  host.itemLeaves.set(
    id,
    leaves.filter((leaf): leaf is L.Layer => Boolean(leaf)),
  );
  // The mode attaches the leaves before registering them, so they start out
  // rendered; a committed filter may then hide the whole measurement.
  host.itemVisible.set(id, true);
  host.refreshItemVisibility(id);
};

const addItemLeaves = (
  host: MeasureHost,
  id: string,
  leaves: ReadonlyArray<L.Layer | null | undefined>,
): void => {
  const extra = leaves.filter((leaf): leaf is L.Layer => Boolean(leaf));
  if (extra.length === 0) return;
  const existing = host.itemLeaves.get(id);
  if (existing) {
    for (const leaf of extra) {
      if (!existing.includes(leaf)) existing.push(leaf);
    }
  } else {
    host.itemLeaves.set(id, extra);
  }
  host.refreshItemVisibility(id);
};

const removeItemLeaves = (
  host: MeasureHost,
  id: string,
  leaves: ReadonlyArray<L.Layer | null | undefined>,
): void => {
  const current = host.itemLeaves.get(id);
  if (!current || leaves.length === 0) return;
  const gone = new Set(leaves.filter((leaf): leaf is L.Layer => Boolean(leaf)));
  if (gone.size === 0) return;
  host.itemLeaves.set(
    id,
    current.filter(leaf => !gone.has(leaf)),
  );
};

const refreshItemVisibility = (host: MeasureHost, id: string): void => {
  const measurement = host.store.all().find(entry => entry.id === id);
  if (!measurement) return;
  host.setItemVisible(id, host.itemMatchesFilter(measurement));
};

const forgetItemLayers = (host: MeasureHost, id: string): void => {
  host.itemLeaves.delete(id);
  host.itemVisible.delete(id);
};

const setItemVisible = (host: MeasureHost, id: string, visible: boolean): void => {
  host.itemVisible.set(id, visible);
  const leaves = host.itemLeaves.get(id);
  if (!leaves || leaves.length === 0) return;
  // Always replay every leaf instead of early-returning on an unchanged
  // flag: an attach path may re-add leaves after the last hide (z-order
  // sorting, a rebuilt label), and only a full replay pulls them back out.
  // Both layer calls are idempotent, so replaying an already-correct set is
  // free at this size.
  for (const leaf of leaves) {
    if (visible) host.layers.addLayer(leaf);
    else host.layers.removeLayer(leaf);
  }
};

const applyFilterVisibility = (host: MeasureHost): void => {
  host.pruneItemLeaves();
  for (const measurement of host.store.all()) {
    host.setItemVisible(measurement.id!, host.itemMatchesFilter(measurement));
  }
};

const pruneItemLeaves = (host: MeasureHost): void => {
  if (host.itemLeaves.size === 0) return;
  const live = new Set(host.store.all().map(measurement => measurement.id));
  for (const id of host.itemLeaves.keys()) {
    if (!live.has(id)) {
      host.itemLeaves.delete(id);
      host.itemVisible.delete(id);
    }
  }
};

const declaredMeasureFilter = (host: MeasureHost): LayerFilter => {
  const raw: unknown = host.config.filter;
  if (raw == null) return undefined;
  const declared = parsePersistedFilter(raw);
  if (!declared) {
    host.warnDeclaredFilter("unreadable declaration");
    return undefined;
  }
  if (declared.kind !== FILTER_KIND.ENUM || declared.field !== CONST.FILTER.FIELD) {
    host.warnDeclaredFilter("the panel filters measurement types only");
    return undefined;
  }
  const unknown = declared.values.filter(value => !MEASURE_TYPES.has(value));
  if (unknown.length > 0) {
    host.warnDeclaredFilter(
      `unknown measurement type${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}`,
    );
    return undefined;
  }
  return {
    kind: FILTER_KIND.ENUM,
    field: CONST.FILTER.FIELD,
    values: [...declared.values],
  };
};

const warnDeclaredFilter = (host: MeasureHost, reason: string): void => {
  host.log.warn("declared filter ignored:", reason);
};

const clearFilter = (host: MeasureHost): void => {
  host.layerApi.dispatch({
    kind: LAYER_COMMAND.FILTER_RESET,
    id: host.layerId,
    source: FILTER_SOURCE.MEASURE,
  });
};

const requestLabelPlan = (host: MeasureHost): void => {
  host.scheduleLabelPlan();
};

const filterMethods = {
  filterDimension,
  normalizeMeasureFilter,
  itemMatchesFilter,
  filterCounts,
  filterModel,
  visibleMeasurements,
  setFilter,
  queueFilter,
  flushFilterFrame,
  disposeFilterFrame,
  registerItemLayers,
  addItemLeaves,
  removeItemLeaves,
  refreshItemVisibility,
  forgetItemLayers,
  setItemVisible,
  applyFilterVisibility,
  pruneItemLeaves,
  declaredMeasureFilter,
  warnDeclaredFilter,
  clearFilter,
  requestLabelPlan,
};

export { filterMethods, commitFilter };
