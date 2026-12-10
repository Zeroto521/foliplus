// LayerControl UI — per-layer label style panel (entry module).
//
// Opened from a data layer's ⋮ menu. The panel is anchored to the layer's own
// row and built on the shared `foliplus-panel` vocabulary (header bar, content
// scroll, close affordance), exactly like the attributes panel. The shared
// pinRowPanel keeps the fixed-position card under that row while the list
// scrolls, so the whole card stays inside the viewport instead of being clipped
// by the list's scroll box.
//
// Split from ui/style.ts. Owns the panel assembly (renderStylePanel),
// the event-binding skeleton (openStylePanel) and the teardown
// (closeStylePanel). Row builders, the field cache and the delegated drawer
// live in ./label.ts, ./opacity.ts, ./zoomRange.ts, ./delegated.ts;
// frame-level helpers (reset footer, rail positioning) live in ./frame.ts.
import { NO_DELTA, type ProjectionDelta, notifyDelta } from "../apply.js";
import {
  clearSurface,
  openSurface,
  registerSurfaceCloser,
} from "../overlayPanel/openSurface.js";
import type { LayerUI } from "../surface.js";
import { closeOverlays, subscribeLayerTearDown } from "../teardown.js";
import { disposeBorderRow, resetLayerBorder } from "./border.js";
import { renderDelegatedStylePanel } from "./delegated.js";
import { disposeFillRow, resetLayerFill } from "./fill.js";
import { appendResetFooter } from "./frame.js";
import { resetLayerIcon, syncColorRowVisibility } from "./icon.js";
import { resetLayerIconColor } from "./iconColor.js";
import { layerFields, resetStyleLabel, syncFormatRow } from "./label.js";
import { resetLayerMarkerColor } from "./markerColor.js";
import { resetLayerOpacity } from "./opacity.js";
import { STYLE_DIM_ATTR } from "./paintDimension.js";
import { DIM_ORDER, LABEL_DIM_ORDER, gatedRows } from "./registry.js";
import { syncResetButton } from "./resetState.js";
import { resetLayerSize } from "./size.js";
import { flushStyleDimApplies } from "./styleBag.js";
import { styleCapability } from "./styleCapability.js";
import { resetLayerZoomRange, syncZoomRangeRow } from "./zoomRange.js";
import { EVENTS } from "#core/event/index.js";
import { resolveSelectedField } from "#core/label/index.js";
import {
  DIM,
  borderPatchFromProvider,
  labelPatchFromProvider,
} from "#core/layer/index.js";
import type { NumberStyle } from "#foliplus/config-schema.js";
import { normalizeHexColor } from "#platform/color.js";
import {
  LABEL_SIZE,
  PANEL_CLASS,
  bindLiveColor,
  bindLiveNumber,
  createRowPanel,
  finishPanelReset,
  finishSlidersIn,
  firstUsableControl,
  pinRowPanel,
  unpinRowPanel,
} from "#ui/index.js";
import * as CONST from "#control/LayerControl/const.js";
import * as SVGs from "#control/LayerControl/icon.js";
import {
  type Dismiss,
  type PanelController,
  attachPanel,
  bindPanelPress,
  createPanel,
} from "#control/LayerControl/ui/panelController.js";

/** Build the style panel DOM for a layer. Returns null when the layer owns
 *  neither a capable Label dimension nor a capable Layer dimension. */
const renderStylePanel = (ui: LayerUI, layerId: string): HTMLElement | null => {
  // Third-party canvas layers (heatmap, measure) declare their own controls
  // via styleApply — render those instead of the label panel.
  if (styleCapability(ui, layerId).styleDelegation) {
    return renderDelegatedStylePanel(ui, layerId);
  }
  // Both sections are discovered through the dimension registry: the Layer
  // section by `DIM_ORDER`, the Label section by `LABEL_DIM_ORDER` — one
  // gate pass per dimension, and the same rows that render also decide the
  // panel exists at all. A plain vector shape has no labelable content
  // (capability "none") but still owns the Layer section; a fielded layer
  // owns the Label section even when no Layer dimension applies. The ⋮ menu
  // enables Style on the same two signals — `layerCanLabel` IS the
  // label dimension's gate — so the panel honors them rather than
  // demanding both.
  const layerRows = gatedRows(ui, layerId, DIM_ORDER);
  const labelRows = gatedRows(ui, layerId, LABEL_DIM_ORDER);
  if (layerRows.length === 0 && labelRows.length === 0) return null;

  // Shell (surface, header, content scroll) comes from the shared row-panel
  // factory — the attributes panel's twin, built by the same code, so the
  // width, header and card chrome cannot drift from it.
  const { panel, content } = createRowPanel({
    cssClass: CONST.CLASSES.STYLE_PANEL,
    title: ui.T("style_layer"),
    iconSvg: SVGs.ICON_STYLE,
    closeTitle: ui.T("close_title"),
    iconClass: `${CONST.CLASSES.STYLE_ICON_CLASS} ${PANEL_CLASS.ICON}`,
  });
  // The Layer section renders only when the layer owns a capable dimension;
  // a layer without any of them reaches the panel for the Label section
  // alone. Layer comes first: it is the primary surface (what the user
  // drew), and the Label section is a decoration of it. High-frequency
  // operations lead. Row order inside each section is its declared order
  // array, never the registry's insertion order — registration order
  // tracks the ES module import graph (see the `DIM_ORDER` /
  // `LABEL_DIM_ORDER` comments in `./registry.js`). Neither group carries a
  // heading any more: the panel reads as one flat row list, and Layer before
  // Label is what document order alone conveys.
  // Each descriptor builds its row AND binds it: the panel hands the exact
  // element `row()` returned straight to the descriptor's `bind`, never a
  // class-based re-lookup — the #154 root cause (a reused STYLE_SIZE_ROW
  // matched the wrong row). A dimension that omits `bind` (opacity /
  // zoomRange wire their own controls inside `row()`) is left alone.
  for (const dim of layerRows) {
    const row = dim.row(ui, layerId);
    content.append(row);
    dim.bind?.(ui, layerId, row);
  }
  // The Label section's gate is a pure capability bit (layer exists +
  // `capabilities.label !== "none"`) — the labelable-fields probe that
  // keeps the row honest lives at the surface declaration edge, so the panel
  // never re-asks it here.
  for (const dim of labelRows) {
    const row = dim.row(ui, layerId);
    content.append(row);
    // Label stays panel-level: its color/size/format/field binding is the
    // panel's change delegation, not a row-local bind.
    dim.bind?.(ui, layerId, row);
  }
  appendResetFooter(ui, content);
  return panel;
};

/** Bind the panel DOM shared by an open and an in-place refresh. */
const bindStylePanel = (
  ui: LayerUI,
  layerId: string,
  panel: HTMLElement,
  controller: PanelController,
): void => {
  bindPanelPress(panel, controller);

  // Resolved once per bind: the change/click/zoom paths below only repaint it,
  // and a live drag can call the repaint on every frame.
  const resetButton = panel.querySelector<HTMLButtonElement>(
    `.${CONST.CLASSES.STYLE_RESET_BTN}`,
  );

  const delegated = styleCapability(ui, layerId).styleDelegation;
  // Label color/size commit live, same bindLive* recipe as the
  // heatmap panel and the delegated drawer.
  if (!delegated) {
    const colorEl = panel.querySelector(
      `.${CONST.CLASSES.STYLE_LABEL_COLOR_INPUT}`,
    ) as HTMLInputElement | null;
    if (colorEl) {
      bindLiveColor(colorEl, value => {
        ui.c.setLabel(layerId, { color: normalizeHexColor(value) });
      });
    }
    const sizeEl = panel.querySelector(
      `.${CONST.CLASSES.STYLE_LABEL_SIZE_INPUT}`,
    ) as HTMLInputElement | null;
    if (sizeEl) {
      bindLiveNumber(sizeEl, {
        min: LABEL_SIZE.SIZE_MIN,
        max: LABEL_SIZE.SIZE_MAX,
        fallback: LABEL_SIZE.SIZE_DEFAULT,
        onCommit: value => ui.c.setLabel(layerId, { size: value }),
      });
    }
  }

  // The slider rows wire their own live/commit callbacks when the primitive is
  // built, so the panel no longer translates input/change events into values.
  // What remains here is the label toggle and the delegated rows.

  panel.addEventListener("change", (event: Event) => {
    const t = event.target as HTMLElement;
    // Delegated label controls handle their own changes (stopPropagation on
    // the shared root). Only the label panel's changes reach here.
    if (delegated) return;
    if (
      t instanceof HTMLInputElement &&
      t.classList.contains(CONST.CLASSES.STYLE_TOGGLE_INPUT)
    ) {
      const show = t.checked;
      // Reveal / collapse the body under the toggle. No field is written here:
      // the picker already shows a concrete field, and leaving the stored value
      // untouched is what lets a fieldless config keep resolving to the layer's
      // default as its columns change.
      const body = panel.querySelector(
        `.${CONST.CLASSES.STYLE_BODY}`,
      ) as HTMLElement | null;
      if (body) body.classList.toggle(PANEL_CLASS.HIDDEN, !show);
      const fieldSel = panel.querySelector(
        `.${CONST.CLASSES.STYLE_FIELD_SELECT}`,
      ) as HTMLSelectElement | null;
      const cfg = ui.c.label.getConfig(layerId);
      const fields = layerFields(ui, layerId);
      const chosen = fieldSel?.value ?? cfg.field;
      const fmtRow = panel.querySelector(
        `.${CONST.CLASSES.STYLE_FORMAT_ROW}`,
      ) as HTMLElement | null;
      if (fmtRow) {
        syncFormatRow(fields, fmtRow, resolveSelectedField(chosen, fields));
      }
      ui.c.setLabel(layerId, { show });
    } else if (
      t instanceof HTMLInputElement &&
      t.classList.contains(CONST.CLASSES.STYLE_COLLIDE_INPUT)
    ) {
      ui.c.setLabel(layerId, { collide: t.checked });
    } else if (
      t instanceof HTMLSelectElement &&
      t.classList.contains(CONST.CLASSES.STYLE_FIELD_SELECT)
    ) {
      const fmtRow = panel.querySelector(
        `.${CONST.CLASSES.STYLE_FORMAT_ROW}`,
      ) as HTMLElement | null;
      if (fmtRow) {
        syncFormatRow(
          layerFields(ui, layerId),
          fmtRow,
          resolveSelectedField(t.value, layerFields(ui, layerId)),
        );
      }
      const fmtSel = panel.querySelector(
        `.${CONST.CLASSES.STYLE_FORMAT_SELECT}`,
      ) as HTMLSelectElement | null;
      ui.c.setLabel(layerId, {
        field: t.value,
        ...(fmtSel ? { format: fmtSel.value as NumberStyle } : {}),
      });
    } else if (
      t instanceof HTMLSelectElement &&
      t.classList.contains(CONST.CLASSES.STYLE_FORMAT_SELECT)
    ) {
      ui.c.setLabel(layerId, { format: t.value as NumberStyle });
    } else {
      return;
    }
    // A label write is the one style edit that does not publish
    // LAYER_STYLE_CHANGE (its owner keeps a separate config map), so the
    // footer's state is refreshed here.
    syncResetButton(ui, layerId, resetButton);
    // Only the label panel's change reaches here (delegated label controls
    // stop the shared root). Stop the change from bubbling to the map: a
    // change is not a click, so it would not dismiss the panel on its own,
    // but letting it escape would leak a stray change event onto the map.
    event.stopPropagation();
  });

  // Reset restores the default config and keeps the panel open (focus stays on
  // Reset); the header (or ×) closes — the same header-dismiss affordance the
  // attrs panel uses.
  panel.addEventListener("click", (event: Event) => {
    const t = event.target as HTMLElement;
    // A press inside the control must not reach the map as a click. The header
    // detaches the panel mid-dispatch, so the click would keep walking its
    // original path with no live control ancestor — swallow it here (the same
    // guarantee as the ⋮ menu and the other row panels). Reset no longer
    // detaches, but it still must not leak onto the map.
    const resetBtn = t.closest<HTMLElement>(`.${CONST.CLASSES.STYLE_RESET_BTN}`);
    if (resetBtn) {
      controller.swallowClick(event as MouseEvent);
      // The whole Reset is one operation: every dimension restores first, then
      // the delegated defaults (or the label config drop), then the shared
      // reset outcome applies (the panel stays open, focus on Reset), and only
      // then does the single notify go out. A notify fired by one dimension
      // mid-operation would hand a subscriber a half-restored panel.
      // Fill is LayerControl-owned on the label flavour only (the gate
      // excludes delegated layers).
      const moved: ProjectionDelta[] = [];
      // Vector-only faces. A delegated canvas layer (Heatmap / Measure) owns
      // none of them, so its Reset must not run traversal steps against a tree
      // it does not paint. Opacity, zoom range and the delegated defaults /
      // label config are shared below.
      const vectorSteps = delegated
        ? []
        : [
            // Fill, size and icon are LayerControl-owned: restore the author's
            // paint / radius / icons and drop the persisted values, so a reload
            // does not re-apply them.
            () => resetLayerFill(ui, layerId),
            () => resetLayerSize(ui, layerId),
            () => resetLayerIcon(ui, layerId),
            () => resetLayerIconColor(ui, layerId),
            () => resetLayerMarkerColor(ui, layerId),
            // Border is LayerControl-owned too: restore the author's stroke.
            () => resetLayerBorder(ui, layerId),
          ];
      finishPanelReset({
        // One step per dimension: a throwing face is logged and the rest of the
        // Reset still lands (and the panel still refreshes). A single opaque
        // closure used to bubble the first failure and leave every later
        // dimension unrestored — the panel kept painting the old values.
        restore: [
          ...vectorSteps,
          // Opacity and zoom range are LayerControl-owned in both flavours.
          // publish = false keeps their notify here, at the operation boundary.
          () => {
            const delta = resetLayerOpacity(ui, layerId, false);
            if (delta) moved.push(delta);
          },
          () => {
            const delta = resetLayerZoomRange(ui, layerId, false);
            if (delta) moved.push(delta);
          },
          () => {
            if (delegated) {
              // Hand the Python CONFIG defaults to the component's one style
              // write hook. The component owns the values — never write
              // localStorage or label config here.
              const layerInfo = ui.c.layerRegistry.get(layerId);
              const apply = layerInfo?.styleApply;
              const defaults = layerInfo?.styleDefaultsProvider?.() ?? {};
              if (apply && Object.keys(defaults).length > 0) {
                const label = labelPatchFromProvider(defaults);
                const border = borderPatchFromProvider(defaults);
                if (label || border) {
                  apply({
                    ...(label ? { label } : {}),
                    ...(border ? { border } : {}),
                  });
                }
              }
            } else {
              // Labels are a LayerControl-owned dimension too: the reset drops
              // the layer's config entry rather than writing the defaults back
              // in, so the author's declaration shows through again and the drop
              // is what gets persisted (a reload does not restore the choice).
              resetStyleLabel(ui, layerId);
            }
          },
        ],
        onError: (error, step) =>
          ui.log.warn(
            `style reset step ${step} failed for "${layerId}" — the remaining steps still ran`,
            error,
          ),
        close: closeStylePanel.bind(null, ui, true),
        refresh: () => refreshStylePanel(ui, layerId),
        // Reset may be disabled by its own outcome (the layer is back on the
        // declared style). A disabled button cannot take focus, so the
        // fallback is the panel's first usable control — the filter Clear's
        // rule, applied after the refresh replaced the panel.
        focus: () => {
          const livePanel = ui.overlayPanel.stylePanelEl;
          if (!livePanel) return null;
          const reset = livePanel.querySelector<HTMLButtonElement>(
            `.${CONST.CLASSES.STYLE_RESET_BTN}`,
          );
          if (reset && !reset.disabled) return reset;
          return firstUsableControl(livePanel);
        },
      });
      // One notify for the whole operation, merged across its dimensions and
      // resolved against the registry at publish time: if the entry is gone
      // by then, the lookup returns nothing and nothing goes out.
      const settled = moved.reduce<ProjectionDelta>(
        (acc, d) => ({
          wroteVisible: acc.wroteVisible || d.wroteVisible,
          intentMoved: acc.intentMoved || d.intentMoved,
        }),
        NO_DELTA,
      );
      notifyDelta(ui, ui.c.layerRegistry.get(layerId), settled);
      return;
    }
    if (t.closest(`.${PANEL_CLASS.HEADER}`)) {
      controller.closeFromClick(event as MouseEvent);
    }
  });

  // Register the open surface with the per-map overlay registry. The
  // registry owns the document capture-phase mousedown dispatcher, so this
  // panel no longer installs a document listener of its own. The drawer's
  // overlay includes the scheme picker's portalled list: it is mounted on
  // <body> to paint above the drawer, so it is outside the panel's subtree
  // while still being part of the interaction. A press there must not dismiss
  // the drawer — that press is what selects a color.
  // When a style value changes while this drawer is open — the component's own
  // panel, a delegated setter, or any external write — re-read the footer and
  // (delegated only) pull the fresh control values. The shared module's refresh
  // reads from styleProvider and writes every control, skipping the one under
  // activeElement. Synced here, at bind time, so an open panel starts from the
  // same predicate every later write re-evaluates.
  syncResetButton(ui, layerId, resetButton);
  // Zoom range commits are not LAYER_STYLE_CHANGE (they are a map-membership
  // concern); the descriptor calls this hook instead of broadcasting.
  ui.overlayPanel.styleResetSync = () => syncResetButton(ui, layerId, resetButton);
  ui.overlayPanel.styleUnsubscribe = ui.c.events.on(
    EVENTS.LAYER_STYLE_CHANGE,
    (payload: { id: string }) => {
      if (payload.id !== layerId) return;
      syncResetButton(ui, layerId, resetButton);
      ui.overlayPanel.styleRefresh?.();
    },
  );

  // An external delete retires the owned layer: the row (and its style
  // drawer) is being removed. Close the panel without committing — the
  // layer is gone, so there is no value to flush into it.
  // Anchor-teardown contract (cross-panel): close on BOTH LAYER_REMOVED and
  // LAYER_DELETED — see subscribeLayerTearDown in teardown.ts.
  ui.overlayPanel.styleRemovedUnsub = subscribeLayerTearDown(ui, layerId, () => {
    closeStylePanel(ui, false);
  });

  // While the panel is open, a zoom change must move the current-zoom marker
  // on the zoom-range row and refresh its out-of-range state. The map-level
  // zoomend handler (ui.onZoomEnd) drives the sweep; it calls this hook after
  // the sweep settles so the notify below reads the new chrome. The same
  // hook also serves basemap switches, which re-price every layer's range
  // without firing zoomend — see listPanel/visibility.js.
  const zoomRangeRow = panel.querySelector(
    `[${STYLE_DIM_ATTR}="${DIM.ZOOM_RANGE}"]`,
  ) as HTMLElement | null;
  if (zoomRangeRow) {
    ui.overlayPanel.styleZoomEndHandler = () => {
      if (zoomRangeRow.isConnected) syncZoomRangeRow(ui, layerId, zoomRangeRow);
    };
  }
};

/** Open the label style panel for a layer. The panel is anchored to the
 *  layer's own row — the same "drop below the trigger" rule the attributes
 *  panel uses — through the shared fixed-position pin, so it is not clipped by
 *  the row list's scroll box. */
const openStylePanel = (ui: LayerUI, layerId: string): void => {
  if (!layerId) return;

  // The row-lookup guard runs before teardown: an unknown id would clear
  // whatever the user had open and then fail to open anything. The panel
  // render stays after closeOverlays — `renderDelegatedStylePanel` sets
  // `ui.overlayPanel.styleRefresh` on this call, which `closeStylePanel` would wipe.
  const item = ui.uiContainer?.querySelector(
    `${CONST.SEL.LAYER_ITEM}[${CONST.DATA.LAYER_ID}="${CSS.escape(layerId)}"]`,
  ) as HTMLElement | null;
  if (!item) return;

  closeOverlays(ui);
  const panel = renderStylePanel(ui, layerId);
  if (!panel) return;

  // The panel sits inside a draggable layer row: a press on the panel must
  // neither start a row drag nor inherit `user-select: none` (attrs recipe).
  // The mousedown is stopped here; whether the press landed inside the panel is
  // recorded by the outside handler below, because `dragstart` is dispatched on
  // the draggable row and so cannot answer it.
  ui.overlayPanel.stylePanelEl = panel;
  // Division of labour (single authority, no overlap): the PanelController
  // owns the dismissal contract (outside press, Escape, closeFromClick,
  // swallowPress, rank, exclusiveGroup, clearsCursorOnClose). "What is open"
  // lives in the one state machine (overlayPanel/openSurface.ts); the record
  // there carries the display handles (item / panel / layerId), and the detach
  // pipe is the *OverlayUnregister resource below (each close detaches exactly
  // once so the next open can re-attach). A controller is rebuilt per open, so
  // it is not a persistent handle.
  const controller: PanelController = createPanel({
    owner: "layer",
    localId: "style",
    exclusiveGroup: "map:panel",
    clearsCursorOnClose: true,
    dismiss: { outsidePress: "mousedown" } satisfies Partial<Dismiss>,
    root: () => ui.overlayPanel.stylePanelEl ?? null,
    open: () => {
      item.style.position = "relative";
      item.appendChild(panel);
      pinRowPanel(panel, item);
    },
    close: ({ restoreFocus }) => {
      closeStylePanel(ui, restoreFocus);
      return true;
    },
  });
  ui.overlayPanel.stylePanelController = controller;

  bindStylePanel(ui, layerId, panel, controller);

  openSurface(ui, { kind: "style", layerId });
  // Same PanelController wiring: the dismissal contract and registry identity
  // live on the controller (dismiss outsidePress "mousedown"); attachPanel
  // generates the entry (id "layer.style") and returns the detach.
  ui.overlayPanel.styleOverlayUnregister = attachPanel(ui.c.map, controller);
  controller.open();
  // URL-mode color-row hide (PR #1228 declaration-only scope): the icon row's
  // own sync runs at build time, when the panel is still detached and the
  // color rows are not yet appended - closest(STYLE_PANEL) is null and the
  // lookup is empty, so the hide never lands. Re-run once the panel is in the
  // DOM (controller.open() appended it) so a DECLARED url source hides the
  // color rows on open, not only on a panel write.
  syncColorRowVisibility(ui, layerId, panel);
};

/** Refresh the open style panel in place after a Reset.
 *
 *  The panel must re-read every control from the restored state without
 *  leaving the row: a close/open pair makes the card disappear and reappear.
 *  The controller, overlay entry and pin stay; only the panel DOM and its row
 *  binders are replaced, preserving the scroll position.
 */
const refreshStylePanel = (
  ui: LayerUI,
  layerId: string,
  render: (ui: LayerUI, layerId: string) => HTMLElement | null = renderStylePanel,
): void => {
  const item = ui.uiContainer?.querySelector(
    `${CONST.SEL.LAYER_ITEM}[${CONST.DATA.LAYER_ID}="${CSS.escape(layerId)}"]`,
  ) as HTMLElement | null;
  const panel = ui.overlayPanel.stylePanelEl;
  const controller = ui.overlayPanel.stylePanelController;
  if (!item || !panel || !controller) return;

  // createRowPanel always builds a content scroll box.
  const content = panel.querySelector<HTMLElement>(
    `.${PANEL_CLASS.CONTENT}`,
  ) as HTMLElement;
  const scrollTop = content.scrollTop;
  ui.overlayPanel.styleUnsubscribe?.();
  ui.overlayPanel.styleUnsubscribe = null;
  ui.overlayPanel.styleZoomEndHandler = null;
  disposeFillRow(ui);
  disposeBorderRow(ui);
  finishSlidersIn(panel);

  const next = render(ui, layerId);
  if (!next) {
    closeStylePanel(ui, false);
    return;
  }
  // The row-panel CSS plays an entrance animation on mount; this is the same
  // open card, so the refreshed node must not replay it.
  next.style.animation = "none";
  panel.replaceWith(next);
  ui.overlayPanel.stylePanelEl = next;
  pinRowPanel(next, item);
  const nextContent = next.querySelector<HTMLElement>(
    `.${PANEL_CLASS.CONTENT}`,
  ) as HTMLElement;
  nextContent.scrollTop = scrollTop;
  bindStylePanel(ui, layerId, next, controller);
};

/** Close the style panel. setFocus = true returns focus to the layer row. */
const closeStylePanel = (ui: LayerUI, setFocus: boolean): void => {
  // A pending apply frame (any face — fill / stroke / size / label) must land
  // before the panel disappears: closing is a commit boundary, not a cancel
  // (reset cancels explicitly). One hook covers every face, scoped to this UI
  // so another map's same-id frame is never flushed or dropped.
  const openLayerId = ui.overlayPanel.stylePanelLayerId;
  if (openLayerId) {
    flushStyleDimApplies(openLayerId, ui);
  }
  ui.overlayPanel.styleOverlayUnregister?.();
  ui.overlayPanel.styleOverlayUnregister = null;
  ui.overlayPanel.stylePanelEl = null;
  ui.overlayPanel.stylePanelController = null;
  ui.overlayPanel.styleUnsubscribe?.();
  ui.overlayPanel.styleUnsubscribe = null;
  ui.overlayPanel.styleRemovedUnsub?.();
  ui.overlayPanel.styleRemovedUnsub = null;
  ui.overlayPanel.styleRefresh = null;
  ui.overlayPanel.styleResetSync = null;
  ui.overlayPanel.styleZoomEndHandler = null;
  // Clear the surface before the DOM work: a rebuild calls this close even when
  // the panel was already detached, and a detached panel is still a closed
  // surface.
  clearSurface(ui, "style");
  // Flushing the panel's live slider sessions can announce, and a subscriber
  // that destroys the manager mid-notify has already nulled the container.
  // Skip the lookup rather than deref null; the DOM is gone either way.
  const container = ui.uiContainer;
  const panel = container?.querySelector(
    `.${CONST.CLASSES.STYLE_PANEL}`,
  ) as HTMLElement | null;
  if (!panel) return;
  const item = panel.closest(CONST.SEL.LAYER_ITEM) as HTMLElement | null;
  // The ramp detail's scheme picker owns document-level listeners while its
  // listbox is open; the panel is being removed, so destroy it first or the
  // next open would leave a picker answering clicks for a dead trigger.
  disposeFillRow(ui);
  disposeBorderRow(ui);
  // The field cache survives close/reopen: it is invalidated by
  // onLayerItemCountChange when a layer's features actually change, not on
  // every close (re-collecting on each open would defeat the cache).
  // A live drag is a commit boundary too: the pointer already produced the
  // value, and removing the panel (and with it the pointer capture) would drop
  // the change event. Only a session that actually moved emits.
  finishSlidersIn(panel);
  unpinRowPanel(item);
  panel.remove();
  if (setFocus) item?.focus();
};

// The state machine's close dispatch for this kind. setFocus stays false:
// being replaced by another surface is not a user dismissal.
registerSurfaceCloser("style", ui => closeStylePanel(ui, false));

export { closeStylePanel, openStylePanel, refreshStylePanel };

// Re-exports for external callers (menu.ts, attr.ts, ui/index.ts, tests):
// the style barrel still surfaces the same six symbols the pre-split
// ui/style.ts did — the split is invisible to consumers. The Label
// dimension rides along too: importing this barrel registers it.
export {
  applyStyleLabelState,
  invalidateFieldCache,
  invalidateFields,
  layerHasLabelFields,
} from "./label.js";
export { LABEL_DIMENSION, layerCanLabel } from "./labelDimension.js";
export { styleCapability } from "./styleCapability.js";
export { replayDeclaredFill, replayFillState } from "./fill.js";
