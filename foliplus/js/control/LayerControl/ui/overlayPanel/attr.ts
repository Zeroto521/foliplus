// control/LayerControl/ui/overlayPanel/attr — layer attributes panel
// LayerControl UI — Layer attributes panel.
import { ATTRS_ROW_WRAP_CHARS } from "../context.js";
import { displayName } from "../listPanel/rowView.js";
import type { LayerUI } from "../surface.js";
import { closeOverlays, subscribeLayerTearDown } from "../teardown.js";
import {
  SURFACE_KIND,
  clearSurface,
  openSurface,
  registerSurfaceCloser,
} from "./openSurface.js";
import { EVENTS } from "#core/event/index.js";
import { ROLE, countChildLayersOf, isGroupRow } from "#core/layer/index.js";
import { OVERLAY_EXCLUSIVE_GROUP } from "#core/overlay/index.js";
import { dom } from "#platform/dom.js";
import { NUMBER_FORMAT, formatNumber, formatTimestamp } from "#platform/format.js";
import { PANEL_CLASS, createRowPanel, pinRowPanel, unpinRowPanel } from "#ui/index.js";
import * as CONST from "#control/LayerControl/const.js";
import * as SVGs from "#control/LayerControl/icon.js";
import {
  type Dismiss,
  type PanelController,
  attachPanel,
  bindPanelPress,
  createPanel,
} from "#control/LayerControl/ui/panelController.js";
import * as Util from "#control/LayerControl/util.js";

/**
 * Open the attributes panel for a given layer row: display-only metadata
 * (name, provenance, feature count, last update, visibility) plus any
 * third-party `meta` entries passed to registerLayer.
 *
 * Rows are omitted when they carry no value — a panel is not padded with
 * "—". The color basemap is included (it carries no provider data, but the
 * fixed rows still read).
 */
const openAttrsPanel = (ui: LayerUI, item: HTMLElement) => {
  closeOverlays(ui);

  const layerId = item.getAttribute(CONST.DATA.LAYER_ID) ?? "";
  const isColor = layerId === CONST.SOLID_BASEMAP_ID;
  const layerInfo = ui.c.layerRegistry.get(layerId);

  // Row kind: a value that runs long (a URL source) drops below its label
  // and takes the full panel width instead of squeezing the label column.
  // Width is measured in the panel's own fixed type size, so a short
  // filename like `roads.shp` stays in the right-aligned value column.
  type AttrRow = [string, string, "wide" | ""];

  const isLong = (value: string): boolean => value.length > ATTRS_ROW_WRAP_CHARS;

  // Rows read the CURRENT registry entry, not the open-time snapshot: a
  // content change can move the layer's type, count or timestamps, and the
  // panel is a live view of one layer. `layerInfo` above stays the open-time
  // decision snapshot (header identity, whether the panel subscribes).
  const currentInfo = () => ui.c.layerRegistry.get(layerId);

  // One normalisation for the type word: a null/empty probe reads "unknown".
  // The row and the header glyph read the same helper, so they cannot disagree.
  const geometryTypeOf = (currentLayerInfo: ReturnType<typeof currentInfo>): string => {
    const raw = currentLayerInfo
      ? ui.c.surfaceFor(currentLayerInfo).geometryType()
      : null;
    return !raw ? "unknown" : raw;
  };

  const buildRows = (): AttrRow[] => {
    const currentLayerInfo = currentInfo();
    const rows: AttrRow[] = [];

    // Every row is built as label + resolved value; a row whose value is an
    // empty string is dropped. That covers both "no data registered" and
    // "updatedAt parses to nothing" — formatTimestamp returns "" for invalid
    // input, so an unparsable timestamp vanishes instead of leaving an
    // empty-value row.
    const addRow = (label: string, value: string, kind: AttrRow[2] = ""): void => {
      if (value) rows.push([label, value, kind]);
    };

    // Every field is listed by default; addRow drops a row whose value is
    // empty. The order mirrors how the layer row reads: type, feature count,
    // then provenance (source / created / updated).
    // Explicit no-carrier: color rows short-circuit above; a null here means
    // the entry declared no Leaflet layer (canvas/solid/custom), not a lazy miss.
    const layer = currentLayerInfo?.layer ?? null;
    // The surface is the authority for the geometry probe; reading it here is
    // the snapshot sync, not a second source of truth. The type word names the
    // single geometry family the layer's data leaves belong to: EMPTY means a
    // container with no data geometry; UNKNOWN means mixed families or
    // unrecognisable data — including any unrecognised leaf beside a recognised
    // family (there is no MIXED type). The feature count beside it stays the
    // geometry census of recognised geometry-family leaves regardless of which
    // type word is shown.
    const gtype = geometryTypeOf(currentLayerInfo);
    // A basemap has no data geometry, so name it by what it is rather than by
    // a geometry type it never had; a custom layer ships its own logo instead
    // of a geometry glyph — same rowView decision tree, same labels.
    const isBaseLayer = currentLayerInfo
      ? currentLayerInfo.role === ROLE.BASE
      : item.dataset.layerType === ROLE.BASE;
    const typeKey = isColor
      ? "type_color_map"
      : isBaseLayer
        ? "type_tile_map"
        : currentLayerInfo?.iconSvg
          ? "type_custom"
          : isGroupRow(currentLayerInfo, layer)
            ? "type_group"
            : `type_${gtype}`;
    addRow(ui.translate("attr_type"), ui.translate(typeKey));
    if (!isColor) {
      // The count is the layer's own unit and agrees with the row: a filtered
      // owner reports kept / total (2,500 / 6,000), an unfiltered one the single
      // count. Both numbers come from the same filterProvider model the row
      // reads — the panel invents no second count source.
      const model =
        currentLayerInfo && typeof currentLayerInfo.filterProvider === "function"
          ? currentLayerInfo.filterProvider()
          : null;
      const container = isGroupRow(currentLayerInfo, layer) ? layer : null;
      const count =
        container != null
          ? countChildLayersOf(container)
          : currentLayerInfo
            ? ui.c.getFeatureCount(layerId)
            : null;
      // The panel is the detail view, so counts are grouped (1,234) rather than
      // compacted — and `comma` defaults to one fraction digit, which would
      // render a whole number as "1,234.0", so pass 0 explicitly.
      const grouped = (n: number): string =>
        formatNumber(n, NUMBER_FORMAT.COMMA, ui.config.localeCode, 0);
      const value = model?.filter
        ? ui
            .translate("attr_feature_count_pair")
            .replace("{kept}", grouped(model.kept))
            .replace("{total}", grouped(model.total))
        : count == null
          ? ui.translate("attr_empty")
          : grouped(count);
      addRow(
        container != null
          ? ui.translate("attr_child_count")
          : ui.translate("attr_feature_count"),
        value,
      );
    }
    addRow(
      ui.translate("attr_source"),
      currentLayerInfo?.source ?? "",
      isLong(currentLayerInfo?.source ?? "") ? "wide" : "",
    );
    if (!isColor) {
      // First-registration time, recorded by the registry itself.
      addRow(
        ui.translate("attr_created_at"),
        formatTimestamp(currentLayerInfo?.registeredAt ?? ""),
      );
      addRow(
        ui.translate("attr_updated_at"),
        formatTimestamp(currentLayerInfo?.updatedAt ?? ""),
      );
    }
    return rows;
  };

  // Third-party meta rows continue the same list — no heading, no separator:
  // the panel is one flat column of facts, in the same order every time.
  // Dynamic `metaProvider` entries override static `meta` for the same key
  // (dynamic wins, static is fallback).
  const buildMetaRows = (): AttrRow[] => {
    const currentLayerInfo = currentInfo();
    const merged: Record<string, string | number> = {
      ...(currentLayerInfo?.meta ?? {}),
      ...(currentLayerInfo?.metaProvider?.() ?? {}),
    };
    return Object.entries(merged)
      .filter(([, v]) => v != null && v !== "")
      .map(([key, value]) => [
        key,
        typeof value === "number"
          ? formatNumber(
              value,
              NUMBER_FORMAT.COMMA,
              ui.config.localeCode,
              Number.isInteger(value) ? 0 : 1,
            )
          : String(value),
        "",
      ]);
  };

  const renderRow = ([label, value, kind]: AttrRow): HTMLElement =>
    dom.el(
      "div",
      {
        // Shared label/control geometry (common/panel.css), same as the
        // heatmap's form rows; the attrs class stays as the hook.
        class: [PANEL_CLASS.FORM_ROW, kind].filter(Boolean).join(" "),
      },
      // Label/value pair; `wide` drops the control onto its own line.
      dom.el("dt", { class: PANEL_CLASS.FORM_LABEL }, label),
      dom.el(
        "dd",
        {
          class: [PANEL_CLASS.FORM_CONTROL, kind].filter(Boolean).join(" "),
          title: value,
        },
        value,
      ),
    );

  const label = displayName(ui, layerId) || layerId;
  // iconSvg is the layer's own logo (basemaps and custom layers ship one);
  // otherwise fall back to the geometry glyph the layer row shows.
  const openLayer = layerInfo?.layer ?? null;
  const openGtype = geometryTypeOf(layerInfo);
  const typeSvg =
    layerInfo?.iconSvg ??
    (isColor
      ? SVGs.ICON_COLOR
      : openLayer
        ? Util.getTypeSVG(openGtype)
        : SVGs.ICON_UNKNOWN);

  // Shell (surface, header, content scroll) comes from the shared row-panel
  // factory, so this surface is built by the same code as the per-layer style
  // panel and neither can drift into a lookalike. Hover title is close_title
  // (Collapse), same as the main panel.
  const { panel, header, content } = createRowPanel({
    cssClass: CONST.CLASSES.ATTRS_PANEL,
    title: label,
    // The header names the layer; the dialog itself is named by what the
    // surface is, so a screen reader announces the panel, not the layer twice.
    ariaLabel: ui.translate("attributes_layer"),
    iconSvg: typeSvg,
    closeTitle: ui.translate("close_title"),
    iconClass: `${CONST.CLASSES.ATTRS_ICON} ${PANEL_CLASS.ICON}`,
  });
  // One flat list: third-party meta rows continue the same rhythm instead
  // of opening a second group, so the panel reads as one column of facts —
  // the same unheaded row flow the style panel uses.
  // The <dl> is the panel's stable list host for its whole life: a refresh
  // replaces its children, never the node itself. Capturing the node and
  // calling replaceWith on it (the old shape) detached it after the first
  // refresh, and every later replaceWith was a spec no-op.
  const dlEl = dom.el("dl");
  content.appendChild(dlEl);
  const refreshList = (): void => {
    dlEl.replaceChildren(...[...buildRows(), ...buildMetaRows()].map(renderRow));
  };
  refreshList();

  // Live update: subscribe to LAYER_CONTENT_CHANGED (filtered by layerId) so
  // every row refreshes from the current entry when the store mutates.
  if (!isColor && layerId && layerInfo?.metaProvider) {
    ui.overlayPanel.attrsUnsubscribe = ui.events.on(
      EVENTS.LAYER_CONTENT_CHANGED,
      ({ id }) => {
        if (id !== layerId) return;
        refreshList();
      },
    );
  }

  // An external delete retires the owned layer: the row (and its attrs
  // panel) is being removed. Close without flushing — there is nothing
  // to commit, the layer is gone.
  // Anchor-teardown contract (cross-panel): close on BOTH LAYER_RETIRED and
  // LAYER_DELETED — see subscribeLayerTearDown in teardown.ts.
  ui.overlayPanel.attrsTearDownUnsub = subscribeLayerTearDown(ui, layerId, () => {
    closeAttrsPanel(ui, false);
  });

  // Division of labour (single authority, no overlap): the PanelController
  // owns the dismissal contract (outside press, Escape, closeFromClick,
  // swallowPress, rank, exclusiveGroup, clearsCursorOnClose). "What is open"
  // lives in the one state machine (overlayPanel/openSurface.ts); the record
  // there carries the display handles (item / panel / layerId), and the detach
  // pipe is the *OverlayUnregister resource below (each close detaches exactly
  // once so the next open can re-attach). A controller is rebuilt per open, so
  // it is not a persistent handle.
  // The PanelController owns the dismissal contract: closeFromClick swallows
  // the close-button press and closes with focus restore, swallowPress keeps
  // a mousedown off the row's drag handler. The registry entry is generated
  // by attachPanel below.
  const controller: PanelController = createPanel({
    owner: "layer",
    localId: "attrs",
    exclusiveGroup: OVERLAY_EXCLUSIVE_GROUP.MAP_PANEL,
    clearsCursorOnClose: true,
    dismiss: { outsidePress: "mousedown" } satisfies Partial<Dismiss>,
    root: () => ui.overlayPanel.activeAttrsPanel?.panel ?? null,
    open: () => {
      item.style.position = "relative";
      item.appendChild(panel);
      pinRowPanel(panel, item);
    },
    close: ({ restoreFocus }) => {
      closeAttrsPanel(ui, restoreFocus);
      return true;
    },
  });

  // Header click dismisses, matching bindPanelToggle on the main panels.
  // The × sits inside the header, so one listener covers both. The press is
  // stopped here (the same guarantee as the ⋮ menu): closing the panel removes
  // it mid-dispatch, so the click would otherwise keep walking its original
  // path with no live control ancestor and land on the map.
  header.addEventListener("click", e => controller.closeFromClick(e));

  // The panel sits inside a draggable layer row: a press on the panel must
  // neither start a row drag nor inherit `user-select: none`. The mousedown is
  // stopped here (the row's own handlers live on the container), and which side
  // of the panel the press landed on is recorded by the overlay registry's
  // press dispatcher below — `dragstart` is dispatched on the draggable row, so
  // it cannot answer that.
  bindPanelPress(panel, controller);

  // Register the open surface with the per-map overlay registry. The
  // registry installs the document capture-phase mousedown listener for every
  // registered entry, so this panel no longer owns a document listener of its
  // own: the layer control's disableClickPropagation means bubble mousedown
  // never reaches document, and the registry's capture dispatcher is the one
  // place that answers "outside this panel".
  openSurface(ui, { kind: SURFACE_KIND.ATTRS, item, panel, layerId });
  // The PanelController owns this surface's dismissal contract and registry
  // identity; attachPanel turns it into the entry (id "layer.attrs") and
  // returns the detach, kept as the thin mirror the close path uses. One
  // controller per open keeps the entry's closures bound to the live panel
  // (the old register/unregister lifecycle); detach clears the attached
  // guard on close, so a reopen does not trip the duplicate-id throw.
  ui.overlayPanel.attrsOverlayUnregister = attachPanel(ui.c.map, controller);
  controller.open();
};

/** Close the attributes panel. setFocus = true returns focus to the row. */

const closeAttrsPanel = (ui: LayerUI, setFocus: boolean) => {
  const open = ui.overlayPanel.activeAttrsPanel;
  ui.overlayPanel.attrsOverlayUnregister?.();
  ui.overlayPanel.attrsOverlayUnregister = null;
  if (ui.overlayPanel.attrsUnsubscribe) {
    ui.overlayPanel.attrsUnsubscribe();
    ui.overlayPanel.attrsUnsubscribe = null;
  }
  ui.overlayPanel.attrsTearDownUnsub?.();
  ui.overlayPanel.attrsTearDownUnsub = null;
  if (!open) return;
  // Clear the state before removing the DOM: the removal can fire a focusout
  // that re-enters this close, and that pass must see no surface (the same
  // ordering the menu close needs for its focusout).
  clearSurface(ui, SURFACE_KIND.ATTRS);
  unpinRowPanel(open.item);
  open.panel.remove();
  if (setFocus) open.item.focus();
};

/**
 * Turn the layer's label into an inline editable input so the user can
 * rename it. Enter/blur commits (non-empty), Escape cancels.
 *
 * The input replaces only the label's text node (the `<label>` element
 * stays in place), so layout / keyboard cursor focus is preserved. A
 * trailing space in the committed name would otherwise render as a zero-width
 * gap, so the value is trimmed on commit.
 */

// The state machine's close dispatch for this kind. setFocus stays false:
// being replaced by another surface is not a user dismissal.
registerSurfaceCloser(SURFACE_KIND.ATTRS, ui => closeAttrsPanel(ui, false));

export { openAttrsPanel, closeAttrsPanel };
