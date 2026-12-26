// core/layer/resolve/dimension/iconColor — the single read seam for a layer's icon glyph colour.
//
// The effective glyph paint is two independent axes (colour, opacity),
// each synthesised intent ?? declared ?? author. The control side
// collects the pure candidates — stored intent keys, the declared icon
// face (colour + alpha), and the author's captured glyph paint — and
// this seam owns the precedence, so the snapshot face and any future
// core reader agree by construction. The 100% opacity display default
// is a projection concern of the snapshot face and stays there; this
// seam reports only what a tier actually supplied.
import { STYLE_PROVENANCE, type StyleProvenance } from "#core/layer/const.js";

/** One axis candidate set: the stored intent value (when the user set
 *  it), the author-declared value, and the author's own paint. */
type IconColorInputs = {
  intent: { color?: string; opacity?: number };
  declared: { color?: string; opacity?: number };
  author: { color?: string };
};

/** The resolved glyph paint plus who owns it. `value` is undefined only
 *  when no tier supplied either axis. */
type IconColorResolution = {
  value: { color?: string; opacity?: number } | undefined;
  provenance: StyleProvenance;
};

/** Resolve a layer's effective icon glyph colour. Colour and opacity
 *  merge independently (intent ?? declared ?? author per axis); the
 *  provenance reports the highest tier that supplied any axis. */
const iconColorOf = ({
  intent,
  declared,
  author,
}: IconColorInputs): IconColorResolution => {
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

export { iconColorOf };
