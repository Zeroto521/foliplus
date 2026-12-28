// control/HeatmapControl/render/draw — pure draw helpers for hexagon fill/stroke
import type { HexFeature } from "../type.js";
import { drawAlpha, getLayerAlpha, withCanvasLayerAlpha } from "#core/layer/index.js";
import { SCHEME_FALLBACK_COLOR } from "#core/value/index.js";
import type { NumberStyle } from "#foliplus/config-schema.js";
import { formatLabelNumber } from "#platform/format.js";
import {
  type CanvasLabelStyle,
  drawCanvasLabel,
  prepareCanvasLabel,
  resolveCanvasLabelStyle,
} from "#ui/index.js";

// and value labels. No `this` dependency: map and style values are passed
// in explicitly.

/** The projection transform one redraw runs under: zoom, container size,
 *  pixel origin and pane offset. Any change moves every projected point, so
 *  it is the cache key's whole content. Container points are CSS pixels, so
 *  the device pixel ratio is deliberately absent: it changes the backing
 *  store, not the coordinates drawn into it. */
const projectionKey = (map: L.Map): string => {
  const size = map.getSize();
  const origin = map.getPixelOrigin();
  const pane = map.containerPointToLayerPoint([0, 0]);
  return `${map.getZoom()}|${size.x}x${size.y}|${origin.x},${origin.y}|${pane.x},${pane.y}`;
};

/** One feature's projected geometry for one view. Weak by feature: a rebuilt
 *  feature set (data/filter change) drops its entries with the objects, and
 *  the view key drops them when the map transform changes. Only projection
 *  output is stored - label paint (font, color) stays per call. */
type ContainerPoint = { readonly x: number; readonly y: number };
type ProjectedFeature = {
  readonly view: string;
  points?: readonly ContainerPoint[];
  centroid?: ContainerPoint;
};

const projectedFeatures = new WeakMap<HexFeature, ProjectedFeature>();

/** The entry for this feature and view, replacing a stale view's entry so the
 *  cache never answers with coordinates from a previous transform. */
const projectionOf = (feat: HexFeature, view: string): ProjectedFeature => {
  const cached = projectedFeatures.get(feat);
  if (cached?.view === view) return cached;
  const fresh: ProjectedFeature = { view };
  projectedFeatures.set(feat, fresh);
  return fresh;
};

/** Draw a single hexagon polygon (fill + stroke).
 *  Declared fill/border opacity (CONFIG.fill_opacity / CONFIG.border_opacity)
 *  stacks multiplicatively with the layer alpha the opacity slider baked
 *  onto the canvas — do not write either one as a bare `globalAlpha`. */
const drawHexagon = (
  ctx: CanvasRenderingContext2D,
  feat: HexFeature,
  map: L.Map,
  view: string,
  borderWeight: number,
  borderColor: string,
  fillOpacity: number,
  borderOpacity: number,
) => {
  const projected = projectionOf(feat, view);
  const pts = (projected.points ??= feat.geometry.coordinates[0].map(p =>
    map.latLngToContainerPoint(L.latLng(p[1], p[0])),
  ));
  const layerAlpha = getLayerAlpha(ctx.canvas);
  // Both opacities are CONTRACT fields (see _config_fields), so the caller
  // passes the resolved numbers directly. The border branch only runs when
  // borderOpacity is > 0.
  const fillAlpha = fillOpacity;
  const borderAlpha = borderOpacity;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();
  ctx.fillStyle = feat.properties.fillColor || SCHEME_FALLBACK_COLOR; // eslint-disable-line @typescript-eslint/prefer-nullish-coalescing -- empty string should fall back
  ctx.globalAlpha = drawAlpha(fillAlpha, layerAlpha);
  ctx.fill();
  ctx.globalAlpha = 1;

  if (borderWeight > 0 && borderAlpha > 0) {
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = borderWeight;
    ctx.globalAlpha = drawAlpha(borderAlpha, layerAlpha);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
};

/** Resolve label styling from the shared --foliplus-label-* tokens. Runtime
 *  size/color override the token defaults so the panel and drawer can
 *  restyle hex labels without a CSS override. */
const resolveLabelStyle = (
  ctrl: HTMLElement,
  labelSize: number,
  labelColor: string,
): CanvasLabelStyle => {
  const base = resolveCanvasLabelStyle(ctrl);
  return {
    ...base,
    fontSize: labelSize,
    font: `${base.fontWeight} ${labelSize}px ${base.fontFamily}`,
    color: labelColor,
  };
};

/** Draw a formatted value label centered on the hexagon. */
const drawHexLabel = (
  ctx: CanvasRenderingContext2D,
  feat: HexFeature,
  style: CanvasLabelStyle,
  map: L.Map,
  view: string,
  labelFormat: NumberStyle,
) => {
  const centroid = feat.properties.centroid;
  if (!centroid) return;
  const projected = projectionOf(feat, view);
  const pt =
    projected.centroid !== undefined
      ? projected.centroid
      : (projected.centroid = map.latLngToContainerPoint(
          L.latLng(centroid[0], centroid[1]),
        ));
  // `pt` is always a ContainerPoint here: `latLngToContainerPoint` returns a
  // Point, so the projection is never falsy once the assignment above ran.
  const text = formatLabelNumber(
    feat.properties.value ?? 0,
    labelFormat,
    CONFIG.locale_code,
  );
  withCanvasLayerAlpha(ctx, () => {
    prepareCanvasLabel(ctx, style);
    drawCanvasLabel(ctx, text, pt.x, pt.y, style);
  });
};

export { drawHexagon, drawHexLabel, projectionKey, resolveLabelStyle };
