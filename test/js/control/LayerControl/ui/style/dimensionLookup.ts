// test/js/control/LayerControl/ui/style/dimensionLookup - one named registry lookup.
//
// `getDimension` is total for unknown keys (it returns undefined), so a typo or a
// removed key used to surface as an `undefined` TypeError far from the cause. This
// helper turns the miss into an error that names the key, which is why no caller
// needs a non-null assertion on a registry lookup.
import type { LayerDimension } from "#control/LayerControl/type.js";
import { getDimension } from "#control/LayerControl/ui/style/registry.js";

/** The registered descriptor for `key`; a missing key fails with its name. */
const dimensionOf = <D = unknown>(key: string): LayerDimension<D> => {
  const found = getDimension<D>(key);
  if (found === undefined) {
    throw new Error(`style dimension "${key}" is not registered`);
  }
  return found;
};

export { dimensionOf };
