// control/MeasureControl/measureFilter — measurement-type filter methods installed on MeasureManager.prototype.
import * as CONST from "./const.js";
import type { MeasureManager } from "./manager.js";
import {
  FILTER_SOURCE,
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

const filterDimension = function (this: MeasureManager): FilterEnumDimension {
  const present = new Set(this.store.all().map(measurement => measurement.type));
  const options = TYPE_LABELS.filter(([value]) => present.has(value)).map(
    ([value, key]) => ({ value, label: this.T(key) }),
  );
  return {
    kind: "enum",
    field: CONST.FILTER.FIELD,
    multi: true,
    options,
  };
};

const normalizeMeasureFilter = function (
  this: MeasureManager,
  filter: LayerFilter,
): LayerFilter {
  if (filter?.kind !== "enum" || filter.field !== CONST.FILTER.FIELD) {
    return undefined;
  }
  // The persisted domain is the component's full type set, not the types
  // that happen to exist right now: deleting the last measurement of a
  // selected type must not silently drop it from the filter (it comes back
  // when such a measurement appears again).
  const values = filter.values.filter(value => MEASURE_TYPES.has(value));
  return values.length > 0
    ? { kind: "enum", field: CONST.FILTER.FIELD, values }
    : undefined;
};

const itemMatchesFilter = function (
  this: MeasureManager,
  measurement: MeasureData,
): boolean {
  return matchesValues({ type: measurement.type }, this.measureFilter);
};

const filterCounts = function (this: MeasureManager): { kept: number; total: number } {
  this.pruneItemLeaves();
  let kept = 0;
  for (const measurement of this.store.all()) {
    if (this.itemMatchesFilter(measurement)) kept += 1;
  }
  return { kept, total: this.store.count() };
};

const filterModel = function (this: MeasureManager): LayerFilterModel {
  const model = this.filterStore.filterModel(this.layerId, FILTER_SOURCE.MEASURE);
  return { ...model, filter: this.normalizeMeasureFilter(model.filter) };
};

const visibleMeasurements = function (this: MeasureManager): MeasureData[] {
  return this.store.all().filter(measurement => {
    const rendered = this.itemVisible.get(measurement.id!);
    return rendered ?? this.itemMatchesFilter(measurement);
  });
};

const setFilter = function (this: MeasureManager, filter: LayerFilter): void {
  if (filter === undefined) {
    // Panel Reset deletes the intent; the declaration seeds again.
    this.filterStore.reset(this.layerId, FILTER_SOURCE.MEASURE);
  } else if (
    !this.filterStore.setFilter(this.layerId, FILTER_SOURCE.MEASURE, filter)
  ) {
    return;
  }
  this.requestLabelPlan();
};

const registerItemLayers = function (
  this: MeasureManager,
  id: string,
  leaves: ReadonlyArray<L.Layer | null | undefined>,
): void {
  this.itemLeaves.set(
    id,
    leaves.filter((leaf): leaf is L.Layer => Boolean(leaf)),
  );
  // The mode attaches the leaves before registering them, so they start out
  // rendered; a committed filter may then hide the whole measurement.
  this.itemVisible.set(id, true);
  this.refreshItemVisibility(id);
};

const addItemLeaves = function (
  this: MeasureManager,
  id: string,
  leaves: ReadonlyArray<L.Layer | null | undefined>,
): void {
  const extra = leaves.filter((leaf): leaf is L.Layer => Boolean(leaf));
  if (extra.length === 0) return;
  const existing = this.itemLeaves.get(id);
  if (existing) {
    for (const leaf of extra) {
      if (!existing.includes(leaf)) existing.push(leaf);
    }
  } else {
    this.itemLeaves.set(id, extra);
  }
  this.refreshItemVisibility(id);
};

const removeItemLeaves = function (
  this: MeasureManager,
  id: string,
  leaves: ReadonlyArray<L.Layer | null | undefined>,
): void {
  const current = this.itemLeaves.get(id);
  if (!current || leaves.length === 0) return;
  const gone = new Set(leaves.filter((leaf): leaf is L.Layer => Boolean(leaf)));
  if (gone.size === 0) return;
  this.itemLeaves.set(
    id,
    current.filter(leaf => !gone.has(leaf)),
  );
};

const refreshItemVisibility = function (this: MeasureManager, id: string): void {
  const measurement = this.store.all().find(entry => entry.id === id);
  if (!measurement) return;
  this.setItemVisible(id, this.itemMatchesFilter(measurement));
};

const forgetItemLayers = function (this: MeasureManager, id: string): void {
  this.itemLeaves.delete(id);
  this.itemVisible.delete(id);
};

const setItemVisible = function (
  this: MeasureManager,
  id: string,
  visible: boolean,
): void {
  this.itemVisible.set(id, visible);
  const leaves = this.itemLeaves.get(id);
  if (!leaves || leaves.length === 0) return;
  // Always replay every leaf instead of early-returning on an unchanged
  // flag: an attach path may re-add leaves after the last hide (z-order
  // sorting, a rebuilt label), and only a full replay pulls them back out.
  // Both layer calls are idempotent, so replaying an already-correct set is
  // free at this size.
  for (const leaf of leaves) {
    if (visible) this.layers.addLayer(leaf);
    else this.layers.removeLayer(leaf);
  }
};

const applyFilterVisibility = function (this: MeasureManager): void {
  this.pruneItemLeaves();
  for (const measurement of this.store.all()) {
    this.setItemVisible(measurement.id!, this.itemMatchesFilter(measurement));
  }
};

const pruneItemLeaves = function (this: MeasureManager): void {
  if (this.itemLeaves.size === 0) return;
  const live = new Set(this.store.all().map(measurement => measurement.id));
  for (const id of this.itemLeaves.keys()) {
    if (!live.has(id)) {
      this.itemLeaves.delete(id);
      this.itemVisible.delete(id);
    }
  }
};

const declaredMeasureFilter = function (this: MeasureManager): LayerFilter {
  const raw: unknown = this.config.filter;
  if (raw == null) return undefined;
  const declared = parsePersistedFilter(raw);
  if (!declared) {
    this.warnDeclaredFilter("unreadable declaration");
    return undefined;
  }
  if (declared.kind !== "enum" || declared.field !== CONST.FILTER.FIELD) {
    this.warnDeclaredFilter("the panel filters measurement types only");
    return undefined;
  }
  const unknown = declared.values.filter(value => !MEASURE_TYPES.has(value));
  if (unknown.length > 0) {
    this.warnDeclaredFilter(
      `unknown measurement type${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}`,
    );
    return undefined;
  }
  return { kind: "enum", field: CONST.FILTER.FIELD, values: [...declared.values] };
};

const warnDeclaredFilter = function (this: MeasureManager, reason: string): void {
  this.log.warn("declared filter ignored:", reason);
};

const clearFilter = function (this: MeasureManager): void {
  this.filterStore.reset(this.layerId, FILTER_SOURCE.MEASURE);
};

const requestLabelPlan = function (this: MeasureManager): void {
  this.scheduleLabelPlan();
};

const filterMethods = {
  filterDimension,
  normalizeMeasureFilter,
  itemMatchesFilter,
  filterCounts,
  filterModel,
  visibleMeasurements,
  setFilter,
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

export { filterMethods };
