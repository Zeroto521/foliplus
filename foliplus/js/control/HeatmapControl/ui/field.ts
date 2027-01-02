// control/HeatmapControl/ui/field — layer dropdown, field selector and their rebuild helpers.
import * as CONST from "../const.js";
import { persist } from "./runtime.js";
import type { HeatmapControlUI } from "./type.js";
import { EVENTS, EVENT_ORIGIN, publish } from "#core/event/index.js";
import { dom } from "#platform/dom.js";
import { PANEL_CLASS, dropdownOf, writeSelectValue } from "#ui/index.js";

const buildLayerListItems = (ctrl: HeatmapControlUI, sel: HTMLSelectElement) => {
  ctrl.mgr.scanMapLayers();
  // A restored record can name a layer the scan no longer offers; drop it
  // before the field list, the declared-filter seed or the meta publish read
  // the selection.
  ctrl.mgr.reconcileSelection();
  // The source list is the scanned layers that actually yield consumable
  // points (m.pointLayers, each with its consumable-point count). It is not
  // restricted to layers whose panel type icon is "point": a mixed layer with
  // point features is selectable, while pure line/polygon layers drop out
  // because their consumable point count is zero.
  // A source can appear after the settle pass already showed the empty-state
  // hint (a layer attaches late, or the user shows one): drop it as soon as the
  // list is non-empty so the hint cannot outlive the state it describes.
  if (ctrl.mgr.pointLayers.length > 0) {
    ctrl.mgr.map.foliplus?.hint?.clear(ctrl.config.name);
  }
  // Clear the owned select before the dom.el option rebuild.
  sel.replaceChildren();
  dom.el(
    "option",
    {
      value: "",
      disabled: true,
      class: CONST.CLASSES.PLACEHOLDER_OPTION,
      parent: sel,
      selected: !ctrl.mgr.selectedLayerId ? "" : undefined,
      // The placeholder is a disabled row: it needs the "unavailable" reason on
      // hover (mirroring the menu's disabled items), not just a muted label.
      title: ctrl._("foliplus.option_disabled"),
    },
    ctrl.translate("layer_placeholder"),
  );

  ctrl.mgr.pointLayers.forEach(pointLayer => {
    dom.el("option", { value: pointLayer.id, parent: sel }, pointLayer.name);
  });

  // Python declaration: `HeatmapControl(layer=...)` names the point layer to
  // start on. resolveDeclaredLayer answers null once a persisted record has
  // consumed the state.hasScanned guard, so the user's earlier choice (or
  // explicit clear) wins over the declaration.
  if (!ctrl.mgr.selectedLayerId) {
    const declaredId = ctrl.mgr.resolveDeclaredLayer();
    if (declaredId) ctrl.mgr.selectedLayerId = declaredId;
  }

  // Auto-select a single point layer only on the very first scan, so the
  // initial map load shows its heatmap without user input.  Rebuilds
  // triggered later (zoomend, layeradd/layerremove, map reload) must not
  // re-fire this — otherwise a user's manual clear keeps being overridden.
  if (
    !ctrl.mgr.state.hasScanned &&
    ctrl.mgr.pointLayers.length === 1 &&
    !ctrl.mgr.selectedLayerId
  ) {
    ctrl.mgr.selectedLayerId = ctrl.mgr.pointLayers[0].id;
    if (ctrl.extraBody) ctrl.extraBody.classList.remove(PANEL_CLASS.HIDDEN);
    writeSelectValue(sel, ctrl.mgr.selectedLayerId, {
      placeholderClass: CONST.CLASSES.CLASSES_PLACEHOLDER,
    });
    updateFieldSelector(ctrl);
    // Declared filter: the source and its field list are settled, and this is
    // the last point before the first render — the same slot the persisted
    // record would have been restored into.
    ctrl.mgr.seedDeclaredFilter();
    ctrl.mgr.renderHexagons();
  } else if (ctrl.mgr.selectedLayerId) {
    // Restored selection (localStorage / rebuild): resolve and persist the
    // field first so syncSourceMeta reads a concrete name.
    updateFieldSelector(ctrl);
    // Same slot on the restore path: a declared filter seeds before the draw
    // so the first paint already reflects it.
    ctrl.mgr.seedDeclaredFilter();
    // A rebuild can be the only thing that re-applies a selection after the
    // canvas was wiped (a restored record or a user pick survives a panel
    // rebuild). Clear is different: it leaves no selection, so this branch is
    // skipped and the starting declaration is not re-applied in-session. The
    // selection alone is not enough: without a cache the panel
    // would claim a source while the map stayed empty until the user nudged
    // a control, so draw once here (initScan's own restore pass then sees the
    // cache and skips its duplicate draw).
    if (!ctrl.mgr.cache.features) ctrl.mgr.renderHexagons();
  }

  // Selection (automatic, restored, or user) and field resolution are settled
  // here — publish source-layer / agg-field so the attrs panel is current
  // without a further user edit.
  ctrl.mgr.syncSourceMeta();

  if (ctrl.mgr.selectedLayerId) {
    writeSelectValue(sel, ctrl.mgr.selectedLayerId, {
      placeholderClass: CONST.CLASSES.CLASSES_PLACEHOLDER,
    });
  } else sel.selectedIndex = 0;

  // listener-exempt: heatmap control-DOM select handler on a control-owned element (removed with the control)
  sel.onchange = () => {
    ctrl.mgr.selectedLayerId = sel.value || null;
    if (ctrl.extraBody) {
      ctrl.extraBody.classList.toggle(PANEL_CLASS.HIDDEN, !ctrl.mgr.selectedLayerId);
    }
    writeSelectValue(sel, sel.value, {
      placeholderClass: CONST.CLASSES.CLASSES_PLACEHOLDER,
    });
    updateFieldSelector(ctrl);
    // A hand-picked source is the same "first open" slot as the auto-selected
    // and restored ones: the declaration seeds before the frame is drawn, so
    // the first paint already reflects it. Seeding after the draw would leave
    // the panel reporting a filter the canvas has not applied yet.
    ctrl.mgr.seedDeclaredFilter();
    if (ctrl.mgr.selectedLayerId) ctrl.mgr.renderHexagons();
    else ctrl.mgr.clearHeatmapCanvas();
    // Source identity changes the whole filter model (field, extent, kept);
    // an open filter panel re-reads it through this notification.
    publish(
      ctrl.mgr.events,
      EVENTS.LAYER_FILTER_CHANGED,
      {
        id: ctrl.mgr.layerId,
      },
      EVENT_ORIGIN.PANEL,
    );
    persist(ctrl);
  };

  writeSelectValue(sel, sel.value, {
    placeholderClass: CONST.CLASSES.CLASSES_PLACEHOLDER,
  });
  if (ctrl.extraBody) {
    ctrl.extraBody.classList.toggle(PANEL_CLASS.HIDDEN, !ctrl.mgr.selectedLayerId);
  }
};

const rebuildLayerDropdown = (ctrl: HeatmapControlUI) => {
  if (ctrl.layerSelect) buildLayerListItems(ctrl, ctrl.layerSelect);
};

/** Express whether value aggregations are currently usable. Disabling only the
 *  options is not enough — the selected value must also move to COUNT, or the
 *  browser reselects COUNT for display while `mgr.agg` keeps the old value. */
const setValueAggregationsEnabled = (ctrl: HeatmapControlUI, isEnabled: boolean) => {
  for (const opt of ctrl.aggSelect.options) {
    opt.disabled = !isEnabled && opt.value !== CONST.AGG.COUNT;
  }
  // The explanation belongs on the visible control: the select itself is
  // hidden behind the dropdown, so a tooltip set there would never show. The
  // hint is a dropdown-level state so the label renderer cannot overwrite it
  // on the next refresh.
  dropdownOf(ctrl.aggSelect)?.setHint(
    isEnabled ? "" : ctrl.translate("needs_numeric_field"),
  );
};

const updateFieldSelector = (ctrl: HeatmapControlUI) => {
  if (!ctrl.fieldWrap || !ctrl.fieldSelect) return;

  const selected = ctrl.mgr.pointLayers.filter(
    pointLayer => pointLayer.id === ctrl.mgr.selectedLayerId,
  );
  const fields = ctrl.mgr.collectFields(selected);
  // Hand the scan's field list to the manager and let it resolve the effective
  // field once. The row renders that value and every other reader
  // (getPointValue, the filter model, the render key) answers from the same
  // cached resolution — the panel and the map cannot disagree, and nothing
  // here writes the resolution back into the manager or the record.
  const effective = ctrl.mgr.setAvailableFields(fields);

  // No numeric field: SUM/AVG/MIN/MAX have nothing to weigh by. Disable the
  // options, explain why, AND move the value itself to COUNT — one value for
  // display, render and persistence, so the select never shows one aggregation
  // while the render uses another. Leaving `mgr.agg` at SUM/AVG here splits
  // them: the browser silently reselects COUNT for display, while the render
  // still aggregates by the stale value — every cell then falls back to 1.
  if (fields.length === 0) {
    setValueAggregationsEnabled(ctrl, false);
    // Only a SELECTED source can prove it has no numeric field. Before the
    // first scan (no layer yet) the field list is empty for a different
    // reason, and rewriting the aggregation here would (a) discard the
    // Python-declared agg before its layer is known and (b) persist an
    // empty-selection record that consumes the state.hasScanned guard — so the
    // next reload would skip the declaration entirely.
    if (ctrl.mgr.selectedLayerId && ctrl.mgr.agg !== CONST.AGG.COUNT) {
      ctrl.mgr.agg = CONST.AGG.COUNT;
      writeSelectValue(ctrl.aggSelect, CONST.AGG.COUNT, {
        placeholderClass: CONST.CLASSES.CLASSES_PLACEHOLDER,
      });
      ctrl.mgr.saveConfig();
    }
    rebuildFieldOptions(ctrl, fields, "");
    ctrl.fieldWrap.classList.add(PANEL_CLASS.HIDDEN);
    return;
  }

  setValueAggregationsEnabled(ctrl, true);

  // The Python declaration (`HeatmapControl(field=...)`) and the first-numeric
  // guess are both folded into `effective` by the manager: the user's stored
  // pick wins while the data offers it, then the declaration, then the first
  // field. Neither default is written to `mgr.field` or to the record — the
  // record only ever holds a field the user picked, so a data-derived default
  // can never outlive the data that produced it.
  if (ctrl.mgr.agg === CONST.AGG.COUNT) {
    // COUNT needs no field; the row appears once a value aggregation is picked.
    // Keep the hidden select on a valid option rather than the empty string —
    // the effective field stays selected so switching aggregation keeps it.
    rebuildFieldOptions(ctrl, fields, effective);
    ctrl.fieldWrap.classList.add(PANEL_CLASS.HIDDEN);
    return;
  }
  ctrl.fieldWrap.classList.remove(PANEL_CLASS.HIDDEN);

  // A stored field the data no longer offers displays the fallback (declaration
  // or first numeric field) while the stored pick stays untouched in the
  // manager and the record: it is the user's intent, and it comes back when
  // the data does.
  rebuildFieldOptions(ctrl, fields, effective);
  writeSelectValue(ctrl.fieldSelect, effective, {
    placeholderClass: CONST.CLASSES.CLASSES_PLACEHOLDER,
  });
};

/** Rebuild the field <option>s in place: the row element and its bound
 *  onchange live for the control's lifetime, while the field list changes on
 *  every scan. */
const rebuildFieldOptions = (
  ctrl: HeatmapControlUI,
  fields: readonly string[],
  value: string,
) => {
  // Clear the owned select before the dom.el option rebuild.
  ctrl.fieldSelect.replaceChildren();
  fields.forEach(f => {
    dom.el("option", { value: f, parent: ctrl.fieldSelect }, f);
  });
  // The option list was replaced wholesale; the helper re-reads it even when
  // the value itself did not move.
  writeSelectValue(ctrl.fieldSelect, value, {
    placeholderClass: CONST.CLASSES.CLASSES_PLACEHOLDER,
  });
};

/**
 * Scan the map for point layers. Driven by the ready signal instead of a
 * retry loop: an immediate first pass, a re-scan on every CONTROL_ATTACHED
 * (a control — usually LayerControl — finishing attach), and a final pass
 * one macrotask later to settle the "no point layers" hint — every control
 * attaches in the same synchronous script stack, so by then the layer set is
 * final (dynamic layer changes after that flow through the core change channel in the
 * manager). Returns a cleanup that unsubscribes.
 */
export { rebuildLayerDropdown, updateFieldSelector };
