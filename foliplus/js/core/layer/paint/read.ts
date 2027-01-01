// core/layer/paint/read — read the paint a layer actually draws, one color per geometry face.
//
// `LayerApi.getStyle` answers "what did the panel resolve" (declared / intent
// plus provenance); this answers the downstream question "what color is the
// map drawing". It reads the live Leaflet options of every leaf, so a
// third-party `setStyle` / `setIcon` is visible here even though no
// style-change event reports it.
//
// Every rule has one home: the color spelling in `#platform/color`, the
// awesome-markers preset table in `core/leaflet/markerColorPreset`, the
// chassis chain in `core/leaflet/markerIcon` (`resolveChassisPaint`), the
// geometry-face predicates in `runtime/capabilityProbe`, the hostile-getter
// guard in `runtime/safeRead` and the leaf recursion in `runtime/walkLeaf`.
// Nothing here re-derives a color algorithm the panel owns.
import { PAINT_KIND, type PaintFace, type PaintKind } from "../const.js";
import {
  isArealStyleLeaf,
  isLineStyleLeaf,
  isMarkerLeaf,
} from "../runtime/capabilityProbe.js";
import { safeRead } from "../runtime/safeRead.js";
import { walkLeaf } from "../runtime/walkLeaf.js";
import { markerColorHexOf, resolveChassisPaint } from "#core/leaflet/index.js";
import { isFiniteNumber } from "#core/value/index.js";
import { paintColorOf } from "#platform/color.js";
import { clamp } from "#platform/math.js";
import { isObjectLike } from "#platform/object.js";

/** One leaf's paint. `border` is the stroke color; a marker has no stroke. */
interface LeafPaint {
  readonly kind: PaintFace;
  readonly color: string;
  readonly border: string;
  readonly opacity: number;
}

/** One layer's paint, read once.
 *
 *  - `kind` is the one face the painted leaves share, `mixed` when they
 *    disagree, and `none` when no leaf paints a color at all (a tile layer,
 *    a grid layer, an empty group, a path with no color).
 *  - `color` is `colors[0]`: the first distinct primary color, sorted, so it
 *    does not depend on tree order. "" when nothing paints.
 *  - `border` is the first non-empty stroke in walk order; it is not
 *    necessarily the primary paint's stroke (a marker has none).
 *  - `opacity` is the opacity of the leaf that paints `color` (fillOpacity for
 *    a painted areal fill, stroke opacity for a line or a stroke-only areal
 *    leaf, marker chassis alpha for a marker), or 1 when nothing paints.
 *  - `colors` is every distinct primary color, sorted so two reads of the
 *    same tree compare equal; `isMulticolor` is `colors.length > 1`.
 *
 *  A fully transparent fill falls back to the stroke: the fill is not drawn,
 *  so the outline is the only paint, at the stroke's own opacity. */
interface LayerPaint {
  readonly kind: PaintKind;
  readonly color: string;
  readonly border: string;
  readonly opacity: number;
  readonly isMulticolor: boolean;
  readonly colors: readonly string[];
}

/** Inputs the core read cannot own itself. `declaredMarkerColor` is the author
 *  declared `foliplus={"marker_color": ...}` value: the control layer owns the
 *  declaration reader, so it injects that segment into the same chassis chain
 *  the panel row uses instead of core growing a second declaration parser. It
 *  never overrides a live icon option - the live `options.markerColor` is the
 *  actual paint and wins first; this is only the fallback segment after the
 *  author's own chassis. */
interface PaintReadOptions {
  readonly declaredMarkerColor?: string | null;
}

/** One leaf's own options object, or {} when it has none or a hostile getter
 *  throws: a query must not abort the walk. */
const optionsOf = (leaf: unknown): Record<string, unknown> => {
  const options = safeRead(() => (leaf as { options?: unknown }).options);
  return isObjectLike(options) ? (options as Record<string, unknown>) : {};
};

/** A 0..1 opacity, clamped, falling back when the leaf declares no usable one. */
const opacityOf = (value: unknown, fallback: number): number =>
  isFiniteNumber(value) ? clamp(value, 0, 1) : fallback;

/** The areal face: the fill is primary and pairs with `fillOpacity`. Leaflet
 *  paints `fillColor || color` when the fill is on, so a blank fill color is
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
    return {
      kind: PAINT_KIND.AREAL,
      color: fill,
      border: stroke,
      opacity: fillOpacity,
    };
  }
  if (stroke === "") {
    return { kind: PAINT_KIND.AREAL, color: "", border: "", opacity: 1 };
  }
  return {
    kind: PAINT_KIND.AREAL,
    color: stroke,
    border: stroke,
    opacity: opacityOf(options.opacity, 1),
  };
};

/** The line face: one stroke color, paired with the stroke's own `opacity`
 *  (never `fillOpacity`, which a line does not paint). */
const linePaintOf = (options: Record<string, unknown>): LeafPaint => {
  const stroke = options.stroke === false ? "" : paintColorOf(options.color);
  return {
    kind: PAINT_KIND.LINE,
    color: stroke,
    border: stroke,
    opacity: stroke === "" ? 1 : opacityOf(options.opacity, 1),
  };
};

/** The marker chassis the icon paints: the live icon's `markerColor` (camel
 *  spelling folium renders, snake spelling for hand-built Leaflet icons),
 *  else the one shared chassis chain (author icon, injected author
 *  declaration, awesome-markers default blue). Alpha is the chassis option
 *  (0-100); a panel opacity write rides the mounted span instead of the icon
 *  options, so it is not visible here - the intent read (`getStyle`) is the
 *  one that reports it. */
const markerPaintOf = (
  leaf: unknown,
  declaredMarkerColor: string | null,
): LeafPaint => {
  const icon = safeRead(
    () =>
      (leaf as { options?: { icon?: { options?: Record<string, unknown> } } }).options
        ?.icon,
  );
  const options = safeRead(() => icon?.options) ?? {};
  const color =
    markerColorHexOf(options.markerColor ?? options.marker_color) ??
    resolveChassisPaint(leaf, declaredMarkerColor);
  const percent = options.markerColorOpacity ?? options.marker_color_opacity;
  const opacity =
    color === "" || !isFiniteNumber(percent) ? 1 : opacityOf(percent / 100, 1);
  return { kind: PAINT_KIND.MARKER, color, border: "", opacity };
};

/** The paint of one leaf, or null for a leaf that paints no color carrier
 *  (a tile layer, a grid layer, a non-style node). */
const leafPaintOf = (
  leaf: unknown,
  declaredMarkerColor: string | null,
): LeafPaint | null => {
  if (isMarkerLeaf(leaf)) return markerPaintOf(leaf, declaredMarkerColor);
  const options = optionsOf(leaf);
  if (isArealStyleLeaf(leaf)) return arealPaintOf(options);
  if (isLineStyleLeaf(leaf)) return linePaintOf(options);
  return null;
};

/** Per-leaf paint, keyed by leaf identity (insertion order is walk order).
 *  Internal on purpose: a Map keyed by Leaflet objects is not serializable and
 *  no public consumer needs one leaf's paint yet. */
const readLeafPaints = (
  layer: unknown,
  declaredMarkerColor: string | null,
): Map<unknown, LeafPaint> => {
  const paints = new Map<unknown, LeafPaint>();
  walkLeaf(layer, leaf => {
    // One boundary per leaf: a hostile getter deep in a shared primitive (the
    // chassis chain reads the icon) answers "no paint" instead of aborting the
    // whole walk.
    const paint = safeRead(() => leafPaintOf(leaf, declaredMarkerColor) ?? undefined);
    if (paint) paints.set(leaf, paint);
  });
  return paints;
};

/** Read the paint a layer draws: the primary color, the stroke color, the
 *  opacity paired with the primary color, the face (or `mixed` / `none`),
 *  and the distinct color set (sorted) with `isMulticolor`. An empty tree
 *  answers an empty paint rather than inventing a color. */
const readLayerPaint = (layer: unknown, opts: PaintReadOptions = {}): LayerPaint => {
  const painted = [
    ...readLeafPaints(layer, opts.declaredMarkerColor ?? null).values(),
  ].filter(p => p.color !== "");
  const colors = [...new Set(painted.map(p => p.color))].sort();
  const faces = new Set(painted.map(p => p.kind));
  const primary = painted.find(p => p.color === colors[0]);
  return Object.freeze({
    kind:
      faces.size === 0
        ? PAINT_KIND.NONE
        : faces.size === 1
          ? painted[0].kind
          : PAINT_KIND.MIXED,
    color: colors[0] ?? "",
    border: painted.find(p => p.border !== "")?.border ?? "",
    opacity: primary?.opacity ?? 1,
    isMulticolor: colors.length > 1,
    colors: Object.freeze(colors),
  });
};

export { readLayerPaint };
export type { LayerPaint };
