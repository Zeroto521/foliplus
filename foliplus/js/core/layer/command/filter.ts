// core/layer/command/filter — pure condition commands on the one order document.
//
// A filter condition is user intent: one owned slot per (layerId, source).
// Declarations and the matching engine stay outside this module; it never
// reads storage, touches DOM, applies a filter or publishes an event. The
// filter store owns those ports and is the only caller of these commands.
import {
  type FilterRecord,
  type FilterValue,
  filterNamespaceOf,
  readFilterIntent,
  resetFilterIntent,
  setFilterIntent,
} from "../model/filterIntent.js";

/** The one condition write. `undefined` is encoded on disk as the explicit
 *  null tombstone, never a missing key; ownership is always set by the user
 *  write, never by a declaration or a derived match set. */
const writeFilterCondition = (
  filters: FilterRecord | undefined,
  layerId: string,
  source: string,
  value: FilterValue | undefined,
): FilterRecord =>
  setFilterIntent(filters, layerId, filterNamespaceOf(source), value ?? null);

/** Reset / drop removes the owned slot. The declaration (not this command)
 *  decides what the panel shows afterwards. */
const clearFilterCondition = (
  filters: FilterRecord | undefined,
  layerId: string,
  source: string,
): FilterRecord => resetFilterIntent(filters, layerId, filterNamespaceOf(source));

/** Whole-layer reset (a layer delete): drop every owned slot at once.
 *  Still the one command seam; the store only ports the result. */
const clearFilterConditions = (
  filters: FilterRecord | undefined,
  layerId: string,
): FilterRecord | undefined => {
  if (filters?.[layerId] === undefined) return filters;
  const next = { ...filters };
  delete next[layerId];
  return next;
};

const isFilterConditionOwned = (
  filters: FilterRecord | undefined,
  layerId: string,
  source: string,
): boolean =>
  readFilterIntent(filters, layerId, filterNamespaceOf(source)) !== undefined;

export {
  clearFilterCondition,
  clearFilterConditions,
  isFilterConditionOwned,
  writeFilterCondition,
};
