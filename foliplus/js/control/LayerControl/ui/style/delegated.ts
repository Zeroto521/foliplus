// control/LayerControl/ui/style/delegated — delegated style application for heatmap and measure labels
// Delegated style panel — for layers that own their style via the styleApply
// hook (third-party canvas layers: heatmap, measure). Writes go through
// the setStyle contract; live values still come from the component's
// styleProvider read seam (the deprecated boundary: read-only, never a write
// channel), while the border swatch reads the public getStyle snapshot. This
// drawer holds no second value and calls no per-key setter. Moved verbatim from
// ui/style.ts. Owns the delegation probe used by the ⋮ menu, and the
// "Label" drawer that layers their own setters alongside LayerControl's
// opacity / zoom-range rows.
import type { LayerUI } from "../surface.js";
import { bindBorderRowShell, buildBorderRowShell } from "./border.js";
// The delegated drawer's Layer-row order comes from the shared table
// (dimTable.ts) — the single source of which dims are LayerControl-owned.
import { DELEGATED_DIM_ORDER } from "./dimTable.js";
import { appendResetFooter } from "./frame.js";
import { gatedRows } from "./registry.js";
import type { LabelConfig } from "#core/layer/index.js";
import { ensureOverlayRegistry } from "#core/overlay/index.js";
import { isString } from "#core/value/index.js";
import { dropdownSurface } from "#platform/fullscreen.js";
import {
  BORDER_WEIGHT,
  type LabelStyleValues,
  PANEL_CLASS,
  createRowPanel,
  dropdownOverlay,
  renderLabelControls,
} from "#ui/index.js";
import * as CONST from "#control/LayerControl/const.js";
import * as SVGs from "#control/LayerControl/icon.js";

/** The vocabulary the old per-key setter map declared. A provider that is
 *  absent or not ready yet still owns these controls, so it declares the full
 *  set rather than silently erasing the drawer. */
const DELEGATED_KEYS: readonly string[] = [
  "labelShow",
  "labelColor",
  "labelSize",
  "labelFormat",
  "labelCollide",
  "borderColor",
  "borderWeight",
];

/** Read the component's retained provider seam. An object (even empty) is the
 *  declaration of which controls exist; undefined means "not ready", which
 *  falls back to the whole delegated vocabulary instead of a phantom empty
 *  panel. */
const providerValues = (
  ui: LayerUI,
  layerId: string,
): Record<string, unknown> | null => {
  const provider = ui.c.layerRegistry.get(layerId)?.styleProvider;
  if (typeof provider !== "function") return null;
  return (provider() ?? null) as Record<string, unknown> | null;
};

const declaredKeys = (values: Record<string, unknown> | null): Set<string> =>
  new Set(values ? Object.keys(values) : DELEGATED_KEYS);

/** Build the border-style row for a delegated layer (only HeatmapControl
 *  publishes border provisioning today). The row reads the effective values
 *  through LayerApi.getStyle and writes through the panel style entries — the same
 *  pair a host page uses — so the drawer and the public API cannot drift.
 *  Returns null when the layer publishes no delegated border. */
const buildDelegatedBorderRow = (ui: LayerUI, layerId: string): HTMLElement | null => {
  const values = ui.c.getStyle?.(layerId)?.border;
  const providerKeys = declaredKeys(providerValues(ui, layerId));
  const hasColor = providerKeys.has("borderColor");
  const hasWeight = providerKeys.has("borderWeight");
  if (!hasColor && !hasWeight) return null;

  const row = buildBorderRowShell({
    rowClass: PANEL_CLASS.FORM_ROW,
    label: ui.translate("border"),
    color: values?.color,
    weight: typeof values?.weight === "number" ? values.weight : BORDER_WEIGHT.DEFAULT,
    hasColorInput: hasColor,
    hasWeightInput: hasWeight,
    colorAria: ui._("foliplus.border_color"),
    weightAria: ui._("foliplus.border_weight"),
  });
  bindBorderRowShell(row, {
    onChangeColor: hasColor
      ? value => ui.c.setBorderFromPanel?.(layerId, { color: value })
      : undefined,
    onChangeWeight: hasWeight
      ? value => ui.c.setBorderFromPanel?.(layerId, { weight: value })
      : undefined,
  });
  return row;
};

/** Build the style panel DOM for a layer that delegates its style via
 *  styleApply (third-party canvas layers). Renders only the controls the
 *  component declares through its provider keys. Reset is present only when the layer also supplies
 *  styleDefaultsProvider (the Python CONFIG snapshot). Returns null when the layer has
 *  no delegation (falls through to the label panel). */
const renderDelegatedStylePanel = (
  ui: LayerUI,
  layerId: string,
): HTMLElement | null => {
  const layerInfo = ui.c.layerRegistry.get(layerId);
  if (typeof layerInfo?.styleApply !== "function") return null;

  // Both hooks re-read the registry instead of closing over the entry fetched
  // above: re-registering a layer swaps in a fresh LayerInfo object, so a
  // drawer left open across that swap must follow the new entry — and no-op
  // once its setters are gone.
  // The read side stays on the component's provider seam: it reports the
  // component's own live value, and undefined means "nothing to refresh"
  // rather than "reset every control to the resolved fallback".
  const labelValues = (): LabelStyleValues | undefined => {
    const values = providerValues(ui, layerId);
    return values ? (values as LabelStyleValues) : undefined;
  };
  const { root, refresh: baseRefresh } = renderLabelControls({
    values: labelValues,
    available: declaredKeys(providerValues(ui, layerId)),
    apply: patch => ui.c.setLabelFromPanel(layerId, patch as Partial<LabelConfig>),
    translate: ui._,
    // The format list portals out of the drawer; it must follow the surface
    // covering the trigger (native or pseudo fullscreen), like every other
    // migrated select.
    surface: dropdownSurface(ui.c.map.getContainer()),
    overlay: dropdownOverlay(ensureOverlayRegistry(ui.c.map)),
  });

  // Border row (HeatmapControl only today) — the component's own styling, so
  // it groups with the LayerControl-owned rows rather than as its own section.
  const borderRow = buildDelegatedBorderRow(ui, layerId);

  // No presentation control at all (a data-only setter such as the
  // aggregation field) means no drawer: the Layer section is
  // LayerControl-owned, but it is not a reason to open one.
  if (!root.children.length && !borderRow) return null;

  // Refresh label controls and (if present) the border inputs from the one
  // read surface (getStyle), skipping whatever is under activeElement.
  ui.overlayPanel.styleRefresh = () => {
    baseRefresh();
    if (!borderRow) return;
    const v = ui.c.getStyle?.(layerId)?.border;
    if (!v) return;
    const colorEl = borderRow.querySelector(
      "input[type=color]",
    ) as HTMLInputElement | null;
    if (colorEl && document.activeElement !== colorEl) {
      if (isString(v.color)) colorEl.value = v.color;
    }
    const numEl = borderRow.querySelector(
      "input[type=number]",
    ) as HTMLInputElement | null;
    if (numEl && document.activeElement !== numEl) {
      if (typeof v.weight === "number") numEl.value = String(v.weight);
    }
  };

  const { panel, content } = createRowPanel({
    cssClass: CONST.CLASSES.STYLE_PANEL,
    title: ui.translate("style_layer"),
    iconSvg: SVGs.ICON_STYLE,
    closeTitle: ui.translate("close_title"),
    iconClass: `${CONST.CLASSES.STYLE_ICON_CLASS} ${PANEL_CLASS.ICON}`,
  });

  // The shared renderer emits controls only, no headings — the panel owns the
  // section split and reads it as the label panel does: Layer on top,
  // Label below. The Layer rows run opacity, zoom range (border comes from
  // the delegated border row when the component publishes it, and
  // fill is never delegated). This is the label panel's
  // fill → border → opacity → zoom range with the fill and vector-border
  // slots absent.
  // Row-level capability gate (5.4): the opacity row only renders when the
  // surface can honestly carry the write. A layer with `opacity: "none"`
  // (MarkerCluster) would otherwise see a slider that writes nothing but
  // persists the value — a lie that survives reload (6.2).
  // Row iteration follows `DELEGATED_DIM_ORDER` (see the constant above) —
  // the same gate sweep the label panel uses. One collection decides
  // both the heading and the rows, so the two cannot drift. The
  // delegated-only border row is prepended before the registry sweep: it is
  // not a registry dimension for this drawer (it writes through the border entry, the
  // public sibling of the vector border descriptor).
  const rows = gatedRows(ui, layerId, DELEGATED_DIM_ORDER);
  if (borderRow || rows.length > 0) {
    if (borderRow) content.appendChild(borderRow);
    // Same bind contract as the label panel: build then bind, no re-lookup.
    // Delegated rows are opacity/zoomRange (no bind — Slider wires itself).
    for (const dim of rows) {
      const row = dim.row(ui, layerId);
      content.appendChild(row);
      dim.bind?.(ui, layerId, row);
    }
  }
  if (root.children.length) {
    content.appendChild(root);
  }

  // Reset only when the component published its Python CONFIG defaults.
  if (layerInfo.styleDefaultsProvider) appendResetFooter(ui, content);
  return panel;
};

export { DELEGATED_DIM_ORDER, renderDelegatedStylePanel };
