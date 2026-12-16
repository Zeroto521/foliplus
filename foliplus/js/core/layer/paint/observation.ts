// core/layer/paint/observation — the one paint observation every consumer reads.
//
// Three questions used to be answered by three unsynchronised reads: what colour
// does this layer draw (`readLayerPaint`), is it painting on screen right now
// (`paintProjection` over a hand-assembled factor record), and who owns that
// paint (the style snapshot's provenance). They describe the same phenomenon at
// three depths, so a consumer that needed two of them re-derived one: the
// basemap attribution read the zoom gate and forgot opacity, the hatch read
// opacity and hard-coded the container, and no reader could say where a colour
// came from.
//
// This module is the composition point. It takes the facts its caller gathered,
// reads the paint value once, and attaches the style snapshot's provenance - it
// never re-derives a factor, a colour, or a source. The caller stays thin:
// `control/LayerControl/ui/paintAdapter` gathers the factors from the panel
// and the map, and every consumer reads the same observation.
//
// Provenance is read off `LayerStyleSnapshot.provenance` instead of being
// recomputed: the dimension registry's default `valueSource` is the one place
// that answers "who set this", so a second derivation here would be the exact
// drift this module exists to remove.
import { STYLE_PROVENANCE } from "../const.js";
import type { LayerStyleSnapshot, StyleProvenance } from "../query/type.js";
import { type VisibilityFactors, paintProjection } from "../visibility.js";
import { type LayerPaint, readLayerPaint } from "./read.js";

/** The channels a paint observation reports a source for: the two paint faces a
 *  layer can carry, the marker icon, and the whole-layer opacity. */
type PaintChannel = "fill" | "border" | "icon" | "opacity";

/** Everything one read answers about a layer's paint: the visibility facts that
 *  produced the verdict, the verdict itself, the effective values, and who owns
 *  each channel. `factors` is null when the caller could not gather them (no
 *  panel yet, an unregistered id) - then `paints` is false and no verdict is
 *  invented. */
interface PaintObservation {
  factors: VisibilityFactors | null;
  paints: boolean;
  paint: LayerPaint;
  style: LayerStyleSnapshot | null;
  source: Record<PaintChannel, StyleProvenance>;
}

// INVARIANT: `paint` is orthogonal to `factors` / `style` — it comes only from
// the layer tree via `readLayerPaint`, never from visibility or provenance.
// Omitting factors/style (or passing null) keeps the same paint. If a future
// change makes the painted colour follow visibility, that is a semantic change
// to this read surface, not a defaulting detail.

const NO_SOURCE: Record<PaintChannel, StyleProvenance> = {
  fill: STYLE_PROVENANCE.NONE,
  border: STYLE_PROVENANCE.NONE,
  icon: STYLE_PROVENANCE.NONE,
  opacity: STYLE_PROVENANCE.NONE,
};

/** The resolved opacity of one layer, from the four inputs every read path has:
 *  a live focus, the user's intent, the author's declaration, and the author
 *  default on the registry record. Focus wins (the spotlight paints at full
 *  strength); then the user's stored value; then the author's declaration; then
 *  the registry default; then 1.
 *
 *  `declared` is a thunk so a call path pays for the declaration parse only when
 *  the user has not overridden the value - the same laziness the inline `??`
 *  chain had, now with one body instead of two. */
const resolvePaintOpacity = (input: {
  focused: boolean;
  intent: number | undefined;
  declared: () => number | undefined;
  authorDefault: number | undefined;
}): number => {
  if (input.focused) return 1;
  if (typeof input.intent === "number") return input.intent;
  return input.declared() ?? input.authorDefault ?? 1;
};

/** Compose one observation. Pure: it reads the layer tree (through
 *  `readLayerPaint`) and nothing else - no map, no DOM, no store. */
const observePaint = (input: {
  factors?: VisibilityFactors | null;
  layer: unknown;
  style?: LayerStyleSnapshot | null;
}): PaintObservation => {
  const factors = input.factors ?? null;
  const style = input.style ?? null;
  return {
    factors,
    paints: factors ? paintProjection(factors) : false,
    paint: readLayerPaint(input.layer),
    style,
    source: style
      ? {
          fill: style.provenance.fill ?? STYLE_PROVENANCE.NONE,
          border: style.provenance.border ?? STYLE_PROVENANCE.NONE,
          icon: style.provenance.icon ?? STYLE_PROVENANCE.NONE,
          opacity: style.provenance.opacity ?? STYLE_PROVENANCE.NONE,
        }
      : NO_SOURCE,
  };
};

export { observePaint, resolvePaintOpacity };
export type { PaintObservation };
