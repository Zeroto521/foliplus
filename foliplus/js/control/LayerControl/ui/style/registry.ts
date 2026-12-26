// control/LayerControl/ui/style/registry — style control registry
// Per-layer dimension registry - the discovery surface for the style panel.
// opacity / zoomRange / border / fill / label ... are all per-layer dimensions
// with the same shape (gate -> row -> state write), just different carriers.
//
// Registration is table-driven: ./dimensions.ts holds one descriptor per core
// dimension and registers them in STYLE_DIM_TABLE order. This module keeps the
// display-order projection and the shared gate pass, and re-exports the store
// helpers from ./dimensionRegistry.ts (the per-map descriptor Map lives there).
//
// Gate invariant (contract, not convention): every dimension's `gate` has
// exactly two layers, in this order:
//   1. Layer existence - the layer must be in the registry. A missing
//      layer is a programming error (the panel asked about something we
//      don't own), so return `false` immediately rather than probing a
//      surface we cannot resolve. This is a precondition guard, not a
//      capability check.
//   2. Capability - `capabilities.{dim} !== "none"`. The surface's
//      capability slot is the single source of truth for whether the
//      row is honest.
// Nothing else belongs in `gate`. Three classes of check explicitly
// do not:
//   - carrier probes (`hasSetStyleLeaf` for stroke, `hasFillGeometry`
//     for fill, etc.) belong to *capability derivation* at the
//     surface, not the gate - otherwise every gate is a fresh
//     restatement of the surface.
//   - `isColorBasemap` cases ("solid color counts as fillable", "count
//     as zoomRange-able") are capability declarations, not gate
//     special-cases.
//   - canvas / style-delegation exclusion is *already* covered: a canvas-only
//     surface declares `capabilities.{dim}: "none"`, so the gate rejects
//     it naturally. Adding an extra `if (!canvas) return false` here
//     would be duplicate work - and every extra check is another place
//     a future dimension can drift.
//
// Dimension write/reset migration: `fill` / `border` own the intent+persist
// slots (`write` / `reset` / `valueSource` on the descriptor). The named
// helpers (`commitFillColor` / `resetLayerBorder` / ...) stay as thin delegates.
// `opacity` / `zoomRange` migrated to the slots the same way. styleBag remains
// the setStyle landing (commitStyleDim / restoreStyleDim / scheduleStyleDimApply);
// descriptor write/reset call it.
//
// `label` is a *content* dimension, not a style-value dimension. Its read side
// is single-sourced: the precedence (defaults -> declaration -> intent), the
// provenance and the delegated provider-key translation live in
// core/layer/resolve/dimension/label, which getStyle and this descriptor's
// `value` both read. Its write side is single-sourced too: every user
// write goes through the label owner, which merges the patch in the same core
// seam and lands intent + repaint + persistence in one place. The intent-key
// slots (`write` / `reset` / `valueSource`) still stay omitted: label keeps its
// own config manager, not LayerIntentStore keys, and `reset` deletes the config
// entry (back to "never configured") rather than clearing an intent key. The
// guard test (registry.test.ts) locks the CURRENT slot shape, so a change
// either completes the migration or stops bolting style slots onto a content
// dimension by mistake.
import type { LayerUI } from "../surface.js";
import { dimsInRole } from "./dimTable.js";
import "./dimensionRegistration.js";
import {
  getDimension,
  listDimensions,
  registerDimension,
  resetIntentKeys,
  resolveIntent,
  writeIntentKeys,
} from "./dimensionRegistry.js";
import type { LayerDimension } from "#control/LayerControl/type.js";

/** Collect the descriptors whose `gate` passes, in the caller's declared
 *  order - the one gate pass every panel flavor shares. The label panel
 *  passes `DIM_ORDER` / `LABEL_DIM_ORDER`; the delegated drawer passes its own
 *  slice (`DELEGATED_DIM_ORDER` in `./delegated.js`). Same single
 *  implementation behind both consumers.
 *
 *  Every key listed in a section order is registered - `registry.test` locks
 *  the union of both orders against the built-ins - so the lookup cannot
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

/** The Layer role's authoritative display order, derived from
 *  STYLE_DIM_TABLE (dimTable.ts) - the single source of which dimensions
 *  exist and in which panel role. Registration order is NOT display order;
 *  the panel wants a stable contract (per #458), so the order lives in the
 *  table rather than being inferred from the import graph. The panel iterates
 *  this array through `gatedRows`, which casts each lookup straight to a
 *  descriptor - so a key listed here MUST be registered. */
const DIM_ORDER = dimsInRole("layer") as readonly string[];

/** The Label role's authoritative display order - the second role of the
 *  same panel, iterated exactly like `DIM_ORDER` (heading + gated rows).
 *  Roles own their own order arrays: the panel renders a heading per role,
 *  so one flat order cannot express "which role does this row live in".
 *  Both derive from the same table. */
const LABEL_DIM_ORDER = dimsInRole("label") as readonly string[];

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
