// control/LayerControl/ui/style/styleDimensionWriter - the one production
// entry to a style dimension's write/reset slots.
//
// `getDimension` returns `LayerDimension | undefined` and both slots are
// optional, so a raw lookup with a non-null assertion on each slot turns a
// missing key or slot into a bare TypeError with no key in it. These two
// functions resolve the descriptor once and fail with the key and the
// operation named; every panel writer goes through them instead of its own
// non-null assertion.
import type { LayerUI } from "../surface.js";
import { getDimension } from "./dimensionRegistry.js";
import type { EventOrigin } from "#core/event/index.js";
import type { LayerDimension } from "#control/LayerControl/type.js";

/** The registered descriptor for `key`; a missing key fails with its name. */
const registeredDimension = <D>(key: string): LayerDimension<D> => {
  const dimension = getDimension<D>(key);
  if (dimension === undefined) {
    throw new Error(`style dimension "${key}" is not registered`);
  }
  return dimension;
};

/** Write one style dimension; a missing key or write slot names both. `origin`
 *  is the caller's commit origin (panel write vs programmatic API) and is
 *  forwarded to the descriptor so its styleBag commit announces it honestly. */
const writeDimension = <D>(
  key: string,
  ui: LayerUI,
  layerId: string,
  value: Partial<D> | D,
  origin?: EventOrigin,
): void => {
  const dimension = registeredDimension<D>(key);
  if (dimension.write === undefined) {
    throw new Error(`style dimension "${key}" has no write`);
  }
  dimension.write(ui, layerId, value, origin);
};

/** Reset one style dimension, returning its projection delta when it has one. */
const resetDimension = (
  key: string,
  ui: LayerUI,
  layerId: string,
): ReturnType<NonNullable<LayerDimension["reset"]>> => {
  const dimension = registeredDimension(key);
  if (dimension.reset === undefined) {
    throw new Error(`style dimension "${key}" has no reset`);
  }
  return dimension.reset(ui, layerId);
};

export { resetDimension, writeDimension };
