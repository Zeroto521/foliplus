// ui/label/labelControl — Shared label-style controls: one renderer for the heatmap panel's label
// section and LayerControl's delegated style drawer. Both render the same
// toggle + color/size + format + collide vocabulary, dispatch one validated
// label patch through the caller's apply callback, and refresh from the same
// value reader on LAYER_STYLE_CHANGED; this module is the single home for that
// logic.
//
// Its wording is shared too: every string resolves from the common table
// (`foliplus.label*`), which is why `translate` here must be an *unscoped* translator
// (createTranslator) — both callers pass their own `_` rather than their
// component-scoped `translate`, so no component carries a private copy of the keys.
import { FORM_CLASS } from "../className/form.js";
import { LABEL_CLASS } from "../className/label.js";
import { PANEL_CLASS } from "../className/panel.js";
import {
  DEFAULT_LABEL_COLOR,
  LABEL_SIZE,
  bindLiveColor,
  bindLiveNumber,
  colorInput as formColorInput,
  numberInput as formNumberInput,
  inlineControls,
  unitOf,
} from "../form/form.js";
import {
  type DropdownOverlay,
  createDropdown,
  dropdownOf,
} from "../listbox/dropdown.js";
import { writeSelectValue } from "../listbox/selectSync.js";
import type { DropdownSurface } from "../type.js";
import { dom } from "#platform/dom.js";
import { NUMBER_FORMAT } from "#platform/format.js";

/** CSS class names — the same vocabulary the label panel and the
 *  delegated drawer use. Single-sourced in ui/className/label so the shared
 *  runtime renderer and the LayerControl panel cannot drift again. */

/** Style value shape read through LayerApi.getStyle (the provider's vocabulary). */
interface LabelStyleValues {
  labelShow?: boolean;
  labelColor?: string;
  labelSize?: number;
  labelFormat?: string;
  labelCollide?: boolean;
}

interface RenderLabelControlsOptions {
  /** Live style values, keyed by the provider vocabulary (labelShow,
   *  labelColor, …). Returning undefined means "no values to publish" —
   *  refresh leaves every control untouched rather than resetting to defaults. */
  values: () => LabelStyleValues | undefined;
  /** The provider keys this component publishes. This set is the one
   *  declaration of which controls are honest to render — a component that
   *  does not own collide simply omits it, the same rule the old setter map
   *  encoded. */
  available: ReadonlySet<string>;
  /** Submit one validated label patch through the public write path. */
  apply: (patch: {
    isShown?: boolean;
    color?: string;
    size?: number;
    format?: string;
    isCollisionAvoided?: boolean;
  }) => void;
  translate: (key: string) => string;
  /** Popup host contract for the format dropdown (platform/fullscreen's
   *  `dropdownSurface(map.getContainer())`). */
  surface?: DropdownSurface;
  /** Overlay-registry hook (single Escape dispatcher). */
  overlay: DropdownOverlay;
}

interface LabelControlsResult {
  /** Root element wrapping the toggle row + body. Append this into the panel. */
  root: HTMLElement;
  /** Read values() and write every control, skipping the one under
   *  activeElement. Call on LAYER_STYLE_CHANGED so a remote change (the other
   *  panel, or the component's own setter emitting back) is mirrored here. */
  refresh: () => void;
}

/** One `<option>` per NUMBER_FORMAT entry — shared by the label panel
 *  and the label controls so every dropdown stays in lockstep with the type. */
const numberFormatOptions = (fmtLabel: (f: string) => string): HTMLElement[] =>
  Object.values(NUMBER_FORMAT).map(f => dom.el("option", { value: f }, fmtLabel(f)));

/** Render the shared label controls: a show toggle, a body (color/size,
 *  format, collide) that collapses when the toggle is off, and a unified
 *  change dispatcher + refresh. Renders only the controls whose setter the
 *  component declared, so the heatmap panel (no collide) and a generic
 *  delegated layer (all five) both get exactly what they publish. */
const renderLabelControls = (opts: RenderLabelControlsOptions): LabelControlsResult => {
  const { values: readValues, available, apply, translate } = opts;
  const values = readValues() ?? {};
  const showChecked = !!values.labelShow;

  const bodyRows: HTMLElement[] = [];

  // Color + size share one row (same recipe as the heatmap border row).
  // Order under the toggle: appearance, then number format, then collide.
  if (available.has("labelColor") || available.has("labelSize")) {
    const colorInput = available.has("labelColor")
      ? formColorInput({
          value:
            typeof values.labelColor === "string"
              ? values.labelColor
              : DEFAULT_LABEL_COLOR,
          className: LABEL_CLASS.STYLE_LABEL_COLOR_INPUT,
          ariaLabel: translate("foliplus.label_color"),
        })
      : null;
    const sizeInput = available.has("labelSize")
      ? formNumberInput({
          value:
            typeof values.labelSize === "number"
              ? values.labelSize
              : LABEL_SIZE.SIZE_DEFAULT,
          min: LABEL_SIZE.SIZE_MIN,
          max: LABEL_SIZE.SIZE_MAX,
          step: LABEL_SIZE.SIZE_STEP,
          className: LABEL_CLASS.STYLE_LABEL_SIZE_INPUT,
          ariaLabel: translate("foliplus.label_size"),
          unitSuffix: unitOf(translate, "px"),
        })
      : null;
    // Live on input, clamp on commit — same bindLive* recipe as the
    // heatmap panel so out-of-range sizes rewrite the field to the bound.
    if (colorInput) {
      bindLiveColor(colorInput as HTMLInputElement, value => {
        apply({ color: value });
      });
    }
    if (sizeInput) {
      const sizeField = sizeInput.querySelector("input") as HTMLInputElement;
      bindLiveNumber(sizeField, {
        min: LABEL_SIZE.SIZE_MIN,
        max: LABEL_SIZE.SIZE_MAX,
        fallback: LABEL_SIZE.SIZE_DEFAULT,
        onCommit: value => apply({ size: value }),
      });
    }
    const inline = inlineControls(
      ...(colorInput ? [colorInput] : []),
      ...(sizeInput ? [sizeInput] : []),
    );
    bodyRows.push(
      dom.el(
        "div",
        { class: PANEL_CLASS.FORM_ROW },
        dom.el(
          "label",
          { class: PANEL_CLASS.FORM_LABEL },
          translate("foliplus.label_style"),
        ),
        dom.el("div", { class: PANEL_CLASS.FORM_CONTROL }, inline),
      ),
    );
  }

  // Number format lives under the label toggle — collapses with the body.
  if (available.has("labelFormat")) {
    const fmtLabel = (f: string) => translate(`foliplus.label_format_${f}`) || f;
    const formatSelect = dom.el(
      "select",
      {
        class: `${FORM_CLASS.INPUT_SKIN} ${FORM_CLASS.FORM_SELECT} ${LABEL_CLASS.STYLE_FORMAT_SELECT}`,
        "aria-label": translate("foliplus.label_format"),
      },
      ...numberFormatOptions(fmtLabel),
    );
    writeSelectValue(
      formatSelect as HTMLSelectElement,
      typeof values.labelFormat === "string" ? values.labelFormat : NUMBER_FORMAT.AUTO,
    );
    // The visible control is the shared dropdown; the select stays mounted
    // (hidden) as the value/change bridge the root delegation reads.
    const formatDropdown = createDropdown({
      nativeSelect: formatSelect as HTMLSelectElement,
      ariaLabel: translate("foliplus.label_format"),
      ...opts.surface,
      overlay: opts.overlay,
    });
    bodyRows.push(
      dom.el(
        "div",
        { class: `${PANEL_CLASS.FORM_ROW} ${LABEL_CLASS.STYLE_FORMAT_ROW}` },
        dom.el(
          "label",
          { class: PANEL_CLASS.FORM_LABEL },
          translate("foliplus.label_format"),
        ),
        dom.el("div", { class: PANEL_CLASS.FORM_CONTROL }, formatDropdown.element),
      ),
    );
  }

  if (available.has("labelCollide")) {
    const toggle = dom.el("input", {
      type: "checkbox",
      class: LABEL_CLASS.STYLE_COLLIDE_INPUT,
      checked: values.labelCollide !== false ? "" : null,
      "aria-label": translate("foliplus.label_collide_tooltip"),
    });
    bodyRows.push(
      dom.el(
        "div",
        { class: PANEL_CLASS.FORM_ROW },
        dom.el(
          "label",
          { class: PANEL_CLASS.FORM_LABEL },
          translate("foliplus.label_collide"),
        ),
        dom.el(
          "div",
          { class: PANEL_CLASS.FORM_CONTROL },
          dom.el(
            "label",
            { class: PANEL_CLASS.TOGGLE_SWITCH },
            toggle,
            dom.el("span", { class: PANEL_CLASS.TOGGLE_SLIDER }),
          ),
        ),
      ),
    );
  }

  const rows: HTMLElement[] = [];

  // The show toggle sits above the body; it collapses everything below.
  if (available.has("labelShow")) {
    const toggle = dom.el("input", {
      type: "checkbox",
      class: LABEL_CLASS.STYLE_TOGGLE_INPUT,
      checked: showChecked ? "" : null,
      "aria-label": translate("foliplus.label_tooltip"),
    });
    rows.push(
      dom.el(
        "div",
        { class: PANEL_CLASS.FORM_ROW },
        dom.el("label", { class: PANEL_CLASS.FORM_LABEL }, translate("foliplus.label")),
        dom.el(
          "div",
          { class: PANEL_CLASS.FORM_CONTROL },
          dom.el(
            "label",
            { class: PANEL_CLASS.TOGGLE_SWITCH },
            toggle,
            dom.el("span", { class: PANEL_CLASS.TOGGLE_SLIDER }),
          ),
        ),
      ),
    );
  }

  // Body wrapper: collapsed when the toggle is off — same "switch off → hide
  // body" rule the label panel uses.
  if (bodyRows.length) {
    const body = dom.el("div", { class: LABEL_CLASS.STYLE_BODY }, ...bodyRows);
    body.classList.toggle(PANEL_CLASS.HIDDEN, !showChecked);
    rows.push(body);
  }

  const root = dom.el("div", {}, ...rows);

  // Change delegation on the root: toggle, format, collide. Color/size are
  // bound live at render time — the change event would double-commit.
  // stopPropagation keeps the change out of any panel-level delegation
  // (LayerControl's container reads changes as visibility toggles).
  root.addEventListener("change", (event: Event) => {
    const target = event.target as HTMLElement;
    // The apply callback re-resolves the layer at event time, so a layer torn
    // down while the panel is open no-ops instead of dispatching into a dead
    // component.
    if (
      target instanceof HTMLInputElement &&
      target.classList.contains(LABEL_CLASS.STYLE_TOGGLE_INPUT) &&
      available.has("labelShow")
    ) {
      const body = root.querySelector(
        `.${LABEL_CLASS.STYLE_BODY}`,
      ) as HTMLElement | null;
      if (body) body.classList.toggle(PANEL_CLASS.HIDDEN, !target.checked);
      apply({ isShown: target.checked });
    } else if (
      target instanceof HTMLInputElement &&
      target.classList.contains(LABEL_CLASS.STYLE_COLLIDE_INPUT) &&
      available.has("labelCollide")
    ) {
      apply({ isCollisionAvoided: target.checked });
    } else if (
      target instanceof HTMLSelectElement &&
      target.classList.contains(LABEL_CLASS.STYLE_FORMAT_SELECT) &&
      available.has("labelFormat")
    ) {
      apply({ format: target.value });
    } else {
      return;
    }
    event.stopPropagation();
  });

  const refresh = (): void => {
    const currentValues = readValues();
    if (!currentValues) return;
    const showInput = root.querySelector(
      `.${LABEL_CLASS.STYLE_TOGGLE_INPUT}`,
    ) as HTMLInputElement | null;
    if (showInput && document.activeElement !== showInput) {
      showInput.checked = !!currentValues.labelShow;
    }
    // Body follows the toggle: a remote show/off (the other panel, or the
    // component's own setter emitting back) must collapse the body too.
    const body = root.querySelector(`.${LABEL_CLASS.STYLE_BODY}`) as HTMLElement | null;
    if (body) body.classList.toggle(PANEL_CLASS.HIDDEN, !currentValues.labelShow);

    const collideInput = root.querySelector(
      `.${LABEL_CLASS.STYLE_COLLIDE_INPUT}`,
    ) as HTMLInputElement | null;
    if (collideInput && document.activeElement !== collideInput) {
      collideInput.checked = currentValues.labelCollide !== false;
    }
    const colorEl = root.querySelector(
      `.${LABEL_CLASS.STYLE_LABEL_COLOR_INPUT}`,
    ) as HTMLInputElement | null;
    if (colorEl && document.activeElement !== colorEl) {
      if (typeof currentValues.labelColor === "string") {
        colorEl.value = currentValues.labelColor;
      }
    }
    const sizeEl = root.querySelector(
      `.${LABEL_CLASS.STYLE_LABEL_SIZE_INPUT}`,
    ) as HTMLInputElement | null;
    if (sizeEl && document.activeElement !== sizeEl) {
      if (typeof currentValues.labelSize === "number") {
        sizeEl.value = String(currentValues.labelSize);
      }
    }
    const formatSelect = root.querySelector(
      `.${LABEL_CLASS.STYLE_FORMAT_SELECT}`,
    ) as HTMLSelectElement | null;
    // The format select is bridged into a dropdown, so the user's focus sits on
    // the trigger (or an option in the open list), never on the hidden select.
    // Treat the whole wrapper as "being edited" or a remote write would yank
    // the value out from under an open picker.
    const formatDropdown = formatSelect ? dropdownOf(formatSelect) : undefined;
    const formatFocused =
      document.activeElement === formatSelect ||
      !!formatDropdown?.element.contains(document.activeElement);
    if (formatSelect && !formatFocused) {
      writeSelectValue(
        formatSelect,
        typeof currentValues.labelFormat === "string"
          ? currentValues.labelFormat
          : NUMBER_FORMAT.AUTO,
      );
    }
  };

  return { root, refresh };
};

export { numberFormatOptions, renderLabelControls };
export type { LabelStyleValues };
