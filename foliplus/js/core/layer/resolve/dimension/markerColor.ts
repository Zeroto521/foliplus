// core/layer/resolve/dimension/markerColor — the single read seam for a layer's marker chassis colour.
//
// Same dual-axis shape as iconColor (colour + opacity, each synthesised
// intent ?? declared ?? author), kept as its own module with its own
// types: the two dimensions paint different faces (sprite chassis vs
// glyph) and merging them into one generic seam would trade type
// precision for a shorter file. The control side collects the pure
// candidates — stored intent keys, the declared marker face (hex +
// alpha), and the resolved author chassis — and this seam owns only
// the precedence. The awesome-markers default blue and the 100%
// opacity display default are carrier/projection facts and stay
// control-side.
import { STYLE_PROVENANCE, type StyleProvenance } from "#core/layer/const.js";

/** One axis candidate set: the stored intent value (when the user set
 *  it), the author-declared value, and the author's own paint. */
type MarkerColorInputs = {
  intent: { color?: string; opacity?: number };
  declared: { color?: string; opacity?: number };
  author: { color?: string };
};

/** The resolved chassis paint plus who owns it. */
type MarkerColorResolution = {
  value: { color?: string; opacity?: number } | undefined;
  provenance: StyleProvenance;
};

/** Resolve a layer's effective marker chassis colour. Colour and
 *  opacity merge independently (intent ?? declared ?? author per
 *  axis); the provenance reports the highest tier that supplied any
 *  axis. */
const markerColorOf = ({
  intent,
  declared,
  author,
}: MarkerColorInputs): MarkerColorResolution => {
  const color = intent.color ?? declared.color ?? author.color;
  const opacity = intent.opacity ?? declared.opacity;
  if (color === undefined && opacity === undefined) {
    return { value: undefined, provenance: STYLE_PROVENANCE.NONE };
  }
  const provenance =
    intent.color !== undefined || intent.opacity !== undefined
      ? STYLE_PROVENANCE.INTENT
      : declared.color !== undefined || declared.opacity !== undefined
        ? STYLE_PROVENANCE.DECLARED
        : STYLE_PROVENANCE.AUTHOR;
  return { value: { color, opacity }, provenance };
};

export { markerColorOf };
