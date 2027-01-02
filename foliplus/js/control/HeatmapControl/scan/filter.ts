// control/HeatmapControl/scan/filter — arrow functions that take the manager as their first argument.
import type { HeatmapManager } from "../manager/index.js";
import {
  FILTER_HOST_CONTRACT_VERSION,
  FILTER_KIND,
  FILTER_SOURCE,
  LAYER_COMMAND,
  type LayerFilter,
  commitFilterFrame,
  disposeFilterFrame,
  flushFilterFrame,
  isBuiltinFilterSource,
  normalizeFilter,
  pickFilterField,
  queueFilterFrame,
} from "#core/layer/index.js";
import { createLogger } from "#platform/log.js";

// HeatmapManager's prototype methods delegate to them, so instance spies stay interceptable.

/** Register the shared host under a source's (layerId, name) key. A
 *  source is only ever written while selected (the panel edits the
 *  selected row), so the one host object — whose normalize/apply read the
 *  current selection at call time — is correct for every source it is
 *  registered under. Idempotent: re-selecting a source re-registers the
 *  same host (a no-op after the first call). */
const ensureFilterHost = (m: HeatmapManager, sourceId: string) => {
  // A heatmap source id is caller-supplied (a layer id). The built-in filter
  // slots own the bare names "generic"/"measure", so a source with one of
  // those ids would silently read and write the built-in persisted slot.
  // Refuse loudly instead of sharing it.
  if (isBuiltinFilterSource(sourceId)) {
    // The component's own CONFIG owns the diagnostic name; the manager's
    // narrowed config is the per-instance source of it.
    const log = createLogger(m.config.name);
    throw new Error(
      log.msg(
        `filter source "${sourceId}" is reserved (built-in slots: ${Object.values(FILTER_SOURCE).join(", ")})`,
      ),
    );
  }
  const previous = m.filterHostDisposers.get(sourceId);
  if (previous) previous();
  const dispose = m.layerApi.registerFilterHost({
    layerId: m.layerId,
    source: sourceId,
    host: m.filterHost,
    contractVersion: FILTER_HOST_CONTRACT_VERSION,
  });
  m.filterHostDisposers.set(sourceId, dispose);
};

// --- Filter capability ---
//
// This manager owns the filter: the LayerControl panel reads
// `getFilterModel` and writes `setFilter` through the registry
// capabilities; there is no second write path and no second copy of
// the state (the old runtime-store + payload + manager-map trio is
// gone). LAYER_FILTER_CHANGED is a notification published after the
// local state and render have settled.

/** Follow an aggregation-field change: a stored filter belongs to the field
 *  it was written for, so a different effective field drops it. The caller
 *  repaints and publishes LAYER_FILTER_CHANGED (the panel re-reads the model,
 *  which is now a different shape, and rebuilds its rail/extent). */
const syncFilterField = (m: HeatmapManager) => {
  const sourceId = m.selectedLayerId;
  if (!sourceId) return;
  m.ensureFilterHost(sourceId);
  // A filter whose field no longer matches the effective field is dropped
  // (the field list changed under it). The host's revalidate callback owns
  // the transform; filterRevalidate commits the drop without applying — the
  // caller repaints and publishes LAYER_FILTER_CHANGED.
  const result = m.layerApi.dispatch({
    kind: LAYER_COMMAND.FILTER_REVALIDATE,
    id: m.layerId,
    source: sourceId,
  });
  const isChanged = result.ok && result.isChanged === true;
  if (!isChanged) return;
  m.cache.agg = null;
  m.saveConfig();
};

/** The filter panel's view of this row's filter state, computed from
 *  this manager's own state — the single read path. Returns null when
 *  the row has no filterable data (no source selected, or no numeric
 *  field on the snapshot). */
const getFilterModel = (m: HeatmapManager) => {
  const sourceId = m.selectedLayerId;
  if (!sourceId) return null;
  m.getSelectedPoints(); // ensures cache.snapshot is built for this source
  const snapshot = m.cache.snapshot;
  if (!snapshot || snapshot.numericFields.length === 0) return null;
  // The store is the single read path: dimensions (the range rail bound to
  // the aggregation field), the committed filter (the per-source value,
  // falling back to the declaration when the user never took the slot),
  // and kept/total in the heatmap's own unit (hex cells, not source
  // points: a filter that drops points inside a cell keeps the cell; the
  // bins cache is the unfiltered cell set, the drawn features are what the
  // committed filter kept).
  m.ensureFilterHost(sourceId);
  return m.layerApi.getFilterModel(m.layerId, sourceId);
};

/** Write path for the filter panel. Validates the incoming atom against
 *  the current snapshot (unknown field or non-atom → no filter; range
 *  clamped into the field's extent; a range equal to the full extent
 *  means "no filter" — a full-range atom would still exclude points
 *  missing the field, which is not what dragging back to the ends
 *  means). No-op when the validated filter equals the stored one.
 *  Re-renders from the bins cache (zero h3 calls) and publishes
 *  LAYER_FILTER_CHANGED once the render has settled.
 *
 *  The render's terminal count signal and the filter notification are
 *  fan out through one SettledOperation: a throwing count consumer is
 *  raised only after the filter notification has reached its observers,
 *  so a broken subscriber cannot leave the UI reading an old model. */
const setFilter = (m: HeatmapManager, filter: LayerFilter | undefined) => {
  m.flushFilterFrame();
  if (m.selectedLayerId) commitFilter(m, m.selectedLayerId, filter);
};

/** The committed half of setFilter. Only the capability write path is
 *  coalesced: the public setFilter and the flush both commit synchronously,
 *  so a caller reading the model on return still sees its own write. */
const commitFilter = (
  m: HeatmapManager,
  sourceId: string,
  filter: LayerFilter | undefined,
) => {
  // The store is the single write path: it normalizes (the snapshot is the
  // validation baseline — build it here, cached after the first call so the
  // steady path is free), compares, commits, and runs the render-coupled
  // publish tail (SettledOperation → renderHexagons → LAYER_FILTER_CHANGED →
  // throwIfFailed) through the host's apply. The public command's `changed`
  // flag tells whether the write was applied; this helper returns void and
  // callers read the committed state through getFilterValue/getFilterSlot.
  m.ensureFilterHost(sourceId);
  // Panel Reset deletes the source's intent (the declaration seeds again);
  // a value takes the slot. The store's apply tail owns render + notification,
  // so this control reads nothing back from the dispatch answer.
  commitFilterFrame(m, sourceId, filter);
};

/** Queue a panel-originated write. The key is the source at WRITE time: a
 *  source switch between two slider writes keeps both pending slots apart,
 *  and the flush applies each source exactly once with its own last value. */
const queueFilter = (m: HeatmapManager, filter: LayerFilter | undefined) => {
  const sourceId = m.selectedLayerId;
  if (!sourceId) return;
  queueFilterFrame(m, sourceId, filter);
};

/** One warning per declared-filter problem: the seed runs again on every
 *  rebuild of the first open, and a per-rebuild warn would flood. */
const warnDeclaredFilter = (m: HeatmapManager, reason: string) => {
  const key = `filter:${reason}`;
  if (m.state.declarationWarned.has(key)) return;
  m.state.declarationWarned.add(key);
  m.log.warn("declared filter ignored:", reason);
};

/** The literals a declared atom compares against that fall outside the field
 *  extent. The range form is tested by intersection — a band that only partly
 *  overlaps the extent is clamped into it by the normalizer below — while the
 *  scalar and set forms name exact values, so a literal the data never holds
 *  is a declaration written against other data: an out-of-extent `eq` or `in`
 *  keeps zero points and would hide the whole layer. One list feeds both the
 *  guard and its report.
 *
 *  The declaration reader (parsePersistedFilter) has already canonicalized the
 *  AST: a between atom carries exactly `range`, an in atom exactly `values`,
 *  and an eq/ne atom exactly `value`, so the literal field the op reads is
 *  always present. Dispatching on that normalized shape keeps the helper on
 *  the public filter surface — the op vocabulary is internal to the layer
 *  engine and is not part of the contract a control may import. */
const declaredLiteralsOutside = (
  declared: Extract<LayerFilter, { readonly kind: typeof FILTER_KIND.ATOM }>,
  bounds: readonly [number, number],
): number[] => {
  const [lo0, hi0] = bounds;
  const isOutside = (value: number): boolean => value < lo0 || value > hi0;
  if (declared.range) {
    const [lo, hi] = declared.range;
    return hi < lo0 || lo > hi0 ? [lo, hi] : [];
  }
  if (declared.values) {
    return declared.values.filter(isOutside);
  }
  // eq / ne: one scalar literal.
  const value = declared.value!;
  return isOutside(value) ? [value] : [];
};

/** Seed the Python-declared filter as the starting condition.
 *
 *  Called from the layer-list build once the source is settled and before
 *  the first render. Two gates keep it from overriding the user: a persisted
 *  record that already owns the filter slot (including a record that says
 *  "cleared"), and a restored per-source filter. The factory Reset drops
 *  the ownership, so the declaration returns with the rest of the declared
 *  defaults.
 *
 *  Validation is the runtime's, not the declaration's: the AST was parsed by
 *  the same tolerant reader a stored record uses, then it is clamped to the
 *  snapshot and bound to the dimension the panel can actually edit. A
 *  declaration the panel cannot represent (an enum atom, a field the
 *  dimension does not carry, no numeric extent) is reported once and
 *  ignored — never turned into a filter that hides the layer.
 *
 *  Declaration-only seeding (no ownership): the declaration is a
 *  construction-time constant captured via setDeclaration — never
 *  written to persistence, never touched. Only a user write (setFilter)
 *  takes the slot and persists; the store keeps the user's owned value
 *  under its own key, and a declaration never survives a reload as a
 *  filter. A declaration-only slot seeds fresh each load. */
const seedDeclaredFilter = (m: HeatmapManager) => {
  const sourceId = m.selectedLayerId;
  if (!sourceId) return;
  m.ensureFilterHost(sourceId);
  // A slot the user owns (a persisted record that says "cleared" or a
  // committed value) keeps the user out; a restored per-source filter
  // (intentOwned) also wins. Only an un-owned slot takes the declaration.
  const slot = m.layerApi.getFilterSlot(m.layerId, sourceId);
  if (slot?.intentOwned) return;
  if (slot?.value !== undefined) return;
  if (!m.state.declaredFilter) {
    if (m.state.isDeclaredFilterInvalid) {
      m.warnDeclaredFilter("unreadable declaration");
    }
    return;
  }
  m.getSelectedPoints();
  const snapshot = m.cache.snapshot;
  // An empty (or not-yet-built) snapshot is a *timing* state, not a data
  // defect: the seed runs from the panel build, which can precede the
  // source's first paint, and getSelectedPoints rebuilds the snapshot only
  // when the source id changed — a cache cleared by a content change can
  // still be null here. Nothing below can be judged without data: the field
  // binding would compare against an empty field list and the extent against
  // a missing range. Stay quiet (debug only) and let the next rebuild retry;
  // a report now would blame the author's declaration for an empty read and,
  // being remembered in state.declarationWarned, would silence the real problem
  // once the data lands.
  if (!snapshot || snapshot.points.length === 0) {
    m.log.debug("declared filter: the source snapshot is not populated yet");
    return;
  }
  const field = pickFilterField(snapshot, m.effectiveField());
  const declared = m.state.declaredFilter;
  if (declared.kind !== FILTER_KIND.ATOM) {
    // The panel's only dimension is a numeric range; a declared enum/logical
    // node has no numeric row yet (only the atom range shape is supported).
    m.warnDeclaredFilter("the panel filters a numeric range only");
    return;
  }
  if (declared.field !== field) {
    m.warnDeclaredFilter(`bound to "${declared.field}", the panel filters "${field}"`);
    return;
  }
  // The panel needs a numeric extent to render a range on: the source has
  // points but this field carries no value on any of them, so there is no
  // row to show the declaration in — a data problem worth reporting. A
  // declaration that spans the whole extent is different — the runtime reads
  // that as "no filter" (a full-range atom would still exclude points
  // missing the field), so it is a legal no-op, not a defect.
  const bounds = snapshot.ranges[field];
  if (!bounds) {
    m.warnDeclaredFilter(`"${field}" has no usable extent`);
    return;
  }
  // A literal the data never holds cannot keep a point (a band that misses the
  // extent, an out-of-extent eq/in) and would silently hide the layer. Report
  // it once and start unfiltered — "declared" must never mean "filtered to
  // empty".
  const outside = declaredLiteralsOutside(declared, bounds);
  if (outside.length > 0) {
    m.warnDeclaredFilter(
      `[${outside.join(", ")}] is outside "${field}"'s extent [${bounds[0]}, ${bounds[1]}]`,
    );
    return;
  }
  const next = normalizeFilter(declared, snapshot);
  // Undefined here means the declaration covers the whole extent: the same
  // state as "no filter", so declare nothing and stay quiet.
  if (!next) return;
  m.layerApi.setFilterDeclaration(m.layerId, sourceId, next);
};

/** Align the stored filter for the selected source with the freshly
 *  built snapshot — the shared tail of every content/identity change
 *  (source switch, feature add/remove, data update). Clamps a between
 *  range into the field's current extent and drops the filter when its
 *  field disappeared. Returns true when the stored filter changed, so
 *  the render tail can publish the notification. */
const revalidateFilter = (m: HeatmapManager) => {
  const sourceId = m.selectedLayerId;
  const snapshot = m.cache.snapshot;
  if (!sourceId || !snapshot) return false;
  m.ensureFilterHost(sourceId);
  // The store aligns the current committed-or-declared value against the
  // fresh snapshot (clamp a between range into the current extent, drop a
  // filter whose field disappeared) without applying or publishing — the
  // render tail owns the repaint and the notification.
  const result = m.layerApi.dispatch({
    kind: LAYER_COMMAND.FILTER_REVALIDATE,
    id: m.layerId,
    source: sourceId,
  });
  const isChanged = result.ok && result.isChanged === true;
  if (!isChanged) return false;
  m.cache.agg = null;
  m.saveConfig();
  return true;
};

/** Dispose of every host this manager registered on teardown. The store is
 *  map-level and outlives the control, so the only thing to drop here is the
 *  host entry — the persisted filters stay for a fresh control to read. */
const unregisterFilterHosts = (m: HeatmapManager) => {
  for (const dispose of m.filterHostDisposers.values()) dispose();
  m.filterHostDisposers.clear();
};

const FILTER_METHODS = {
  ensureFilterHost,
  unregisterFilterHosts,
  syncFilterField,
  getFilterModel,
  setFilter,
  queueFilter,
  flushFilterFrame,
  disposeFilterFrame,
  warnDeclaredFilter,
  seedDeclaredFilter,
  revalidateFilter,
};

export { FILTER_METHODS, commitFilter };
