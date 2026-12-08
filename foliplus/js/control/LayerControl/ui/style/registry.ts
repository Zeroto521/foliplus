// Per-layer dimension registry — the discovery surface for the style panel.
// opacity / zoomRange / border / fill / label … are all per-layer dimensions
// with the same shape (gate → row → state write), just different carriers.
// Today each dimension has its own set of helpers; the registry is the
// minimal slice — a descriptor shape + register + lookup — that lets the
// panel discover which dimensions apply to a layer without a switch table.
//
// Gate invariant (contract, not convention): every dimension's `gate` has
// exactly two layers, in this order:
//   1. Layer existence — the layer must be in the registry. A missing
//      layer is a programming error (the panel asked about something we
//      don't own), so return `false` immediately rather than probing a
//      surface we cannot resolve. This is a precondition guard, not a
//      capability check.
//   2. Capability — `capabilities.{dim} !== "none"`. The surface's
//      capability slot is the single source of truth for whether the
//      row is honest.
// Nothing else belongs in `gate`. Three classes of check explicitly
// do not:
//   - carrier probes (`hasSetStyleLeaf` for stroke, `hasFillGeometry`
//     for fill, etc.) belong to *capability derivation* at the
//     surface, not the gate — otherwise every gate is a fresh
//     restatement of the surface.
//   - `isColorBasemap` cases ("solid color counts as fillable", "count
//     as zoomRange-able") are capability declarations, not gate
//     special-cases.
//   - canvas / style-delegation exclusion is *already* covered: a canvas-only
//     surface declares `capabilities.{dim}: "none"`, so the gate rejects
//     it naturally. Adding an extra `if (!canvas) return false` here
//     would be duplicate work — and every extra check is another place
//     a future dimension can drift.
// The pilot (`opacity`) is already in this form; `fill` / `border` /
// `zoomRange` gates are now pure capability checks too (#513).
//
// Dimension write/reset migration: `fill` / `border` own the intent+persist
// slots (`write` / `reset` / `valueSource` on the descriptor). The named
// helpers (`commitFillColor` / `resetLayerBorder` / …) stay as thin delegates.
// `opacity` / `zoomRange` migrated to the slots the same way. styleBag remains
// the setStyle landing (commitStyleDim / restoreStyleDim / scheduleStyleDimApply);
// descriptor write/reset call it.
//
// `label` is a *content* dimension, not a style-value dimension. Its read side
// is single-sourced: the precedence (defaults -> declaration -> intent), the
// provenance and the delegated provider-key translation live in
// core/layer/resolve/dimension/label, which getStyle and this descriptor's
// `value` both read. Its write side is single-sourced too (D2): every user
// write goes through LayerAPI.setLabel, which merges the patch in the same core
// seam and lands intent + repaint + persistence in one place. The intent-key
// slots (`write` / `reset` / `valueSource`) still stay omitted: label keeps its
// own config manager, not LayerIntentStore keys, and `reset` deletes the config
// entry (back to "never configured") rather than clearing an intent key. See
// the slot model below;
// the guard test (registry.test.ts) locks the CURRENT slot shape, so a change
// either completes the migration or stops bolting style slots onto a content
// dimension by mistake.
//
// The registry is a module-level Map. BaseControl renders each control
// instance as a fresh IIFE around the bundled JS, so every map eval gets
// its own copy of this module — the registry is per-map-instance, not a
// process singleton. Descriptors must be pure shape ("this layer supports
// opacity"); never attach map-level state in the descriptor's closure. A
// dimension that needs per-map state belongs on the UI object, not here.
//
// Duplicate registration throws: two components shipping the same key
// alongside our built-in is a bug that must fail loudly, not silently
// overwrite. This registry is currently an internal surface only — the
// public extensibility API (a `registerDimension` re-exported from
// `LayerControl/index.ts`) is deferred.
import { getIntent } from "../intent.js";
import { saveState } from "../state.js";
import type { LayerUI } from "../surface.js";
import { dimsInRole } from "./dimTable.js";
import {
  type IntentKey,
  type LayerIntent,
  type LayerOverride,
  STYLE_PROVENANCE,
  dimensionOfIntentKey,
} from "#core/layer/index.js";
import { createLogger } from "#platform/log.js";
import { intentKeysOf } from "#control/LayerControl/domain/dimensionVocabulary.js";
import type {
  DimensionValueSource,
  LayerDimension,
} from "#control/LayerControl/type.js";

const log = createLogger("LayerControl");
/** The per-layer capability slots a dimension gate can key on. The tier
 *  string on the surface's `LayerCapabilities` is the single source of
 *  truth for whether a row is honest — nothing else belongs in a gate
 *  (see the header comment: no carrier probes, no `isColorBasemap`
 *  special-cases, no canvas/style-delegation exclusion — a canvas-only
 *  surface already declares "none" for the dimension it cannot carry).
 *  `relocatable` / `bounds` are booleans, not tiers, so they are not
 *  gate candidates. */

const registry: Map<string, LayerDimension<any>> = new Map();

/** Register a dimension descriptor. Throws on a duplicate key — a registry
 *  that silently overwrites is a bug that only surfaces once a user's
 *  saved state no longer round-trips.
 *
 *  A style-value dimension that owns intent keys and does not declare its
 *  own `valueSource` gets the default one here — the single three-state
 *  implementation every dimension used to hand-copy (gate rejects →
 *  "none"; any owned key user-set → "intent"; else "author"). A dimension
 *  whose provenance semantics differ (none today) overrides the slot. */
const registerDimension = <D>(d: LayerDimension<D>): LayerDimension<D> => {
  if (registry.has(d.key)) {
    throw new Error(log.msg(`dimension "${d.key}" already registered`));
  }
  // Intent keys are a domain fact of the core table, never a descriptor
  // literal: a hand-written list that disagrees is a second source and fails
  // loudly instead of drifting.
  const intentKeys = intentKeysOf(d.key);
  if (d.intentKeys && [...d.intentKeys].join() !== intentKeys.join()) {
    throw new Error(
      log.msg(
        `dimension "${d.key}" intentKeys must be derived from DIMENSION_REGISTRY`,
      ),
    );
  }
  const base = { ...d, intentKeys };
  const descriptor =
    intentKeys.length > 0 && !base.valueSource
      ? {
          ...base,
          valueSource: (ui: LayerUI, layerId: string): DimensionValueSource => {
            if (!base.gate(ui, layerId)) return STYLE_PROVENANCE.NONE;
            // Every owned key is a provenance-marked override (the style dims
            // that install this default all stamp LayerOverride keys); the
            // type is IntentKey[] because PaintDimension.intentKeys is that
            // wide, but name/label (non-overrides) never reach here.
            return intentKeys.some(key =>
              ui.intentStore.isIntentSet(layerId, key as LayerOverride),
            )
              ? STYLE_PROVENANCE.INTENT
              : STYLE_PROVENANCE.AUTHOR;
          },
        }
      : base;
  registry.set(d.key, descriptor);
  return descriptor;
};

/** Fetch a dimension descriptor by key. `undefined` for unregistered keys —
 *  the panel treats that as "this dimension does not apply" rather than
 *  erroring, matching the honest-degradation rule for unknown dimensions
 *  (honest degradation for unknown dimensions). */
const getDimension = <D = unknown>(key: string): LayerDimension<D> | undefined =>
  registry.get(key) as LayerDimension<D> | undefined;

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

/** Every registered descriptor, in registration order. */
const listDimensions = (): readonly LayerDimension<any>[] => [...registry.values()];

/** The Layer role's authoritative display order, derived from
 *  STYLE_DIM_TABLE (dimTable.ts) — the single source of which dimensions
 *  exist and in which panel role. Registration order is NOT display order:
 *  `listDimensions()` returns the Map's insertion order, which tracks the
 *  ES module import graph, not the source order of the importing file.
 *  `opacity` was registered at #505 top-level, so in most load graphs it
 *  lands ahead of `fill` and `border` — the display order would silently
 *  regress. The panel wants a stable contract (fill → border → opacity →
 *  zoomRange, per #458), so the order lives in the table rather than being
 *  inferred from the import graph.
 *
 *  The panel iterates this array through `gatedRows`, which casts each
 *  lookup straight to a descriptor — so a key listed here MUST be
 *  registered. The table is the source of the order, and `registry.test.ts`
 *  locks the table against the registry (every registered built-in key is
 *  in the table, and the table's keys are all registered). */
const DIM_ORDER = dimsInRole("layer") as readonly string[];

/** The Label role's authoritative display order — the second role of the
 *  same panel, iterated exactly like `DIM_ORDER` (heading + gated rows).
 *  Roles own their own order arrays: the panel renders a heading per role,
 *  so one flat order cannot express "which role does this row live in".
 *  Both derive from the same table. */
const LABEL_DIM_ORDER = dimsInRole("label") as readonly string[];

/** Collect the descriptors whose `gate` passes, in the caller's declared
 *  order — the one gate pass every panel flavor shares. The label
 *  panel passes `DIM_ORDER` / `LABEL_DIM_ORDER`; the delegated drawer passes
 *  its own slice (`DELEGATED_DIM_ORDER` in `./delegated.js`). Same single
 *  implementation behind both consumers.
 *
 *  Every key listed in a section order is registered — `registry.test` locks
 *  the union of both orders against the built-ins — so the lookup cannot
 *  miss; the cast states that contract instead of branching on a null mode no
 *  test can reach. */
const gatedRows = (
  ui: LayerUI,
  layerId: string,
  keys: readonly string[],
): LayerDimension[] => {
  const rows: LayerDimension[] = [];
  for (const key of keys) {
    const dim = getDimension(key) as LayerDimension;
    if (dim.gate(ui, layerId)) rows.push(dim);
  }
  return rows;
};

/** Cohesive LayerIntentStore writes for a descriptor `write` patch. `writes` are
 *  `[intentKey, value]` pairs already narrowed by the caller (omit a pair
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
    ui.intentStore.setRaw(layerId, key, value);
    wrote = true;
  }
  if (!wrote) return false;
  saveState(ui);
  return true;
};

/** Cohesive LayerIntentStore clears for a descriptor `reset`. `keys` are intent
 *  keys to clear (values + provenance via LayerIntentStore.clear). Always
 *  schedules storage when at least one key is supplied — matching the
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
    ui.intentStore.clear(layerId, key);
  }
  saveState(ui);
  return true;
};

export {
  DIM_ORDER,
  LABEL_DIM_ORDER,
  gatedRows,
  getDimension,
  listDimensions,
  registerDimension,
  resetIntentKeys,
  resolveIntent,
  writeIntentKeys,
};
