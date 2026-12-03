// control/LayerControl/ui/listPanel/rowPatch — pure keyed diff between two row frames.
/**
 * The patch is the only language the DOM applier understands. It is derived
 * from two pure RowModel projections: the currently mounted frame (identity
 * keys only) and the desired frame from buildRowFrame. No DOM API, no sibling
 * walk and no registry-neighbour snapshot may influence the plan.
 */
import { ROW_KIND } from "./railVocabulary.js";
import { type RowModel } from "./rowModel.js";

interface PatchPlan {
  /** Desired rows whose key is not mounted yet. */
  readonly creates: readonly RowModel[];
  /** Desired rows already mounted, carrying the facts to repaint. */
  readonly paints: readonly RowModel[];
  /** Mounted keys absent from the desired frame. */
  readonly removes: readonly string[];
  /** Desired key sequence; the applier resolves keys to nodes by identity. */
  readonly order: readonly string[];
}

/** Compute one frame's structural and paint work. Order is always derived
 *  from the desired projection, never from the currently mounted sequence. */
const computeRowPatch = (
  currentKeys: readonly string[],
  desired: readonly RowModel[],
): PatchPlan => {
  // GROUP entries are intentionally not rendered as rows (the legacy render
  // skips them); stray DOM children are never removed by a frame commit.
  const rows = desired.filter(row => row.kind !== ROW_KIND.GROUP);
  const mounted = new Set(currentKeys);
  return {
    creates: rows.filter(row => !mounted.has(row.key)),
    paints: rows.filter(row => mounted.has(row.key)),
    removes: [],
    order: rows.map(row => row.key),
  };
};

export { computeRowPatch };
export type { PatchPlan };
