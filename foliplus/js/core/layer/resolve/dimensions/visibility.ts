// core/layer/resolve/dimensions/visibility — read-only visibility seam.
//
// The view tells a reader which layers and folders exist; the owner still owns
// the factor verdict. This adapter only forwards the six facts to the owner,
// so adding a resolve call or a second priority chain here is a regression.
import type { OrderView } from "../view.js";
import {
  type VisibilityFactors,
  type VisibilityQuery,
  resolveVisibility,
} from "#core/layer/visibility.js";

/** Resolve a visibility verdict for one layer of the supplied view. The owner
 *  remains the single source; the view/id parameters identify the read point. */
const visibilityOf = (
  _view: OrderView,
  _id: string,
  factors: VisibilityFactors,
): VisibilityQuery => resolveVisibility(factors);

export { visibilityOf };
