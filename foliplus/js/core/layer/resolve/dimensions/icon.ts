// core/layer/resolve/dimensions/icon — read-only glyph-colour seam.
//
// The author-paint read order stays in the marker icon owner. This adapter
// forwards the icon without a second fallback.
import { authorGlyphColorOf } from "#core/leaflet/index.js";

/** Resolve the author's glyph colour from the supplied icon. */
const glyphColorOf = (
  icon: unknown,
  renderedDiv?: HTMLElement | null,
): string | undefined => authorGlyphColorOf(icon, renderedDiv);

export { glyphColorOf };
