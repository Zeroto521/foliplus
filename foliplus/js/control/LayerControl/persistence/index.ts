// control/LayerControl/persistence/index — the layer_doc intent domain: read/parse every persisted layer dimension at load and write them behind one debounced save.
import {
  OVERRIDE_VALUES,
  PARSE_OVERRIDE,
  parseLabel,
} from "../domain/dimensionVocabulary.js";
import type {
  LayerOverride,
  LayerPersistedRecord,
  PersistedLayerState,
} from "../type.js";
import {
  type LayerFilterState,
  flushLayerDoc,
  parseFilterState,
  parsePersistedFilter,
  queueLayerDoc,
  readLayerDoc,
} from "#core/layer/index.js";

/** The live sources a write reads. Supply only the dimensions you own -- a
 *  dimension you omit is left exactly as it stands in storage, so a caller that
 *  owns one dimension cannot wipe the rename or label state it never touched.
 *  Fold opinions live in `controlState.ts`, not in this record. */
type LiveState = {
  renamedNames?: () => Record<string, string>;
  layers?: () => Record<string, PersistedLayerState>;
  /** Set only by the filter-document writer: its layers record is the complete
   *  truth for filters, so the generic merge must not re-add stored slots. */
  filtersAuthoritative?: boolean;
};

// CONFIG is a free variable from the IIFE template wrapper (see BaseControl._template).

/** `parseRecord` is per-segment tolerant, so a stored value that does not
 *  match is left alone (the segment is treated as absent). The record itself
 *  carries no version: the layer_doc domain slot is the shape gate, and an
 *  older-generation slot is discarded by the record version before this parser
 *  sees it. Nothing migrates here. */
const emptyRecord = (): LayerPersistedRecord => ({
  renamedNames: {},
  layers: {},
});

/** A plain object -- the shape every record section is expected to hold. */
const asObject = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** Shape gate plus AST gate for one layer's stored filter slots. The model
 *  owns the slot envelope (`parseFilterState`) and resolve owns the AST
 *  schema (`parsePersistedFilter`); this control record parser is where the
 *  two meet, so a slot written by another build (or hand-edited) cannot reach
 *  the filter host as a throwing AST. A `null` tombstone is a legal explicit
 *  clear and stays; an unparsable value is dropped alone, and an empty
 *  result reads as no filter. */
const parseFilterSlots = (raw: unknown): LayerFilterState | undefined => {
  const state = parseFilterState(raw);
  if (!state) return undefined;
  const out: LayerFilterState = {};
  for (const [namespace, slot] of Object.entries(state)) {
    if (slot.value === null) {
      out[namespace] = slot;
      continue;
    }
    const value = parsePersistedFilter(slot.value);
    if (value !== undefined) out[namespace] = { value, owned: true };
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

/**
 * Coerce one entry of `layers`. Validates value and provenance together, so a
 * value with no matching override -- and an override with no value -- is
 * dropped: keeping the value would persist a choice the record itself says was
 * never made, and failing closed sends the layer back to its declared default.
 *
 * `label` is the exception to the provenance rule — it is a style
 * configuration, not an override the user "marked": there is no
 * `markOverride` for it and none is wanted. It is parsed on its own and
 * survives with an empty `overrides` array (a layer configured only for
 * labels is still a stored layer).
 */
const parseLayerState = (raw: unknown): PersistedLayerState | null => {
  const data = asObject(raw);
  if (!data) return null;
  const persistedOverridesRaw = data.overrides;
  // The provenance marker spells the same key as the value: no alias map.
  const declared = Array.isArray(persistedOverridesRaw)
    ? OVERRIDE_VALUES.filter(override => persistedOverridesRaw.includes(override))
    : [];
  const out: PersistedLayerState = { overrides: [] };
  for (const override of declared) {
    // The disk key is the provenance key; `null` means "drop this marker".
    const value = PARSE_OVERRIDE[override](data);
    if (value !== null) {
      (out as Record<LayerOverride, unknown>)[override] = value;
      out.overrides.push(override);
    }
  }
  const label = parseLabel(data.label);
  if (label) out.label = label;
  const filter = parseFilterSlots(data.filter);
  if (filter) out.filter = filter;
  return out.overrides.length > 0 || out.label || out.filter ? out : null;
};

/**
 * Coerce storage into a canonical record, dropping invalid entries rather than
 * failing closed as a whole: each section is independent, so a corrupt one must
 * not take the rest of the user's saved state down with it.
 */

const parseRecord = (raw: unknown): LayerPersistedRecord => {
  const data = asObject(raw);
  if (!data) return emptyRecord();
  const record = emptyRecord();

  for (const [id, name] of Object.entries(asObject(data.renamedNames) ?? {})) {
    if (typeof name === "string") record.renamedNames[id] = name;
  }
  for (const [id, rawState] of Object.entries(asObject(data.layers) ?? {})) {
    const state = parseLayerState(rawState);
    if (state) record.layers[id] = state;
  }
  return record;
};

/** Overwrite only the dimensions a caller scheduled; the rest are copied
 *  through from what storage already holds, so a caller that knows only the
 *  layer order cannot wipe the rename or label state it never read.
 *
 *  Segment-level only: the per-dimension rules live in DIMENSION_REGISTRY
 *  (core/layer/command/dimensionRegistry.ts), and `layers` is one nested record rather
 *  than a per-dimension merge map. LayerPersistedRecord is a literal type, so
 *  adding a top-level segment without adding it here is a compile error.
 *
 *  The label config writes through `layers[id].label`; the legacy
 *  `annotations` segment no longer exists, so it is not copied through. */
const mergeFields = (
  record: LayerPersistedRecord,
  fields: LiveState,
): LayerPersistedRecord => {
  let layers = fields.layers ? fields.layers() : record.layers;
  if (fields.layers && fields.filtersAuthoritative !== true) {
    // A visibility/name/label save rewrites the intent store's layers, which
    // do not carry filter slots. The filter runtime owns those slots on the
    // same layer record, so carry the stored filter through for every layer
    // (including a filter-only layer id that the intent store does not know).
    // The filter-document writer is the only caller allowed to clear them.
    const merged: Record<string, PersistedLayerState> = { ...layers };
    for (const [id, stored] of Object.entries(record.layers)) {
      if (stored.filter === undefined) continue;
      const next = merged[id];
      if (next === undefined) {
        // The id disappeared from the live intent/label projection (deleted,
        // dropped or its last override was reset). Only the filter slot is
        // still owned by the filter runtime; never resurrect the old visible/
        // opacity/zoom/name/label fields by copying the stored row wholesale.
        merged[id] = { overrides: [], filter: stored.filter };
      } else if (next.filter === undefined) {
        merged[id] = { ...next, filter: stored.filter };
      }
    }
    layers = merged;
  }
  return {
    renamedNames: fields.renamedNames ? fields.renamedNames() : record.renamedNames,
    layers,
  };
};

/**
 * Single entry point for LayerControl's intent persistence (the `intent`
 * domain of the one map-scoped layer_doc record).
 *
 * The domain holds every intent dimension -- names, label config, and the
 * per-layer values -- behind the shared debounced record write, so a teardown
 * flush is one call instead of a per-dimension list and adding a dimension
 * cannot silently lose its last write.
 *
 * Reads go through {@link load}, writes through {@link schedule}; both sides
 * name every dimension explicitly (parseRecord and mergeFields), so a new one
 * cannot be wired on one side and forgotten on the other. Storage key:
 * <prefix>_<mapContainerId> -- map-scoped, so multi-map pages keep their per-map
 * state separate. The key lives in const.ts so tests can assert on it without
 * importing this module.
 */
class LayerPersistence {
  /** Live sources registered so far, merged across calls and never cleared.
   *  Every write therefore re-reads every dimension ever scheduled, which is
   *  what stops one caller from writing a record the other caller's dimension
   *  is missing from — a saved value cannot regress to an older one. */
  private fields: LiveState = {};

  // ── Read ───────────────────────────────────────────────────────────

  /**
   * Load every dimension. The only read entry point, so a new dimension cannot
   * be missed on load and nothing else calls `Storage.loadRecord`.
   *
   * Nothing here is filtered against the registry. This runs from
   * `LayerController`'s constructor — before any layer is registered — and again
   * from `LayerUI.attachUI`, which loads before HeatmapControl and
   * MeasureControl register in their own constructor, so a registry filter
   * would drop their entries on the very first attach -- showing the default
   * name, re-adding a hidden layer, leaving a reordered layer at its author
   * position, or losing a label config -- and every refresh. Order and
   * label config are user intent exactly like hidden state and names;
   * the only difference is that their replay is deferred until the id
   * resolves. `LayerController.replaySavedOrder` re-applies the order when a
   * layer registers late, and `applyStyleLabelState` re-applies the config on
   * `CONTROL_ATTACHED`.
   *
   * An unknown id is therefore not evidence that a layer is gone. Stale ids are
   * pruned only by `LayerController.deleteLayer`, the one call that knows a layer
   * is gone for good: `unregisterLayer` is a generic teardown that a component's
   * empty-data pass goes through, and no read-time sweep can tell "not
   * registered yet" from "gone". Writes prune themselves through the live
   * registry, so a stored id never stops being written back.
   */
  load(): LayerPersistedRecord {
    // The intent domain of the one map record; the record version is the shape
    // gate (an older record never reaches this parser) and parseRecord owns
    // every per-field fallback, so an invalid sub-object reads as its default.
    return parseRecord(readLayerDoc(map)?.intent);
  }

  // ── Write ──────────────────────────────────────────────────────────

  /**
   * Persist the given dimensions on the one shared debounce timer. The write
   * rebuilds the whole record at flush time, reading each registered source
   * lazily so a drag / toggleAll / rename batch coalesces into a single write of
   * the final state rather than a write per step.
   *
   * The write overlay is applied on top of what storage already holds, so the
   * caller only needs to supply the dimensions it touched — a caller that only
   * knows the layer order cannot wipe the rename or label state it never
   * read. A dimension never scheduled in this session is copied through as-is.
   */
  schedule(fields: LiveState): void {
    Object.assign(this.fields, fields);
    if (fields.layers && fields.filtersAuthoritative === undefined) {
      this.fields.filtersAuthoritative = false;
    }
    // One shared debounce for the whole record; the live dimensions are read
    // at flush time, so a batch collapses to its final state.
    queueLayerDoc(map, {
      intent: () => mergeFields(this.load(), this.fields),
    });
  }

  /**
   * Write the pending record. Teardown calls this before the timer is cleared --
   * the write is debounced at 100ms, wide enough for the control to be removed
   * before the timer fires, so flush must come first or the last toggle,
   * reorder, or rename is dropped.
   */
  flushAll() {
    flushLayerDoc(map);
  }

  destroy() {
    // The timer lives in the shared record writer; flushing is enough here
    // (the ui domain flushes after this step in the teardown order).
    this.flushAll();
  }
}

export { LayerPersistence };
