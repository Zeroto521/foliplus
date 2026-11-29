// core/layer/resolve/dimensions/icon — read-only glyph-colour seam.
//
// The view identifies the layer; the author-paint read order stays in the
// marker icon owner. This adapter forwards the icon without a second fallback.
import { authorGlyphColorOf } from "#core/leaflet/markerIcon.js";
import type { OrderView } from "../view.js";

/** Resolve the author's glyph colour for one layer of the supplied view. */
const glyphColorOf = (
  _view: OrderView,
  _id: string,
  icon: unknown,
  renderedDiv?: HTMLElement | null,
): string | undefined => authorGlyphColorOf(icon, renderedDiv);

export { glyphColorOf };
