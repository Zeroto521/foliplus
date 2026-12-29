// control/LayerControl/ui/style/declaredFace — the one projection of the declared icon reads
//
// The glyph, icon-color and chassis channels each redeclared the same two
// wrappers around the declared readers. They live here, outside declared/, so
// the readers keep a live production consumer and the declared barrel keeps
// owning normalisation, caching and warnings.
import {
  type DeclaredIconFace,
  readDeclaredIcon,
  readDeclaredIconSize,
} from "#control/LayerControl/declared/index.js";

/** The author-declared icon face, or undefined when the layer declares none.
 *  The declared reader owns normalisation + warnings; every style channel
 *  consumes this one projection instead of re-wrapping it. */
const declaredIconOf = (
  layer: unknown,
  layerId?: string,
): DeclaredIconFace | undefined => readDeclaredIcon(layer, layerId).declared;

/** The author-declared icon pixel size, or undefined when the layer declares
 *  none. Same one-projection rule as {@link declaredIconOf}; the layerId is
 *  forwarded so the declared reader names its warnings. */
const declaredIconSizeOf = (layer: unknown, layerId?: string): number | undefined =>
  readDeclaredIconSize(layer, layerId).declared;

export { declaredIconOf, declaredIconSizeOf };
