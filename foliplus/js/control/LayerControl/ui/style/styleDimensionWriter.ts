// control/LayerControl/ui/style/styleDimensionWriter — style dimension intent writer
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
import { createLogger } from "#platform/log.js";
import type { LayerDimension, StyleWriteContext } from "#control/LayerControl/type.js";

const log = createLogger(() => CONFIG.name);

/** The registered descriptor for `key`; a missing key fails with its name. */
const registeredDimension = <D>(key: string): LayerDimension<D> => {
  const dimension = getDimension<D>(key);
  if (dimension === undefined) {
    throw new Error(log.msg(`style dimension "${key}" is not registered`));
  }
  return dimension;
};

/** Write one style dimension; a missing key or write slot names both.
 *  `context` carries the caller's commit metadata (origin, announce) and is
 *  forwarded to the descriptor so its styleBag commit lands honestly. */
const writeDimension = <D>(
  key: string,
  ui: LayerUI,
  layerId: string,
  value: Partial<D> | D,
  context?: StyleWriteContext,
): void => {
  const dimension = registeredDimension<D>(key);
  if (dimension.write === undefined) {
    throw new Error(log.msg(`style dimension "${key}" has no write`));
  }
  if (context === undefined) dimension.write(ui, layerId, value);
  else dimension.write(ui, layerId, value, context);
};

/** Reset one style dimension, returning its projection delta when it has one. */
const resetDimension = (
  key: string,
  ui: LayerUI,
  layerId: string,
): ReturnType<NonNullable<LayerDimension["reset"]>> => {
  const dimension = registeredDimension(key);
  if (dimension.reset === undefined) {
    throw new Error(log.msg(`style dimension "${key}" has no reset`));
  }
  return dimension.reset(ui, layerId);
};

export { resetDimension, writeDimension };
