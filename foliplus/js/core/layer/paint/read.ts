// core/layer/paint/read — read the paint a layer actually draws, one colour per geometry face.
//
// `LayerAPI.getStyle` answers "what did the panel resolve" (declared / intent
// plus provenance); this answers the downstream question "what colour is the
// map drawing". It reads the live Leaflet options of every leaf, so a
// third-party `setStyle` / `setIcon` is visible here even though no
// style-change event reports it.
//
// Every rule has one home: the colour spelling in `#platform/color`, the
// awesome-markers preset table in `core/leaflet/markerColorPreset`, the
// author-chassis read in `core/leaflet/markerIcon` (`authorMarkerColorHex`),
// the geometry-face predicates in `runtime/capabilityProbe` and the leaf
// recursion in `runtime/walkLeaf`. Nothing here re-derives a colour algorithm
// the panel owns.
import {
  isArealStyleLeaf,
  isLineStyleLeaf,
  isMarkerLeaf,
} from "../runtime/capabilityProbe.js";
import { walkLeaf } from "../runtime/walkLeaf.js";
import { authorMarkerColorHex, markerColorHexOf } from "#core/leaflet/index.js";
import { isFiniteNumber } from "#core/value/index.js";
import { paintColorOf } from "#platform/color.js";

/** Which geometry face one leaf paints. */
type PaintFace = "areal" | "line" | "marker";

/** One leaf's paint. `border` is the stroke colour; a marker has no stroke. */
interface LeafPaint {
  readonly kind: PaintFace;
  readonly color: string;
  readonly border: string;
  readonly opacity: number;
}

/** One layer's paint, read once.
 *
 *  - `kind` is the one face every paint leaf shares, `mixed` when they
 *    disagree, and `none` when no leaf paints a colour at all (a tile layer,
 *    a grid layer, an opaque carrier, an empty group).
 *  - `color` is the first painted primary colour in walk order (the fill for
 *    an areal leaf, the stroke for a line, the chassis for a marker), or ""
 *    when nothing paints one.
 *  - `border` is the first non-empty stroke in walk order; it is not
 *    necessarily the primary paint's stroke (a marker has none).
 *  - `opacity` is the primary paint's own opacity (fillOpacity for a painted
 *    areal fill, stroke opacity for a line or a stroke-only areal leaf,
 *    marker chassis alpha for a marker), or 1 when nothing paints.
 *  - `colors` is every distinct primary colour, sorted so two reads of the
 *    same tree compare equal; `multicolor` is `colors.length > 1`.
 *
 *  A fully transparent fill falls back to the stroke: the fill is not drawn,
 *  so the outline is the only paint, at the stroke's own opacity. */
interface LayerPaint {
  readonly kind: PaintFace | "mixed" | "none";
  readonly color: string;
  readonly border: string;
  readonly opacity: number;
  readonly multicolor: boolean;
  readonly colors: readonly string[];
}

/** A 0..1 opacity, clamped, falling back when the leaf declares no usable one. */
const opacityOf = (value: unknown, fallback: number): number =>
  isFiniteNumber(value) ? Math.min(1, Math.max(0, value)) : fallback;

/** The areal face: the fill is primary and pairs with `fillOpacity`. Leaflet
 *  paints `fillColor || color` when the fill is on, so a blank fill colour is
 *  the stroke. A fill switched off or fully transparent leaves the stroke as
 *  the only paint, paired with the stroke's own `opacity` - reading the
 *  `fillOpacity` there would report an invisible layer for a drawn outline.
 *  `stroke: false` is honoured: a disabled stroke paints nothing. */
const arealPaintOf = (options: Record<string, unknown>): LeafPaint => {
  const stroke = options.stroke === false ? "" : paintColorOf(options.color);
  const fill = paintColorOf(options.fillColor) || stroke;
  const fillOpacity = opacityOf(options.fillOpacity, 0.2);
  const paintsFill = options.fill !== false && fillOpacity > 0 && fill !== "";
  if (paintsFill) {
    return { kind: "areal", color: fill, border: stroke, opacity: fillOpacity };
  }
  if (stroke === "") {
    return { kind: "areal", color: "", border: "", opacity: 1 };
  }
  return {
    kind: "areal",
    color: stroke,
    border: stroke,
    opacity: opacityOf(options.opacity, 1),
  };
};

/** The line face: one stroke colour, paired with the stroke's own `opacity`
 *  (never `fillOpacity`, which a line does not paint). */
const linePaintOf = (options: Record<string, unknown>): LeafPaint => {
  const stroke = options.stroke === false ? "" : paintColorOf(options.color);
  return {
    kind: "line",
    color: stroke,
    border: stroke,
    opacity: stroke === "" ? 1 : opacityOf(options.opacity, 1),
  };
};

/** The marker chassis the icon paints: the live icon's `markerColor` (camel
 *  spelling folium renders, snake spelling for hand-built Leaflet icons),
 *  else the author's own chassis. An icon that declares no chassis answers no
 *  colour: the panel's marker-colour row is gated off for the same icon, so
 *  the awesome-markers fallback blue would be a paint the map never drew.
 *  Alpha is the chassis option (0-100); a panel opacity write rides the
 *  mounted span instead of the icon options, so it is not visible here - the
 *  intent read (`getStyle`) is the one that reports it. */
const markerPaintOf = (leaf: unknown): LeafPaint => {
  const icon = (leaf as { options?: { icon?: { options?: Record<string, unknown> } } })
    .options?.icon;
  const options = icon?.options ?? {};
  const color =
    markerColorHexOf(options.markerColor ?? options.marker_color) ??
    authorMarkerColorHex(leaf) ??
    "";
  const percent = options.markerColorOpacity ?? options.marker_color_opacity;
  const opacity =
    color === "" || !isFiniteNumber(percent) ? 1 : opacityOf(percent / 100, 1);
  return { kind: "marker", color, border: "", opacity };
};

/** The paint of one leaf, or null for a leaf that paints no colour carrier
 *  (a tile layer, a grid layer, a non-style node). */
const leafPaintOf = (leaf: unknown): LeafPaint | null => {
  const options = ((leaf as { options?: Record<string, unknown> }).options ??
    {}) as Record<string, unknown>;
  if (isMarkerLeaf(leaf)) return markerPaintOf(leaf);
  if (isArealStyleLeaf(leaf)) return arealPaintOf(options);
  if (isLineStyleLeaf(leaf)) return linePaintOf(options);
  return null;
};

/** Per-leaf paint, keyed by leaf identity (insertion order is walk order). */
const readLeafPaints = (layer: unknown): Map<unknown, LeafPaint> => {
  const paints = new Map<unknown, LeafPaint>();
  walkLeaf(layer, leaf => {
    const paint = leafPaintOf(leaf);
    if (paint) paints.set(leaf, paint);
  });
  return paints;
};

/** Read the paint a layer draws: the primary colour, the stroke colour, the
 *  opacity paired with the primary colour, the face (or `mixed` / `none`),
 *  and the distinct colour set (sorted) with `multicolor`. An empty tree
 *  answers an empty paint rather than inventing a colour. */
const readLayerPaint = (layer: unknown): LayerPaint => {
  const paints = [...readLeafPaints(layer).values()];
  const colors = [...new Set(paints.map(p => p.color).filter(Boolean))].sort();
  const primary = paints.find(p => p.color !== "") ?? paints[0];
  const faces = new Set(paints.map(p => p.kind));
  return Object.freeze({
    kind: faces.size === 0 ? "none" : faces.size === 1 ? paints[0].kind : "mixed",
    color: primary?.color ?? "",
    border: paints.find(p => p.border !== "")?.border ?? "",
    opacity: primary?.opacity ?? 1,
    multicolor: colors.length > 1,
    colors: Object.freeze(colors),
  });
};

export { readLayerPaint };
export type { LayerPaint };
