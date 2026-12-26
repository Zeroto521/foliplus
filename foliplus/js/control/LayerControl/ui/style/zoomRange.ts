// control/LayerControl/ui/style/zoomRange — zoom-range style control
// Zoom-range row: the shared dual-thumb slider + the current-zoom readout.
//
// The primitive owns both thumbs, the fill, the limit dots and the drag
// bubble (portaled to <body>, so the panel cannot clip it). This row adds the
// map's "where am I" readout and the out-of-range dimming, and turns thumb
// movement into live projection + a persisted intent.
//
// Used by both the delegated drawer and the label panel — the row is
// LayerControl-owned, gated by surface capability.
import {
  type VisibilityCommit,
  announceCommit,
  applyProjection,
  authorZoomBoundsForLayer,
} from "../apply.js";
import { INTENT, getIntent } from "../intent.js";
import { authorZoomRowRange } from "../projection.js";
import type { LayerUI } from "../surface.js";
import {
  defineDimension,
  getDimension,
  resetIntentKeys,
  writeIntentKeys,
} from "./dimensionRegistry.js";
import { STYLE_DIM_ATTR } from "./paintDimension.js";
import { capabilityGate } from "./styleCapability.js";
import { resetDimension, writeDimension } from "./styleDimensionWriter.js";
import { type AuthorZoomRange, DIM } from "#core/layer/index.js";
import { dom } from "#platform/dom.js";
import { PANEL_CLASS, Slider, sliderOf } from "#ui/index.js";
import * as CONST from "#control/LayerControl/const.js";
import { writeIntent } from "#control/LayerControl/domain/intentWrite.js";

/** Whether the layer's surface can honestly carry a zoom-range write.
 *  Pure capability check: capabilities.zoomRange !== "none".
 *
 *  The zoomRange capability is derived at the surface (see
 *  detectCapabilities in core/layer/runtime/layerSurface.ts). MarkerCluster
 *  and ImageOverlay declare "none" — a row that persists a value
 *  the write cannot apply is a lie that survives reload. The color
 *  basemap declares "pane" (the executor's visible op is the
 *  carrier, same as every other surface). No isColorBasemap
 *  special-case, no group exemption: capability alone decides. */
const layerCanZoomRange = capabilityGate(DIM.ZOOM_RANGE);

/** The current level's label is hidden when it would sit closer than this
 *  (percentage points) to either end, where the limit's own number already
 *  says it. */
const LABEL_MIN_GAP_PCT = 12;

/** The slider inside a zoom-range row. */
const sliderOfRow = (row: HTMLElement): Slider | undefined =>
  sliderOf(
    row.querySelector<HTMLElement>(`.${CONST.CLASSES.STYLE_ZOOM_RANGE_CONTROL}`),
  );

/** Update the zoom-range row's visual state: thumb positions, limit dots,
 *  the current-zoom readout, and the out-of-range dimming. Does not write to
 *  the map or persistence — that is the commit pass's job. Pass the live
 *  thumb values so the row can update before the change is committed.
 *
 *  The drag bubble shows the value being moved; the numbers under the rail
 *  belong to the marks that cannot move (the map's two limits) and to the
 *  current level, which is a readout, not a control. */
const syncZoomRangeRow = (
  ui: LayerUI,
  layerId: string,
  row: HTMLElement,
  liveRange?: [number, number],
): void => {
  const [mapMin, mapMax] = authorZoomBoundsForLayer(ui, layerId);
  const stored = getIntent(ui, layerId, INTENT.ZOOM_RANGE);
  const layerInfo = ui.c.layerRegistry.get(layerId);
  // Only look up the declaration when the user has no range: the row's
  // author mode is the fallback, not a second source to compare against.
  const author = stored ? undefined : authorZoomRowRange(ui, layerInfo);
  const [min, max] = liveRange
    ? clampEndpoints(liveRange, mapMin, mapMax)
    : rowEndpoints(stored, author, mapMin, mapMax);
  const current = ui.c.map.getZoom();

  const slider = sliderOfRow(row);
  if (slider) {
    slider.setValue([min, max], { silent: true });
    slider.setMarks([
      { at: mapMin, tone: "limit" },
      { at: mapMax, tone: "limit" },
      { at: current, tone: "current" },
    ]);
    slider.setCurrent({
      at: current,
      text: String(current),
      hideGapPct: LABEL_MIN_GAP_PCT,
    });
  }

  // Out-of-range: dim the row when the current zoom falls outside [min, max].
  const outOfRange = current < min || current > max;
  row.classList.toggle(CONST.CLASSES.STYLE_ZOOM_RANGE_OUT_OF_RANGE, outOfRange);
  row.title = outOfRange
    ? ui.T("style_zoom_range_out_of_range").replace("{zoom}", String(current))
    : ui.T("style_zoom_range_current").replace("{zoom}", String(current));
};

/** Resolve a stored [lo, hi] into the map's available band, always ordered.
 *  The stored choice wins (never locks the user), so it is only clamped into
 *  the map's rail. If the stored band lies entirely outside the map the two
 *  ends collapse onto the nearer map end — a degenerate point — so the model
 *  and the slider agree (both ordered, both inside [mapMin, mapMax]); the
 *  layer's actual visibility still comes from the projection, which hides it
 *  when no zoom can land inside the stored range. */
const clampEndpoints = (
  stored: [number, number] | undefined,
  mapMin: number,
  mapMax: number,
): [number, number] => {
  if (!stored) return [mapMin, mapMax];
  const lo = Math.min(stored[0], stored[1]);
  const hi = Math.max(stored[0], stored[1]);
  const min = Math.max(lo, mapMin);
  const max = Math.min(hi, mapMax);
  if (min <= max) return [min, max];
  // Band entirely below the map: pin to the floor. Entirely above: pin to the
  // ceiling. (A band that straddles the whole map clamps to the full rail and
  // stays ordered, so it never reaches this branch.)
  return hi <= mapMin ? [mapMin, mapMin] : [mapMax, mapMax];
};

/** Resolve the row's [min, max] endpoints.
 *
 *  The stored choice wins (clamped + ordered via clampEndpoints — the user's
 *  persisted choice is never a lock). Without a stored range, the author's
 *  declared range is the row's starting value (the declaration is only a
 *  default, so a usable declaration seeds the row); a declaration that cannot
 *  meet the map is treated as undeclared (authorZoomRowRange → undefined), so
 *  the row opens on the map's full range. A layer that declared nothing also
 *  opens on the full map range. Reset clears the intent, landing on the same
 *  fallback.
 *
 *  The author mode is why Reset lands on the declaration instead of the map's
 *  full range — the declaration is the author's default, and Reset returns to
 *  it. */
const rowEndpoints = (
  stored: [number, number] | undefined,
  author: AuthorZoomRange | undefined,
  mapMin: number,
  mapMax: number,
): [number, number] => {
  if (stored) return clampEndpoints(stored, mapMin, mapMax);
  if (author) {
    const lo = Math.max(author.min, mapMin);
    const hi = Math.min(author.max, mapMax);
    if (lo <= hi) return [lo, hi];
    // A declaration entirely outside this layer's own rail (its
    // `options.minZoom/maxZoom`, narrower than the map) collapses onto the
    // nearest bound: the slider cannot draw a value the rail cannot reach.
    const point = Math.min(Math.max(author.min, mapMin), mapMax);
    return [point, point];
  }
  return [mapMin, mapMax];
};

/** Build the zoom-range form row: a dual-thumb slider with the map's current
 *  zoom as a readout mark.
 *
 *  Initial values come from the layer's zoomRange intent (the persisted
 *  choice), clamped to the map's current [min, max]. When no range is stored,
 *  the author's declared range is used; a layer that declared nothing opens on
 *  the full map range. Reset clears the intent, so it lands on the same
 *  fallback. */
const buildZoomRangeRow = (ui: LayerUI, layerId: string): HTMLElement => {
  const [mapMin, mapMax] = authorZoomBoundsForLayer(ui, layerId);
  const stored = getIntent(ui, layerId, INTENT.ZOOM_RANGE);
  const author = stored
    ? undefined
    : authorZoomRowRange(ui, ui.c.layerRegistry.get(layerId));
  const [min, max] = rowEndpoints(stored, author, mapMin, mapMax);
  const current = ui.c.map.getZoom();

  // The primitive adds .foliplus-slider itself; the row only names its hook.
  const host = dom.el("div", {
    class: CONST.CLASSES.STYLE_ZOOM_RANGE_CONTROL,
  });
  const row = dom.el(
    "div",
    {
      class: `${PANEL_CLASS.FORM_ROW} ${CONST.CLASSES.STYLE_ZOOM_RANGE_ROW}`,
      [STYLE_DIM_ATTR]: DIM.ZOOM_RANGE,
    },
    dom.el("label", { class: PANEL_CLASS.FORM_LABEL }, ui.T("style_zoom_range")),
    dom.el("div", { class: PANEL_CLASS.FORM_CONTROL }, host),
  );

  new Slider(host, {
    min: mapMin,
    max: mapMax,
    step: 1,
    value: [min, max],
    label: ui.T("style_zoom_range"),
    labels: [ui.T("style_zoom_range_min"), ui.T("style_zoom_range_max")],
    values: { min: String(mapMin), max: String(mapMax) },
    marks: [
      { at: mapMin, tone: "limit" },
      { at: mapMax, tone: "limit" },
      { at: current, tone: "current" },
    ],
    current: {
      at: current,
      text: String(current),
      hideGapPct: LABEL_MIN_GAP_PCT,
    },
    input: value => {
      const [lo, hi] = value as [number, number];
      applyZoomRangeLive(ui, layerId, row, lo, hi);
    },
    change: () => commitZoomRange(ui, layerId),
  });

  syncZoomRangeRow(ui, layerId, row);
  return row;
};

/** Live pass: update the map and visual state without persisting. Called on
 *  every input while a thumb moves, so the layer responds in real time — the
 *  slider is a live preview, not a deferred commit. Value-only write
 *  (setValue) — provenance marks on the commit pass. */
const applyZoomRangeLive = (
  ui: LayerUI,
  layerId: string,
  row: HTMLElement,
  min: number,
  max: number,
): void => {
  const layerInfo = ui.c.layerRegistry.get(layerId);
  if (!layerInfo) return;
  writeIntent(ui.intentStore, {
    op: "setValue",
    id: layerId,
    key: INTENT.ZOOM_RANGE,
    value: [min, max],
  });
  syncZoomRangeRow(ui, layerId, row, [min, max]);
  // Announce last: the row chrome above is already settled, so a subscriber
  // that re-enters sees the dragged value, not a mid-drag row.
  announceCommit(ui, applyProjection(ui, layerId));
};

/** Commit pass: persist the zoom range to localStorage. The value and the
 *  map state are already updated by applyZoomRangeLive; this records the
 *  override through the descriptor write (cohesive set + save). */
const commitZoomRange = (ui: LayerUI, layerId: string): void => {
  writeDimension(DIM.ZOOM_RANGE, ui, layerId, {});
};

/** Reset one layer's zoom range to the full map range and drop its override.
 *  Owns the full operation boundary: intent + projection land inside the
 *  descriptor, the row chrome (fill, values, out-of-range state) is refreshed
 *  here, and only then does the notify go out — a subscriber that re-enters
 *  reads the settled row, not a stale "out of range" face. Pass
 *  `publish = false` from the panel's whole-operation Reset, which owns the
 *  single notify after the panel is closed. */
const resetLayerZoomRange = (
  ui: LayerUI,
  layerId: string,
  publish = true,
): VisibilityCommit | null | void => {
  const layerInfo = ui.c.layerRegistry.get(layerId);
  if (!layerInfo) return;
  const delta = resetDimension(DIM.ZOOM_RANGE, ui, layerId) ?? null;
  // Refresh the row's visual state (fill, values, out-of-range) before the
  // notify below. A reset can still land after a competing teardown took the
  // panel — a scheduled reset, or a panel whose control was destroyed — so the
  // lookup tolerates a missing container instead of dereferencing null.
  const panel = ui.uiContainer?.querySelector(
    `.${CONST.CLASSES.STYLE_PANEL}`,
  ) as HTMLElement | null;
  const row = panel?.querySelector(
    `.${CONST.CLASSES.STYLE_ZOOM_RANGE_ROW}`,
  ) as HTMLElement | null;
  if (row) syncZoomRangeRow(ui, layerId, row);
  if (publish) announceCommit(ui, delta);
  return delta;
};

/** Register zoom range as a per-layer dimension. The descriptor owns the
 *  intent+persist slots. Live preview stays value-only until commit. */
const ZOOM_RANGE_DIMENSION = defineDimension<{ min: number; max: number }>({
  key: DIM.ZOOM_RANGE,
  gate: layerCanZoomRange,
  snapshot: (ui, layerId) => {
    const v = getDimension<{ min: number; max: number }>(DIM.ZOOM_RANGE)?.value(
      ui,
      layerId,
    );
    return v ? { zoomRange: v } : undefined;
  },
  value: (ui, layerId) => {
    const layerInfo = ui.c.layerRegistry.get(layerId);
    if (!layerInfo) return undefined;
    const [mapMin, mapMax] = authorZoomBoundsForLayer(ui, layerId);
    const stored = getIntent(ui, layerId, INTENT.ZOOM_RANGE);
    const author = stored ? undefined : authorZoomRowRange(ui, layerInfo);
    const [min, max] = rowEndpoints(stored, author, mapMin, mapMax);
    return { min, max };
  },
  row: buildZoomRangeRow,
  /** Intent+persist + projection. Empty patch commits an already-written
   *  live preview (mark current intent); {min,max} writes then marks. */
  write: (ui, layerId, patch) => {
    const min = patch?.min;
    const max = patch?.max;
    if (min !== undefined && max !== undefined) {
      void writeIntentKeys(ui, layerId, [[INTENT.ZOOM_RANGE, [min, max]]]);
    } else {
      const stored = ui.intentStore.get(layerId, INTENT.ZOOM_RANGE);
      if (!stored) return;
      void writeIntentKeys(ui, layerId, [[INTENT.ZOOM_RANGE, stored]]);
    }
    const layerInfo = ui.c.layerRegistry.get(layerId);
    if (!layerInfo) return;
    // The commit pass owns its own notify: the intent write above is the only
    // side effect, so the delta goes out on the projection it just ran.
    announceCommit(ui, applyProjection(ui, layerId));
    // Zoom range is a map-membership dimension, not a style face: it
    // deliberately does not broadcast LAYER_STYLE_CHANGED (see styleBag.test.ts).
    // An open style drawer still re-evaluates its Reset on this commit — the
    // provenance marker lands here, not on the value-only live drag — so the
    // panel's own hook is called instead.
    ui.overlayPanel.styleResetSync?.();
  },
  /** Cohesive reset: clear the override, save, re-project. Returns the delta
   *  without announcing — the complete reset entry (`resetLayerZoomRange`)
   *  owns the notify so it can refresh row chrome first. */
  reset: (ui, layerId) => {
    resetIntentKeys(ui, layerId, [INTENT.ZOOM_RANGE]);
    const layerInfo = ui.c.layerRegistry.get(layerId);
    if (!layerInfo) return;
    return applyProjection(ui, layerId);
  },
  /** No content-change replay: zoom range is a visibility gate over zoom
   *  level, not a per-leaf write — the zoom-end projection sweep owns it. */
  contentChange: { kind: "none" },
});

export { resetLayerZoomRange, syncZoomRangeRow, ZOOM_RANGE_DIMENSION };
