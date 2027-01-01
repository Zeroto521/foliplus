// control/HeatmapControl/ui/panel — panel shell mount, observer and the bindControls entry point.
import * as CONST from "../const.js";
import { panelContentHTML } from "../template.js";
import { persist, resolveScheme } from "./runtime.js";
import type { HeatmapControlUI } from "./type.js";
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
import {
  PANEL_CLASS,
  buildClassesRow,
  buildFieldRow,
  buildSchemeRow,
  createDropdown,
  createSchemePicker,
  dropdownOverlay,
  writeSelectValue,
} from "#ui/index.js";

const mountPanelShell = (ctrl: HeatmapControlUI, panelContent: HTMLElement) => {
  // dom-exempt: static translated panel template, not assembled attrs
  panelContent.innerHTML = panelContentHTML(ctrl.translate);

  // Restore saved configuration before setting initial values.
  const saved = ctrl.manager.loadSavedConfig();
  if (saved) ctrl.manager.applySavedConfig(saved);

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
  const surface = dropdownSurface(ctrl.manager.map.getContainer());
  // The dropdown popups register with the overlay registry (single Escape
  // dispatcher): one Escape closes the open dropdown, the next the panel.
  const dropdownOverlayHook = dropdownOverlay(ensureOverlayRegistry(ctrl.manager.map));
  createDropdown({
    nativeSelect: ctrl.layerSelect,
    ariaLabel: ctrl.translate("layer"),
    ...surface,
    overlay: dropdownOverlayHook,
  });
  createDropdown({
    nativeSelect: ctrl.aggSelect,
    ariaLabel: ctrl.translate("agg_method"),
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
    label: ctrl.translate("field"),
    ariaLabel: ctrl.translate("field"),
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
    classesAriaLabel: ctrl.translate("class_count"),
    methodOrder: METHOD_ORDER,
    classCountValues: CLASS_COUNT_VALUES,
    methodValue: ctrl.manager.method as ClassifyMethod,
    classesValue: ctrl.manager.numClasses,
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
    classesClass: CONST.CLASSES.CLASSES_SELECT,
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
    label: ctrl.translate("scheme"),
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
  writeSelectValue(
    ctrl.classSelect,
    String(
      Math.min(CLASS_COUNT.MAX, Math.max(CLASS_COUNT.MIN, ctrl.manager.numClasses)),
    ),
  );
  writeSelectValue(ctrl.methodSelect, ctrl.manager.method);
  writeSelectValue(ctrl.aggSelect, ctrl.manager.agg);

  // Populate scheme options and set current value. The scheme is clamped
  // first: a restored value can name a palette this render does not offer.
  ctrl.manager.scheme = resolveScheme(ctrl);
  ctrl.config.schemes.forEach(name => {
    dom.el("option", { value: name, parent: ctrl.schemeSelectHidden }, name);
  });
  writeSelectValue(ctrl.schemeSelectHidden, ctrl.manager.scheme);

  // ── Create the shared scheme picker ──
  ctrl.schemePicker = createSchemePicker({
    trigger: ctrl.schemeBar,
    hiddenSelect: ctrl.schemeSelectHidden,
    schemes: ctrl.config.schemes,
    value: ctrl.manager.scheme,
    numClasses: ctrl.manager.numClasses,
    // Portalled like the style drawer's picker: the shared placement decision
    // (flip above a trigger near the viewport bottom) lives in the portal path,
    // and the injected host contract keeps the list above the surface that
    // covers the trigger — native fullscreen or the pseudo fallback.
    portal: true,
    resolveHost: () => fullscreenSurface(ctrl.manager.map.getContainer()),
    onSurfaceChange: onFullscreenSurfaceChange,
    colorScale: safeColorScale,
    // The picker has no locale table: the panel's translator names the trigger.
    label: ctrl.translate("scheme"),
    classes: {
      open: CONST.CLASSES.SCHEME_BAR_OPEN,
    },
    // The picker's open list registers itself with the per-map overlay registry
    // (one Escape closes the picker and leaves the heatmap panel open).
    overlay: {
      register: entry => ensureOverlayRegistry(ctrl.manager.map).register(entry),
      id: OVERLAY_IDS.HEATMAP_PICKER_DROPDOWN,
      rank: ESC_PRIORITY[OVERLAY_IDS.HEATMAP_PICKER_DROPDOWN],
    },
    onChange: (name: string) => {
      ctrl.manager.scheme = name;
      ctrl.manager.renderHexagons();
      persist(ctrl);
    },
  });
};
export { mountPanelShell };
