// control/LayerControl/persistence/index — the panel projection over the layer_doc intent domain: parse every persisted layer dimension at load and patch a live panel change into it.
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
  DIM,
  INTENT_FIELD,
  type IntentField,
  type LayerIntentDoc,
  type LayerIntentEntry,
  layerIntentDomainDispose,
  layerIntentDomainOf,
} from "#core/layer/index.js";
import { type LayerPath, createDomainAdapter } from "#core/persistence/index.js";

/** The live sources a write reads. Supply only the dimensions you own -- a
 *  dimension you omit is left exactly as it stands in storage, so a caller that
 *  owns one dimension cannot wipe the rename or label state it never touched.
 *  Fold opinions live in `./controlState.ts`, not in this record. */
type LiveState = {
  renamedNames?: () => Record<string, string>;
  layers?: () => Record<string, PersistedLayerState>;
};

// CONFIG is a free variable from the IIFE template wrapper (see BaseControl._template).

/** `parseRecord` is per-segment tolerant, so a stored value that does not
 *  match is left alone (the segment is treated as absent). The record itself
 *  carries no version: the layer_doc domain slot is the shape gate, and an
 *  older-generation slot is discarded by the record version before this parser
 *  sees it. Nothing migrates here. */
const emptyRecord = (): LayerPersistedRecord => ({
  [INTENT_FIELD.RENAMED_NAMES]: {},
  [INTENT_FIELD.LAYERS]: {},
});

/** The stored provenance array's key: it is also the key of each override value
 *  (the marker spells the same key as the value, no alias map). */
const OVERRIDES_KEY = "overrides" as const;

/** Every per-layer dimension this owner writes: the override values, their
 *  provenance array and the label seed. `filter` is absent on purpose: the
 *  filter runtime owns that slot on the same entry, and one path has one owner.
 *  Any other key on an entry belongs to another owner and is never declared. */
const CONTROL_LAYER_KEYS: readonly string[] = [
  OVERRIDES_KEY,
  DIM.LABEL,
  ...OVERRIDE_VALUES,
];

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
const parseLayerState = (entry: LayerIntentEntry): PersistedLayerState | null => {
  const persistedOverridesRaw = entry[OVERRIDES_KEY];
  // The provenance marker spells the same key as the value: no alias map.
  const declared = Array.isArray(persistedOverridesRaw)
    ? OVERRIDE_VALUES.filter(override => persistedOverridesRaw.includes(override))
    : [];
  const out: PersistedLayerState = { [OVERRIDES_KEY]: [] };
  for (const override of declared) {
    // The disk key is the provenance key; `null` means "drop this marker".
    const value = PARSE_OVERRIDE[override](entry);
    if (value !== null) {
      (out as Record<LayerOverride, unknown>)[override] = value;
      out[OVERRIDES_KEY].push(override);
    }
  }
  const label = parseLabel(entry[DIM.LABEL]);
  if (label) out[DIM.LABEL] = label;
  // The intent codec already applied the filter shape and AST gate.
  const filter = entry[INTENT_FIELD.FILTER];
  if (filter) out[INTENT_FIELD.FILTER] = filter;
  return out[OVERRIDES_KEY].length > 0 || out[DIM.LABEL] || out[INTENT_FIELD.FILTER]
    ? out
    : null;
};

/**
 * Coerce storage into a canonical record, dropping invalid entries rather than
 * failing closed as a whole: each section is independent, so a corrupt one must
 * not take the rest of the user's saved state down with it.
 */

const parseRecord = (doc: LayerIntentDoc | undefined): LayerPersistedRecord => {
  const record = emptyRecord();
  if (!doc) return record;

  record[INTENT_FIELD.RENAMED_NAMES satisfies IntentField] = {
    ...doc[INTENT_FIELD.RENAMED_NAMES],
  };
  for (const [id, entry] of Object.entries(doc[INTENT_FIELD.LAYERS] ?? {})) {
    const state = parseLayerState(entry);
    if (state) record.layers[id] = state;
  }
  return record;
};

/** Every path one scheduled write may touch: the rename segment when it was
 *  scheduled, and one path per layer dimension that exists in the live
 *  projection or in the current document (a dimension that disappeared from
 *  the projection must be deleted, not left behind). A layer entry that only
 *  carries another owner's dimensions declares nothing here. */
const livePathsOf = (
  doc: LayerIntentDoc | undefined,
  fields: LiveState,
): LayerPath[] => {
  const paths: LayerPath[] = [];
  if (fields.renamedNames) paths.push([INTENT_FIELD.RENAMED_NAMES]);
  if (!fields.layers) return paths;
  const live = fields.layers();
  const stored = doc?.[INTENT_FIELD.LAYERS] ?? {};
  for (const id of new Set([...Object.keys(stored), ...Object.keys(live)])) {
    const state = live[id] as Record<string, unknown> | undefined;
    const entry = (stored[id] ?? {}) as Record<string, unknown>;
    for (const key of CONTROL_LAYER_KEYS) {
      const liveHas =
        state !== undefined && (key === OVERRIDES_KEY || state[key] !== undefined);
      if (liveHas || entry[key] !== undefined) {
        paths.push([INTENT_FIELD.LAYERS, id, key]);
      }
    }
  }
  return paths;
};

/** Apply exactly the scheduled dimensions to the current document. Every
 *  declared path is written explicitly, `undefined` included: the kernel reads
 *  an explicit `undefined` as the delete and prunes the emptied entry, while a
 *  path the live projection dropped must not keep its old value. Paths this
 *  owner did not declare keep whatever another owner stored there.
 *
 *  The getters run at flush time, so a drag / toggleAll / rename batch writes
 *  the final state once. */
const applyLiveFields = (
  doc: LayerIntentDoc,
  fields: LiveState,
  paths: readonly LayerPath[],
): LayerIntentDoc => {
  const next: LayerIntentDoc = { ...doc };
  if (fields.renamedNames) {
    next[INTENT_FIELD.RENAMED_NAMES] = fields.renamedNames();
  }
  if (!fields.layers) return next;
  const live = fields.layers();
  const layers: Record<string, LayerIntentEntry> = {
    ...(doc[INTENT_FIELD.LAYERS] ?? {}),
  };
  for (const path of paths) {
    if (path[0] !== INTENT_FIELD.LAYERS) continue;
    const id = path[1]!;
    const key = path[2]!;
    const state = live[id] as Record<string, unknown> | undefined;
    const entry = { ...(layers[id] ?? {}) } as Record<string, unknown>;
    entry[key] = state?.[key];
    layers[id] = entry as LayerIntentEntry;
  }
  next[INTENT_FIELD.LAYERS] = layers;
  return next;
};

/**
 * Single entry point for LayerControl's intent persistence (the `intent`
 * domain of the one map-scoped layer_doc record).
 *
 * This is the panel-projection adapter of that domain, not its owner: it only
 * projects a stored slice into panel shape ({@link load}) and patches a live
 * panel change into it ({@link schedule}). Storage, the write queue,
 * debounce, flush, retry and transactions all belong to `core/persistence`;
 * teardown flushes go straight to `flushLayerDoc(map)`.
 *
 * Reads go through {@link load}, writes through {@link schedule}; both sides
 * name every dimension explicitly (parseRecord and the path table), so a new
 * one cannot be wired on one side and forgotten on the other. Storage key:
 * <prefix>_<mapContainerId> -- map-scoped, so multi-map pages keep their per-map
 * state separate. The key lives in const.ts so tests can assert on it without
 * importing this module.
 */
class LayerPersistence {
  /** One projection adapter: this instance is one logical writer of the intent
   *  domain and owns only the layer dimensions its path table declares. */
  private readonly adapter = createDomainAdapter<
    LayerIntentDoc,
    LayerPersistedRecord,
    LiveState
  >({
    domainOf: writerTag => layerIntentDomainOf(map, writerTag),
    dispose: writerTag => layerIntentDomainDispose(map, writerTag),
    read: parseRecord,
    plan: (fields, doc) => {
      const paths = livePathsOf(doc, fields);
      if (paths.length === 0) return null;
      return {
        paths,
        reduce: record => applyLiveFields(record ?? {}, fields, paths),
      };
    },
  });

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
   * resolves. `LayerController.reapplyCurrentDoc` re-applies the order when a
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
    return this.adapter.load();
  }

  // ── Write ──────────────────────────────────────────────────────────

  /**
   * Patch the given dimensions into the intent domain on the one shared
   * debounce timer. Only the paths this call declares are written: a layer
   * dimension or rename segment the caller did not supply keeps whatever the
   * authority already holds (another owner's fields included), and the write
   * never re-projects the whole record.
   *
   * The path list is derived from the current slice plus the live projection;
   * the reducer reads the live sources when the kernel applies it at flush
   * time, so a drag / toggleAll / rename batch coalesces into a single write
   * of the final state rather than a write per step. A declared path whose
   * live value is gone is written as an explicit delete.
   */
  schedule(fields: LiveState): void {
    this.adapter.schedule(fields);
  }

  /** Release this projection's intent-domain handle at teardown. Paths this
   *  writer owned become claimable again; the slice stays as opaque raw once
   *  the last writer releases it, so a remount on the same map parses it. */
  dispose(): void {
    this.adapter.dispose();
  }
}

export { LayerPersistence };
