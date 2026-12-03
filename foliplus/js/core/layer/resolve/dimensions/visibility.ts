// core/layer/resolve/dimensions/visibility — read-only visibility seam.
//
// The owner owns the factor verdict. This adapter only forwards the six facts,
// so adding a resolve call or a second priority chain here is a regression.
import {
  type VisibilityFactors,
  type VisibilityQuery,
  resolveVisibility,
} from "#core/layer/visibility.js";

/** Resolve a visibility verdict from the caller's six factors. The owner
 *  remains the single source; this adapter adds no second composition. */
const visibilityOf = (factors: VisibilityFactors): VisibilityQuery =>
  resolveVisibility(factors);

export { visibilityOf };
