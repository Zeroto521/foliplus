// control/LayerControl/ui/style/dimensionRegistry — the style dimension registry the panel reads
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
import {
  INTENT_WRITE_KIND,
  writeIntent,
} from "#control/LayerControl/domain/intentWrite.js";
import type {
  DimensionValueSource,
  LayerDimension,
} from "#control/LayerControl/type.js";

const registry: Map<string, LayerDimension<any>> = new Map();

const log = createLogger(() => CONFIG.name);

/** Normalize one descriptor without registering it: intent keys are a domain
 *  fact of the core table, never a descriptor literal (a hand-written list
 *  that disagrees is a second source and fails loudly instead of drifting),
 *  and a style-value dimension that owns intent keys gets the single
 *  three-state `valueSource` (gate rejects -> "none"; any owned key user-set
 *  -> "intent"; else "author"). A dimension whose provenance semantics differ
 *  (none today) overrides the slot. The returned descriptor is the one the
 *  owning module exports, so the registry and the module constant are the
 *  same object (identity is pinned by registry.test.ts). */
const defineDimension = <D>(descriptor: LayerDimension<D>): LayerDimension<D> => {
  // Intent keys are a domain fact of the core table, never a descriptor
  // literal: the array is derived here and only feeds the default
  // three-state valueSource below, so a descriptor never carries a second
  // parallel list (a content dimension has no keys and gets no valueSource).
  const intentKeys = intentKeysOf(descriptor.key);
  return intentKeys.length > 0 && !descriptor.valueSource
    ? {
        ...descriptor,
        valueSource: (ui: LayerUI, layerId: string): DimensionValueSource => {
          if (!descriptor.gate(ui, layerId)) return STYLE_PROVENANCE.NONE;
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
    : descriptor;
};

/** Store one defined descriptor. Throws on a duplicate key - a registry that
 *  silently overwrites is a bug that only surfaces once a user's saved state
 *  no longer round-trips. */
const registerDimension = <D>(descriptor: LayerDimension<D>): LayerDimension<D> => {
  if (registry.has(descriptor.key)) {
    throw new Error(log.msg(`dimension "${descriptor.key}" already registered`));
  }
  registry.set(descriptor.key, descriptor);
  return descriptor;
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
    writeIntent(ui.intentStore, {
      kind: INTENT_WRITE_KIND.SET_RAW,
      id: layerId,
      key,
      value,
    });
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
    writeIntent(ui.intentStore, {
      kind: INTENT_WRITE_KIND.CLEAR,
      id: layerId,
      key,
    });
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
