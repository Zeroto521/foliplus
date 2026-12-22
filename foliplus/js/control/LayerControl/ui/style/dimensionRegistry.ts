// control/LayerControl/ui/style/dimensionRegistry - the per-map descriptor
// store plus the pure helpers every dimension shares.
//
// The registry is a module-level Map. BaseControl renders each control
// instance as a fresh IIFE around the bundled JS, so every map eval gets its
// own copy of this module - the registry is per-map-instance, not a process
// singleton. Descriptors must be pure shape ("this layer supports opacity");
// never attach map-level state in the descriptor's closure. A dimension that
// needs per-map state belongs on the UI object, not here.
//
// Duplicate registration throws: two components shipping the same key
// alongside our built-in is a bug that must fail loudly, not silently
// overwrite. This registry is currently an internal surface only - the
// public extensibility API (a `registerDimension` re-exported from
// `LayerControl/index.ts`) is deferred.
//
// Registration is driven by ./dimensions.ts (one table, core-table order);
// this module only defines the store and the per-descriptor normalisation.
import { getIntent } from "../intent.js";
import { saveState } from "../state.js";
import type { LayerUI } from "../surface.js";
import {
  type IntentKey,
  type LayerIntent,
  type LayerOverride,
  STYLE_PROVENANCE,
  dimensionOfIntentKey,
} from "#core/layer/index.js";
import { createLogger } from "#platform/log.js";
import { intentKeysOf } from "#control/LayerControl/domain/dimensionVocabulary.js";
import { writeIntent } from "#control/LayerControl/domain/intentWrite.js";
import type {
  DimensionValueSource,
  LayerDimension,
} from "#control/LayerControl/type.js";

const registry: Map<string, LayerDimension<any>> = new Map();

/** Report one registry contract failure through the component prefix.
 *  The logger is created per failure, never on the success path:
 *  dimensionRegistration registers the whole table at import time. */
const fail = (message: string): never => {
  throw new Error(createLogger(CONFIG.name).msg(message));
};

/** Normalise one descriptor without registering it: intent keys are a domain
 *  fact of the core table, never a descriptor literal (a hand-written list
 *  that disagrees is a second source and fails loudly instead of drifting),
 *  and a style-value dimension that owns intent keys gets the single
 *  three-state `valueSource` (gate rejects -> "none"; any owned key user-set
 *  -> "intent"; else "author"). A dimension whose provenance semantics differ
 *  (none today) overrides the slot. The returned descriptor is the one the
 *  owning module exports, so the registry and the module constant are the
 *  same object (identity is pinned by registry.test.ts). */
const defineDimension = <D>(d: LayerDimension<D>): LayerDimension<D> => {
  const intentKeys = intentKeysOf(d.key);
  const base = { ...d, intentKeys };
  return intentKeys.length > 0 && !base.valueSource
    ? {
        ...base,
        valueSource: (ui: LayerUI, layerId: string): DimensionValueSource => {
          if (!base.gate(ui, layerId)) return STYLE_PROVENANCE.NONE;
          // Every owned key is a provenance-marked override (the style dims
          // that install this default all stamp LayerOverride keys); the type
          // is IntentKey[] because PaintDimension.intentKeys is that wide, but
          // name/label (non-overrides) never reach here.
          return intentKeys.some(key =>
            ui.intentStore.isIntentSet(layerId, key as LayerOverride),
          )
            ? STYLE_PROVENANCE.INTENT
            : STYLE_PROVENANCE.AUTHOR;
        },
      }
    : base;
};

/** Store one defined descriptor. Throws on a duplicate key - a registry that
 *  silently overwrites is a bug that only surfaces once a user's saved state
 *  no longer round-trips. */
const registerDimension = <D>(d: LayerDimension<D>): LayerDimension<D> => {
  if (registry.has(d.key)) {
    fail(`dimension "${d.key}" already registered`);
  }
  // Intent keys are a domain fact of the core table, never a descriptor
  // literal: a hand-written list that disagrees is a second source and fails
  // loudly instead of drifting.
  const intentKeys = intentKeysOf(d.key);
  if (d.intentKeys && [...d.intentKeys].join() !== intentKeys.join()) {
    fail(`dimension "${d.key}" intentKeys must be derived from DIMENSION_REGISTRY`);
  }
  registry.set(d.key, d);
  return d;
};

/** Fetch a dimension descriptor by key. `undefined` for unregistered keys -
 *  the panel treats that as "this dimension does not apply" rather than
 *  erroring, matching the honest-degradation rule for unknown dimensions. */
const getDimension = <D = unknown>(key: string): LayerDimension<D> | undefined =>
  registry.get(key) as LayerDimension<D> | undefined;

/** Every registered descriptor, in registration order (the core-table order
 *  dimensions.ts registers in). */
const listDimensions = (): readonly LayerDimension<any>[] => [...registry.values()];

/** The one intent > declared resolver. A stored user value wins; otherwise the
 *  owning dimension's declared reader supplies the author default. Consumers
 *  call this instead of merging the stored intent with the declared default by
 *  hand, so the precedence and the key -> dimension -> reader route exist once. */
const resolveIntent = <K extends IntentKey>(
  ui: LayerUI,
  layerId: string,
  key: K,
): LayerIntent[K] | undefined => {
  const intent = getIntent(ui, layerId, key);
  if (intent !== undefined) return intent;
  const dimKey = dimensionOfIntentKey(key);
  if (dimKey === undefined) return undefined;
  return getDimension(dimKey)?.fallback?.(ui, layerId, key) as
    LayerIntent[K] | undefined;
};

/** Cohesive LayerIntentStore writes for a descriptor `write` patch. `writes`
 *  are `[intentKey, value]` pairs already narrowed by the caller (omit a pair
 *  when the patch did not supply that key). Returns whether any key was
 *  written; schedules storage on success. Callers still own the styleBag /
 *  projection landing after this returns true. */
const writeIntentKeys = (
  ui: LayerUI,
  layerId: string,
  writes: ReadonlyArray<readonly [key: IntentKey, value: unknown]>,
): boolean => {
  let wrote = false;
  for (const [key, value] of writes) {
    if (value === undefined) continue;
    writeIntent(ui.intentStore, { op: "setRaw", id: layerId, key, value });
    wrote = true;
  }
  if (!wrote) return false;
  saveState(ui);
  return true;
};

/** Cohesive LayerIntentStore clears for a descriptor `reset`. `keys` are
 *  intent keys to clear (values + provenance via LayerIntentStore.clear).
 *  Always schedules storage when at least one key is supplied - matching the
 *  pre-helper resets, which cleared then saved unconditionally. Returns
 *  whether any key was cleared. Callers still own projection / styleBag
 *  restore after this returns.
 *
 *  Pair of {@link writeIntentKeys}: that function is the user-write side,
 *  this is the user-reset side. */
const resetIntentKeys = (
  ui: LayerUI,
  layerId: string,
  keys: readonly IntentKey[],
): boolean => {
  if (keys.length === 0) return false;
  for (const key of keys) {
    writeIntent(ui.intentStore, { op: "clear", id: layerId, key });
  }
  saveState(ui);
  return true;
};

export {
  defineDimension,
  getDimension,
  listDimensions,
  registerDimension,
  resetIntentKeys,
  resolveIntent,
  writeIntentKeys,
};
