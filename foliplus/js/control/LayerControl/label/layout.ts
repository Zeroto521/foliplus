// control/LayerControl/label/layout — the decision side of the canvas label renderer
// LayerControl label layout — the decision side of a canvas label renderer.
//
// A canvas renderer cannot be unit-tested in jsdom, so everything that decides
// what to draw is pulled out of it: turn a feature's anchor and label text into
// a pixel box, cull to the viewport, and plan collisions. The renderer only
// executes the returned instructions — positioning the text, applying the halo —
// which leaves the whole decision side testable without a canvas.
//
// Boxes are *estimated*, not measured: measuring needs a canvas context. A label
// is one line of `text` in the shared label font, so its box is derived from the
// token sizes and the text length. Culling and collision only need a
// conservative footprint — a slightly wide box keeps a label, a slightly narrow
// one may hide it.
import { type Box, planVisible, withinRect } from "#core/label/index.js";

/** The label typography the renderer will apply; taken from the shared --foliplus-label-*
 *  tokens by the renderer and handed in as plain numbers. */
interface LabelSpec {
  fontFamily: string;
  fontSize: number;
  fontWeight: string;
  /** Halo stroke width (the shared --foliplus-label-halo-width). The box must grow by
   *  it, or two labels whose text is clear of each other still have their black
   *  halos overlap into a smudge when the map is zoomed out. */
  haloWidth: number;
  /** Point leaves: the box's top edge sits this far below the marker. */
  pointOffsetY: number;
  /** Shape leaves: the box is centered on the anchor (offset 0). */
  shapeOffsetY: number;
}

/** One label the renderer is asked to place. */
interface LabelCandidate {
  /** Opaque to the planner; the caller keeps whatever identity it needs. */
  id: string;
  text: string;
  /** The feature's anchor in container pixels. */
  anchor: { x: number; y: number };
  /** Point vs shape: decides both the vertical offset and the centring. */
  isAtPoint: boolean;
  /** 0–100; the lowest values drop out first under collision. */
  priority: number;
}

/** A label with its screen box and how the renderer should center its text. */
interface PlannedLabel extends LabelCandidate {
  box: Box;
}

/** Full-width glyphs: CJK ideographs, kana, Hangul, fullwidth forms. */
const WIDE_GLYPH_RE =
  /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/;

/** Approximate width of one line of text in the label font. Only a footprint
 *  for culling and collision — the renderer draws from the box's geometry.
 *
 *  Per-character rather than a flat factor: a full-width glyph is about one em
 *  where Latin digits and letters average ~0.6em, so a flat 0.6 under-measures
 *  a Chinese label by nearly half and would let it collide unseen. */
const estimateTextWidth = (text: string, fontSize: number): number => {
  let em = 0;
  for (const ch of text) em += WIDE_GLYPH_RE.test(ch) ? 1 : 0.6;
  return em * fontSize;
};

/** The box a label will occupy in container pixels, including its halo. The
 *  halo is the black stroke the canvas draws around the text, so it is part of
 *  the label's visual footprint — a box that stops at the glyphs would let two
 *  halos overlap into a dark smudge while both labels survive.
 *
 *  point leaves: horizontally centered on the marker, its top edge `pointOffsetY`
 *  below it — the [0, -10] relationship the DOM labels use.
 *  shape leaves: centered on the anchor in both axes.
 *  Both are centered horizontally: text extends from the anchor left and right. */
const layoutLabel = (label: LabelCandidate, spec: LabelSpec): PlannedLabel => {
  const w = estimateTextWidth(label.text, spec.fontSize) + 2 * spec.haloWidth;
  const h = spec.fontSize + 2 * spec.haloWidth;
  // The halo grows the box symmetrically around the *text center*, so the
  // renderer can keep using the box center as the text center: the point
  // label's box top moves up by the halo it now extends below the text.
  const box: Box = label.isAtPoint
    ? {
        x: label.anchor.x - w / 2,
        y: label.anchor.y + spec.pointOffsetY - spec.haloWidth,
        w,
        h,
      }
    : { x: label.anchor.x - w / 2, y: label.anchor.y - h / 2, w, h };
  return { ...label, box };
};

/**
 * Which of the candidates to draw, and where — the full decision pipeline:
 * lay out → cull to the viewport → plan collisions. The caller then renders the
 * survivors and is responsible for supplying the *right* viewport: the live one
 * normally, never during an export (see core/labelCollision's withinRect).
 *
 * The default `overlap` is 0.5, not labelCollision's 0.75: the boxes already
 * include the halo, so "half the visual footprint covered" is already a heavy
 * collision — and it is the density that zooming out creates, where the old
 * bar was letting neighboring labels keep their smudged overlap.
 *
 * Results are returned in input order, so the caller can pair each surviving
 * label with its feature without bookkeeping.
 */
const planLabelLayout = (
  labels: readonly LabelCandidate[],
  spec: LabelSpec,
  viewport: Box,
  overlap: number = 0.5,
): PlannedLabel[] => {
  const placed = labels.map(label => layoutLabel(label, spec));
  const survivors = planVisible(withinRect(placed, viewport), overlap);
  return placed.filter(label => survivors.has(label));
};

export { layoutLabel, planLabelLayout };
export type { LabelCandidate, LabelSpec, PlannedLabel };
