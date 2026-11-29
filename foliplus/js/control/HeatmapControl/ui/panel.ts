// control/HeatmapControl/ui/panel — panel shell mount, observer and the bindControls entry point.
import * as CONST from "../const.js";
import { panelContentHTML } from "../template.js";
import { rebuildLayerDropdown, updateFieldSelector } from "./field.js";
import { collapseHeatmapPanel, heatmapClearFocus, resetPanel } from "./focus.js";
import { bindSelectionHandlers } from "./selection.js";
import { type HeatmapControlUI, persist, resolveScheme } from "./type.js";
import {
  ESC_PRIORITY,
  OVERLAY_IDS,
  ensureOverlayRegistry,
} from "#core/overlay/index.js";
import {
  CLASS_COUNT,
  CLASS_COUNT_VALUES,
  type ClassifyMethod,
  METHOD,
  METHOD_ORDER,
  safeColorScale,
} from "#core/value/index.js";
import { dom } from "#platform/dom.js";
import {
  dropdownSurface,
  fullscreenSurface,
  onFullscreenSurfaceChange,
} from "#platform/fullscreen.js";
import { createLogger } from "#platform/log.js";
import {
  PANEL_CLASS,
  buildClassesRow,
  buildFieldRow,
  buildSchemeRow,
  createDropdown,
  createSchemePicker,
  dropdownOf,
  dropdownOverlay,
  finishPanelReset,
} from "#ui/index.js";

const mountPanelShell = (ctrl: HeatmapControlUI, panelContent: HTMLElement) => {
  panelContent.innerHTML = panelContentHTML(ctrl.T);

  // Restore saved configuration before setting initial values.
  const saved = ctrl.mgr.loadSavedConfig();
  if (saved) ctrl.mgr.applySavedConfig(saved);

  // Query key elements from the template using DATA_ATTR constants
  ctrl.layerSelect = panelContent.querySelector(
    `[${CONST.DATA_ATTR.LAYER}]`,
  ) as HTMLSelectElement;
  ctrl.extraBody = panelContent.querySelector(
    `[${CONST.DATA_ATTR.EXTRA_BODY}]`,
  ) as HTMLElement;
  ctrl.aggSelect = panelContent.querySelector(
    `[${CONST.DATA_ATTR.AGG}]`,
  ) as HTMLSelectElement;
  // Both template selects keep their markup and stay the value/change bridge;
  // the visible controls are the shared dropdowns (ui/dropdown.ts).
  // Every popup follows the surface covering its trigger (native fullscreen or
  // this control's pseudo-fullscreen fallback), so the list is never parked
  // under the opaque map.
  const surface = dropdownSurface(ctrl.mgr.map.getContainer());
  // The dropdown popups register with the overlay registry (single Escape
  // dispatcher): one Escape closes the open dropdown, the next the panel.
  const dropdownOverlayHook = dropdownOverlay(ensureOverlayRegistry(ctrl.mgr.map));
  createDropdown({
    nativeSelect: ctrl.layerSelect,
    ariaLabel: ctrl.T("layer"),
    ...surface,
    overlay: dropdownOverlayHook,
  });
  createDropdown({
    nativeSelect: ctrl.aggSelect,
    ariaLabel: ctrl.T("agg_method"),
    ...surface,
    overlay: dropdownOverlayHook,
  });
  // Field / Classes / Scheme are shared row primitives (ui/rampForm),
  // mounted into the template's placeholder. The rows keep the heatmap's
  // data-* seams and classes; only the structure is shared with LayerControl.
  const rampHost = panelContent.querySelector(
    `[${CONST.DATA_ATTR.RAMP_ROWS}]`,
  ) as HTMLElement;
  const fieldRow = buildFieldRow({
    label: ctrl.T("field"),
    ariaLabel: ctrl.T("field"),
    fields: [],
    value: "",
    rowClass: `${CONST.CLASSES.FIELD} ${PANEL_CLASS.HIDDEN}`,
    rowAttributes: { [CONST.DATA_ATTR.FIELD]: "" },
    selectAttributes: { [CONST.DATA_ATTR.FIELD_SELECT]: "" },
    surface,
    overlay: dropdownOverlayHook,
  });
  // The row has one visible label but two selects: give each its own
  // accessible name so a screen reader does not announce "Classes" twice.
  const classesRow = buildClassesRow({
    label: ctrl._("foliplus.classification_method"),
    methodAriaLabel: ctrl._("foliplus.classification_method"),
    classesAriaLabel: ctrl.T("class_count"),
    methodOrder: METHOD_ORDER,
    classCountValues: CLASS_COUNT_VALUES,
    methodValue: ctrl.mgr.method as ClassifyMethod,
    classesValue: ctrl.mgr.numClasses,
    // Written as literal _() calls rather than `_("foliplus.classification_" + method)`:
    // the locale-usage scanner only sees literal keys, and a template-built key
    // would let a renamed locale entry pass silently.
    methodLabel: method => {
      switch (method) {
        case METHOD.JENKS:
          return ctrl._("foliplus.classification_jenks");
        case METHOD.QUANTILE:
          return ctrl._("foliplus.classification_quantile");
        case METHOD.EQUAL:
          return ctrl._("foliplus.classification_equal");
        case METHOD.HEADS:
          return ctrl._("foliplus.classification_heads");
      }
    },
    methodClass: "",
    overlay: dropdownOverlayHook,
    classesClass: CONST.CLASSES.CLASS_COUNT_SELECT,
    methodAttributes: { [CONST.DATA_ATTR.METHOD]: "" },
    classesAttributes: { [CONST.DATA_ATTR.CLASS_COUNT]: "" },
    surface,
  });
  // The visible flex items are the shared dropdown wrappers (the hidden native
  // selects are display:none), so the heatmap stylesheet sizes them through
  // these wrapper hook classes: the method flexes to fill the control column
  // and the class count sits at the compact secondary width — the
  // LayerControl by-value row's shape. The classes-select hook class on the
  // native select and the data-* seams stay untouched.
  classesRow.methodDropdown.element.classList.add(CONST.CLASSES.METHOD);
  classesRow.classesDropdown.element.classList.add(CONST.CLASSES.CLASSES_COUNT);
  const schemeRow = buildSchemeRow({
    label: ctrl.T("scheme"),
    triggerClass: CONST.CLASSES.SCHEME_BAR,
    barClass: CONST.CLASSES.SCHEME_BAR_INNER,
    rowAttributes: { [CONST.DATA_ATTR.SCHEME_CTRL]: "" },
    hiddenAttributes: { [CONST.DATA_ATTR.SCHEME_HIDDEN]: "" },
  });
  rampHost.append(fieldRow.row, classesRow.row, schemeRow.row);
  ctrl.fieldWrap = fieldRow.row;
  ctrl.fieldSelect = fieldRow.select;
  ctrl.methodSelect = classesRow.methodSelect;
  ctrl.classSelect = classesRow.classesSelect;
  ctrl.schemeControlWrap = schemeRow.row;
  ctrl.schemeBar = schemeRow.trigger;
  ctrl.schemeBarInner = schemeRow.bar;
  ctrl.schemeSelectHidden = schemeRow.hiddenSelect;

  // Set initial values from manager defaults
  ctrl.classSelect.value = String(
    Math.min(CLASS_COUNT.MAX, Math.max(CLASS_COUNT.MIN, ctrl.mgr.numClasses)),
  );
  ctrl.methodSelect.value = ctrl.mgr.method;
  ctrl.aggSelect.value = ctrl.mgr.agg;
  // The three writes above bypass syncSelect (they run before the rows'
  // listeners exist): re-read the bridged dropdowns once so the closed
  // triggers show the restored values.
  dropdownOf(ctrl.classSelect)?.refresh();
  dropdownOf(ctrl.methodSelect)?.refresh();
  dropdownOf(ctrl.aggSelect)?.refresh();

  // Populate scheme options and set current value. The scheme is clamped
  // first: a restored value can name a palette this render does not offer.
  ctrl.mgr.scheme = resolveScheme(ctrl);
  ctrl.config.schemes.forEach(name => {
    dom.el("option", { value: name, parent: ctrl.schemeSelectHidden }, name);
  });
  ctrl.schemeSelectHidden.value = ctrl.mgr.scheme;

  // ── Create the shared scheme picker ──
  ctrl.schemePicker = createSchemePicker({
    trigger: ctrl.schemeBar,
    hiddenSelect: ctrl.schemeSelectHidden,
    schemes: ctrl.config.schemes,
    value: ctrl.mgr.scheme,
    numClasses: ctrl.mgr.numClasses,
    // Portalled like the style drawer's picker: the shared placement decision
    // (flip above a trigger near the viewport bottom) lives in the portal path,
    // and the injected host contract keeps the list above the surface that
    // covers the trigger — native fullscreen or the pseudo fallback.
    portal: true,
    resolveHost: () => fullscreenSurface(ctrl.mgr.map.getContainer()),
    onSurfaceChange: onFullscreenSurfaceChange,
    colorScale: safeColorScale,
    // The picker has no locale table: the panel's translator names the trigger.
    label: ctrl.T("scheme"),
    classes: {
      open: CONST.CLASSES.SCHEME_BAR_OPEN,
    },
    // The picker's open list registers itself with the per-map overlay registry
    // (one Escape closes the picker and leaves the heatmap panel open).
    overlay: {
      register: entry => ensureOverlayRegistry(ctrl.mgr.map).register(entry),
      id: OVERLAY_IDS.HEATMAP_PICKER_DROPDOWN,
      rank: ESC_PRIORITY[OVERLAY_IDS.HEATMAP_PICKER_DROPDOWN],
    },
    onChange: (name: string) => {
      ctrl.mgr.scheme = name;
      ctrl.mgr.renderHexagons();
      persist(ctrl);
    },
  });

  bindSelectionHandlers(ctrl);

  const clearBtn = panelContent.querySelector(
    `[${CONST.DATA_ATTR.BTN_CLEAR}]`,
  ) as HTMLButtonElement;
  // listener-exempt: heatmap control-DOM clear button handler on a control-owned element (removed with the control)
  clearBtn.onclick = () => {
    finishPanelReset({
      // Steps, not one opaque closure: a failing step is logged and the rest
      // of the Clear still lands. A single closure used to bubble the first
      // failure, skipping the rebuild and the collapse — Clear looked dead.
      restore: [
        () => resetPanel(ctrl),
        () => ctrl.mgr.clearSavedConfig(),
        () => ctrl.mgr.clearLayerState(),
        // Clear returns to the declared starting state in the same session:
        // rebuild re-selects the declared (or single) layer, re-seeds the
        // filter and repaints, so the row stays filterable without reopening.
        () => rebuildLayerDropdown(ctrl),
      ],
      onError: (error, step) =>
        log.warn(
          `heatmap clear step ${step} failed — the remaining steps still ran`,
          error,
        ),
      close: collapseHeatmapPanel.bind(null, ctrl),
      focus: () => heatmapClearFocus(ctrl, clearBtn),
    });
  };

  // Initial color bar render is handled by the picker's constructor.

  // Nothing is selected yet, but the aggregation options still need their
  // initial availability. With a restored source selected, wait for initScan:
  // the field list is not known here, and degrading now would rewrite a valid
  // saved aggregation before its layer is scanned.
  if (!ctrl.mgr.selectedLayerId) updateFieldSelector(ctrl);
};
const log = createLogger("HeatmapControl");

export { mountPanelShell };
