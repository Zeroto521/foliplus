// control/LayerControl/persistence — one versioned record per map: read/parse every persisted layer dimension at load and write them behind one debounced save.
import * as CONST from "./const.js";
import {
  LEGACY_FILL_MODE_KEY,
  OVERRIDE_VALUES,
  PARSE_OVERRIDE,
  parseLabelConfig,
} from "./domain/dimensionVocabulary.js";
import type {
  LayerOverride,
  LayerPersistedRecord,
  PersistedLayerState,
} from "./type.js";
import { type Debounced, debounce } from "#platform/debounce.js";
import * as Storage from "#platform/storage.js";

/** The live sources a write reads. Supply only the dimensions you own -- a
 *  dimension you omit is left exactly as it stands in storage, so a caller that
 *  owns one dimension cannot wipe the rename or label state it never touched.
 *  Fold opinions live in `controlState.ts`, not in this record. */
type LiveState = {
  renamedNames?: () => Record<string, string>;
  layers?: () => Record<string, PersistedLayerState>;
};

// CONFIG is a free variable from the IIFE template wrapper (see BaseControl._template).

/** Compatibility version of the persisted record: bumped only when the stored
 *  shape needs migrating, or when an old record would otherwise read with a
 *  different meaning. Adding an optional field whose absence keeps the old
 *  behavior does not bump it — `fillValue` / `fillMode` keep this at 3, an old
 *  record still reads as solid, and a value record without a mode reads as value
 *  through the compatibility branch. So does a rename-free internal refactor
 *  or a UI-only change.
 *
 *  `parseRecord` is per-segment tolerant, so a stored value that does not
 *  match is left alone (the segment is treated as absent); every write stamps
 *  `RECORD_VERSION`, which is what brings the record up to date. Presence,
 *  not value, is the compatibility marker — a record without a `version` is
 *  read as-is and re-stamped on the next write.
 *
 *  No reader dispatches on the number: nothing migrates on load, so a bump is
 *  not a migration by itself. When a bump is genuinely needed — a field an old
 *  record cannot be safely derived for, a rename or move, a changed default
 *  meaning — ship the old-version read path, an unknown-future-version policy,
 *  and round-trip tests with it.
 *
 *  2 → 3: the label config moved into `layers[id].label` (a style
 *  dimension of the layer, not a parallel segment). There is deliberately no
 *  compatibility read: the legacy top-level `annotations` segment is
 *  dropped, not read (no compatibility migration), so a v2 record still loads
 *  but its label config is discarded, and the next write stamps v3.
 *
 *  3 → 4: `foldedGroups` was renamed to `foldedRoles`. There is deliberately
 *  no compatibility read: the field rename is a breaking change accepted for
 *  this release, so an old v3 record still loads but its fold state is
 *  dropped, and the next write stamps v4.
 *
 *  4 → 5: `layers[id].annotation` was renamed to `layers[id].label` (the label
 *  config's on-wire key). There is deliberately no compatibility read: the
 *  field rename is a breaking change accepted for this release, so an old v4
 *  record still loads but its label config is dropped, and the next write
 *  stamps v5.
 *
 *  5 → 6: `foldedRoles` changed from a Set-shaped array (folded keys only)
 *  to a Record<role, boolean>, and `foldedFolders` landed as a
 *  Record<key, boolean> — both per-item user opinions, both directions, so an
 *  explicit EXPAND over an author default fold is distinguishable from "never
 *  touched". There is deliberately no compatibility read: the shape change is
 *  a breaking change accepted for this release, so an old v5 record still
 *  loads but its fold state is dropped (read as `{}`), and the next write
 *  stamps v6. */
const RECORD_VERSION = 6;

const emptyRecord = (): LayerPersistedRecord => ({
  version: RECORD_VERSION,
  renamedNames: {},
  layers: {},
});

/** A plain object -- the shape every record section is expected to hold. */
const asObject = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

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
  // One-way key migration: an old record's provenance marker spells the old
  // key ("fillMode"); the vocabulary now spells it "fillStyleMode", so the
  // marker is re-mapped before the declared-override filter (marker follows
  // key). The migration is version-agnostic — it applies whenever the old
  // marker is present, old version or not.
  const declared = Array.isArray(persistedOverridesRaw)
    ? OVERRIDE_VALUES.filter(override =>
        persistedOverridesRaw
          .map((m: unknown) => (m === LEGACY_FILL_MODE_KEY ? "fillStyleMode" : m))
          .includes(override),
      )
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
  const label = parseLabelConfig(data.label);
  if (label) out.label = label;
  return out.overrides.length > 0 || out.label ? out : null;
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

  if (typeof data.version === "number" && data.version === RECORD_VERSION) {
    record.version = data.version;
  }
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
  return {
    version: RECORD_VERSION,
    renamedNames: fields.renamedNames ? fields.renamedNames() : record.renamedNames,
    layers: fields.layers ? fields.layers() : record.layers,
  };
};

/**
 * Single entry point for all LayerControl persistence (localStorage).
 *
 * One record per map container holds every dimension -- order, fold, names,
 * label config, and the per-layer intent -- behind a single debounced
 * write, so a teardown flush is one call instead of a per-dimension list and
 * adding a dimension cannot silently lose its last write.
 *
 * Reads go through {@link load}, writes through {@link schedule}; both sides
 * name every dimension explicitly (parseRecord and mergeFields), so a new one
 * cannot be wired on one side and forgotten on the other. Storage key:
 * <prefix>_<mapContainerId> -- map-scoped, so multi-map pages keep their per-map
 * state separate. The key lives in const.ts so tests can assert on it without
 * importing this module.
 */
class LayerPersistence {
  private readonly persistName: string;

  private timer: Debounced | undefined;
  /** Live sources registered so far, merged across calls and never cleared.
   *  Every write therefore re-reads every dimension ever scheduled, which is
   *  what stops one caller from writing a record the other caller's dimension
   *  is missing from — a saved value cannot regress to an older one. */
  private fields: LiveState = {};

  constructor() {
    this.persistName = CONFIG.name;
  }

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
    // One versioned read: the envelope is current, and a flat record (the
    // pre-envelope shape, its own `version` field) goes through parseRecord,
    // which owns the per-version field handling.
    return (
      Storage.loadVersionedObject<LayerPersistedRecord>(CONST.STORAGE.KEY, {
        version: RECORD_VERSION,
        migrate: raw => parseRecord(raw),
        name: this.persistName,
      }) ?? emptyRecord()
    );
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
    this.timer ??= debounce(() => {
      const record = this.load();
      Storage.saveVersionedObject(CONST.STORAGE.KEY, {
        version: RECORD_VERSION,
        data: mergeFields(record, this.fields),
        name: this.persistName,
      });
    }, CONST.SAVE_DEBOUNCE_MS);
    this.timer();
  }

  /**
   * Write the pending record. Teardown calls this before the timer is cleared --
   * the write is debounced at 100ms, wide enough for the control to be removed
   * before the timer fires, so flush must come first or the last toggle,
   * reorder, or rename is dropped.
   */
  flushAll() {
    this.timer?.flush();
  }

  destroy() {
    // Flush first: cancel() clears the timer and would make a later flush a
    // no-op, so the write is never order-dependent on the caller.
    this.flushAll();
    this.timer?.cancel();
    this.timer = undefined;
  }
}

export { LayerPersistence, RECORD_VERSION };
