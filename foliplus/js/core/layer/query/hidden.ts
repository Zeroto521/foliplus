// core/layer/query/hidden — read-only projection of the single leaf-hidden bitmask.
// The mask lives in core/layer/runtime/leafHiddenState; this facade exposes only
// the Filter-bit reads a query consumer needs, never a second hidden-set truth.
import { HIDDEN_BIT, type createLeafHiddenIndex } from "../runtime/leafHiddenState.js";

type HiddenIndex = ReturnType<typeof createLeafHiddenIndex>;

type HiddenFilterQuery = {
  /** Whether the id has any hidden-fact entry. */
  has: (id: string) => boolean;
  /** Number of ids with hidden-fact entries. */
  size: () => number;
  /** Read-only copy of the Filter-bit projection for one id. */
  filterSetOf: (id: string) => ReadonlySet<L.Layer> | undefined;
  /** Single Filter-bit truth for one leaf; the bit is fixed, never passed in. */
  hasBit: (id: string, leaf: L.Layer) => boolean;
};

const createHiddenFilterQuery = (index: HiddenIndex): HiddenFilterQuery => ({
  has: id => index.has(id),
  size: () => index.size(),
  filterSetOf: id => index.filterSetOf(id),
  hasBit: (id, leaf) => index.hasBit(id, leaf, HIDDEN_BIT.Filter),
});

export { createHiddenFilterQuery };
