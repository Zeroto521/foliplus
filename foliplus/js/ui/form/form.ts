// ui/form/form — shared form-control builders for panel UIs.
// HeatmapControl's template and LayerControl's style drawer both need the
// same color / number pair; one factory keeps classes, bounds and defaults
// from drifting.
import { FORM_CLASS, type FormClass } from "../className/form.js";
import { PANEL_CLASS, type PanelClass } from "../className/panel.js";
import { writeSelectValue } from "../listbox/selectSync.js";
import { normalizeHexColor } from "#platform/color.js";
import { dom } from "#platform/dom.js";
import { BORDER_WEIGHT } from "#platform/format.js";
import { clamp } from "#platform/math.js";

/** Shared label typography bounds (px). One home for the heatmap panel,
 *  the layer style drawer, and the canvas-label overlay. */
const LABEL_SIZE = {
  SIZE_MIN: 6,
  SIZE_MAX: 32,
  SIZE_STEP: 1,
  SIZE_DEFAULT: 11,
} as const;

const DEFAULT_LABEL_COLOR = "#ffffff";

/** Clamp a raw label-size number into the shared bounds. */
const clampLabelSize = (value: number): number =>
  clamp(value, LABEL_SIZE.SIZE_MIN, LABEL_SIZE.SIZE_MAX);

/** Clamp a raw border weight into the shared bounds. The live setter and the
 *  saved-record reader both go through this, so a hand-edited record cannot
 *  reach the manager with a value the panel itself refuses to produce. */
const clampBorderWeight = (value: number): number =>
  clamp(value, BORDER_WEIGHT.MIN, BORDER_WEIGHT.MAX);

/** `<input type=color>` on the shared form-color-input chrome. */
const colorInput = (opts: {
  value?: string;
  className?: string;
  ariaLabel?: string;
}): HTMLElement =>
  dom.el("input", {
    type: "color",
    class: `${FORM_CLASS.COLOR_INPUT satisfies FormClass}${opts.className ? ` ${opts.className}` : ""}`,
    value: normalizeHexColor(opts.value ?? "#ffffff"),
    "aria-label": opts.ariaLabel,
  });

const UNIT_KIND = {
  PX: "px",
  PCT: "pct",
} as const;
type UnitKind = (typeof UNIT_KIND)[keyof typeof UNIT_KIND];

/** The locale key of each unit word: the one place the key spelling lives. */
const UNIT_LABEL_KEY = {
  [UNIT_KIND.PX]: "foliplus.unit_px",
  [UNIT_KIND.PCT]: "foliplus.unit_pct",
} as const satisfies Record<UnitKind, string>;

/** Translate one unit word with the caller's translator. The union is closed,
 *  so an unknown unit is a type error rather than a runtime fallback. */
const unitOf = (translate: (key: string) => string, unit: UnitKind): string =>
  translate(UNIT_LABEL_KEY[unit]);

/** `<input type=number>` on the shared form-number-input chrome.
 *
 *  `unitSuffix` appends a read-only unit label beside the field (e.g. "px").
 *  The suffix is *visual only*: the input still holds the bare number and
 *  keeps its `aria-label` (which already carries the unit for screen readers,
 *  so the suffix is `aria-hidden`). When `unitSuffix` is omitted the bare
 *  input is returned unchanged — zero DOM change for every existing caller —
 *  and when present a group container
 *  (`<span class="foliplus-form-number-group">` with input + suffix span) is
 *  returned instead. Callers that need the input element itself must
 *  `querySelector` it out of the group; selector-based binders (querySelector
 *  by class) keep working because the input keeps its `className`.
 */
const numberInput = (opts: {
  value: number;
  min: number;
  max: number;
  step?: number;
  className?: string;
  ariaLabel?: string;
  unitSuffix?: string;
}): HTMLElement => {
  const input = dom.el("input", {
    type: "number",
    class: `${FORM_CLASS.INPUT_SKIN} ${FORM_CLASS.NUMBER_INPUT}${opts.className ? ` ${opts.className}` : ""}`,
    min: String(opts.min),
    max: String(opts.max),
    step: String(opts.step ?? 1),
    value: String(opts.value),
    "aria-label": opts.ariaLabel,
  });
  if (!opts.unitSuffix) return input;
  const group = dom.el(
    "span",
    { class: FORM_CLASS.NUMBER_GROUP },
    input,
    dom.el(
      "span",
      { class: FORM_CLASS.NUMBER_SUFFIX, "aria-hidden": "true" },
      opts.unitSuffix,
    ),
  );
  // The suffix lives inside the input's right padding; while the user edits the
  // field it must not be mistaken for part of the number, so focus hides it
  // (the wrapper carries the editing state so the CSS stays declarative).
  input.addEventListener("focus", () => group.classList.add(FORM_CLASS.NUMBER_EDITING));
  input.addEventListener("blur", () =>
    group.classList.remove(FORM_CLASS.NUMBER_EDITING),
  );
  return group;
};

/** One select option for {@link selectInput}. */
type SelectOption = {
  value: string;
  label: string;
  isDisabled?: boolean;
  /** Reason shown on the option (native tooltip) while disabled. */
  title?: string;
};

/** A native `<select>` on the shared form-select chrome. The one factory every
 *  JS-built panel uses for a plain option list (mode selects, field pickers,
 *  class-count pickers): keyboard, screen-reader and mobile behavior come from
 *  the platform, and the chrome/ARIA cannot drift between controls. Static
 *  templates keep their own markup; only dynamically built lists use this. */
const selectInput = (opts: {
  className?: string;
  ariaLabel?: string;
  /** Selected option; every caller knows the current value (an empty string
   *  still means "no option selected"), so the factory never guesses. */
  value: string;
  options: readonly SelectOption[];
}): HTMLSelectElement => {
  const select = dom.el("select", {
    class: `${FORM_CLASS.INPUT_SKIN} ${FORM_CLASS.FORM_SELECT}${opts.className ? ` ${opts.className}` : ""}`,
    "aria-label": opts.ariaLabel,
  }) as HTMLSelectElement;
  for (const option of opts.options) {
    select.appendChild(
      dom.el(
        "option",
        {
          value: option.value,
          ...(option.isDisabled ? { disabled: "" } : {}),
          ...(option.title ? { title: option.title } : {}),
        },
        option.label,
      ),
    );
  }
  writeSelectValue(select, opts.value);
  return select;
};

/** Two controls sharing one form-control cell (border / label color+size). */
const inlineControls = (...children: HTMLElement[]): HTMLElement =>
  dom.el("div", { class: PANEL_CLASS.FORM_INLINE satisfies PanelClass }, ...children);

/** One FORM_ROW: a right-aligned label plus a single control cell. The
 *  color+number combo rows (label color+size, fill color+opacity, border
 *  color+width) are this shape, so the chrome lives here instead of being
 *  hand-assembled at each of those call sites. */
const formRow = (
  labelText: string,
  control: HTMLElement,
  rowClass?: string,
): HTMLElement =>
  dom.el(
    "div",
    { class: `${PANEL_CLASS.FORM_ROW}${rowClass ? ` ${rowClass}` : ""}` },
    dom.el("label", { class: PANEL_CLASS.FORM_LABEL }, labelText),
    dom.el("div", { class: PANEL_CLASS.FORM_CONTROL }, control),
  );

/** Live number input: apply in-range values on every keystroke; on commit
 *  (change) clamp into [min, max] and rewrite the field. Shared by border
 *  weight and label size so both behave identically.
 *
 *  `normalize` reshapes a parsed value before the bounds check, before the
 *  commit and before the field is rewritten. A field whose stored value is
 *  always an integer passes it so the map, the field and what survives a
 *  reload all show the same number — without it a fraction typed mid-way is
 *  committed as-is and only rounds later, on the next read. */
const bindLiveNumber = (
  input: HTMLInputElement,
  opts: {
    min: number;
    max: number;
    fallback: number;
    onCommit: (value: number) => void;
    normalize?: (value: number) => number;
  },
): void => {
  const shape = (value: number): number =>
    opts.normalize ? opts.normalize(value) : value;
  input.oninput = () => {
    const value = shape(parseFloat(input.value));
    if (!Number.isNaN(value) && value >= opts.min && value <= opts.max) {
      opts.onCommit(value);
    }
  };
  input.onchange = () => {
    const value = shape(parseFloat(input.value));
    const clamped = Number.isNaN(value)
      ? shape(opts.fallback)
      : clamp(value, opts.min, opts.max);
    input.value = String(clamped);
    opts.onCommit(clamped);
  };
};

/** Live color input — every picker movement commits. */
const bindLiveColor = (
  input: HTMLInputElement,
  onCommit: (value: string) => void,
): void => {
  input.oninput = () => onCommit(input.value);
};

export {
  bindLiveColor,
  bindLiveNumber,
  BORDER_WEIGHT,
  clampBorderWeight,
  clampLabelSize,
  colorInput,
  formRow,
  inlineControls,
  DEFAULT_LABEL_COLOR,
  LABEL_SIZE,
  numberInput,
  selectInput,
  UNIT_KIND,
  unitOf,
};
