// control/LayerControl/ui/context — shared pure helpers for LayerControl UI modules
// Shared pure helpers for LayerControl UI modules.
// CONFIG / map are no longer read here — each module reads them off the
// `LayerUi` state it receives (ui.config / ui.translate / ui.c.map).
import * as CONST from "../const.js";
import type { LayerRecord } from "#core/layer/index.js";

/** Does the browser consider this focus keyboard-visible?
 *
 *  Queried once in the focusin delegate — never as a CSS trigger. jsdom does
 *  not implement `:focus-visible` and throws on the selector; treat that as
 *  "not keyboard" so unit tests do not light the recipe on every focus(). */
const isKeyboardVisibleFocus = (el: Element): boolean => {
  try {
    return el.matches(":focus-visible");
  } catch {
    return false;
  }
};

/** Owning cursor-recipe row for a focus target (checkbox / more / fold → row). */
const owningRow = (el: EventTarget | null): HTMLElement | null => {
  if (!el || typeof (el as Element).closest !== "function") return null;
  return (el as Element).closest(CONST.SEL.ROW) as HTMLElement | null;
};

/** Is the event target inside a floating row panel (style / attributes /
 *  filter)?
 *
 *  Those panels are *children* of the layer row, so container-level click and
 *  dblclick handlers must ignore them: their chrome (toggle slider spans,
 *  labels, selects, filter sliders and the enum listbox) is not an
 *  `input`/`button`, and stealing the press would both steal DOM focus from
 *  panel controls and — on a quick double flip of the label switch — fall
 *  through to focusLayer. The filter panel's enum listbox is a real keyboard
 *  target (its options take focus), so a row focus steal there also broke the
 *  arrow/Space/Escape path while the list was open. */
const inFloatingPanel = (el: EventTarget | null): boolean => {
  if (!el || typeof (el as Element).closest !== "function") return false;
  return Boolean(
    (el as Element).closest(
      `.${CONST.CLASSES.STYLE_PANEL}, .${CONST.CLASSES.ATTRS_PANEL}, .${CONST.CLASSES.FILTER_PANEL}`,
    ),
  );
};

/**
 * Push one persisted rename out to whatever projections of it exist.
 *
 * Shared by the whole-panel sweep and the targeted single-layer call so the
 * "skip unchanged" rule lives in exactly one place.
 */
const applyNameProjection = (
  layerInfo: LayerRecord | null,
  item: HTMLElement | null,
  name: string,
): void => {
  if (!layerInfo && !item) return;
  if (layerInfo && layerInfo.name !== name) layerInfo.name = name;
  updateItemLabel(item, name);
};

/** Above this length a value overflows the value column at the attrs panel's
 *  fixed label width (`--foliplus-form-label-width`) and is rendered below its label
 *  on the full panel width. */
const ATTRS_ROW_WRAP_CHARS = 32;

/**
 * Write or clear a row label's resident full-name tooltip.
 *
 * The single rule shared by both name write points (updateItemLabel for a
 * projection repaint, applyRowView for a fresh row): a non-empty name becomes
 * the `title`; an empty name removes the attribute instead of writing
 * `title=""`, which would shadow the row tooltip for every hover.
 *
 * @param label The row's label element (null is a no-op).
 * @param name The full display name, or "" to clear.
 */
const setLabelTitle = (label: HTMLElement | null, name: string): void => {
  if (!label) return;
  if (name) label.title = name;
  else label.removeAttribute("title");
};

/**
 * Update a layer item's label, its resident full-name tooltip, and its toggle
 * input's aria-label with a new display name.
 *
 * The label's `title` carries the full name (applyRowView writes the same
 * value on a fresh row); a rename repaints only the text through this one
 * write point, so the title has to follow here or a hover would keep the old
 * name until the row is rebuilt.
 *
 * Only the row's toggle control gets the name for assistive tech — but via
 * aria-label, never via its `title`, because that slot is the Select/Deselect
 * tooltip (Select/Deselect for a data row, the type label for the color
 * basemap row).
 *
 * @param item Parent item element with `data-layer-id` (optional).
 * @param name New display name to apply.
 * @returns The updated label element, or null if not found.
 */
const updateItemLabel = (
  item: HTMLElement | null,
  name: string,
): HTMLLabelElement | null => {
  if (!item) return null;
  const label = item.querySelector("label") as HTMLLabelElement | null;
  if (!label) return null;
  label.textContent = name;
  // Resident tooltip: the label always shows the whole name on hover.
  setLabelTitle(label, name);
  // The row's toggle input announces the same name as the label cell. A data
  // row's toggle is its checkbox; the color basemap row's is the color swatch,
  // and it has no checkbox — without this the basemap swatch would keep
  // announcing the locale default after a rename.
  const toggle = item.querySelector(
    'input[type="checkbox"], input[type="color"]',
  ) as HTMLInputElement | null;
  if (toggle && toggle.getAttribute("aria-label") !== name) {
    toggle.setAttribute("aria-label", name);
  }
  return label;
};

export {
  ATTRS_ROW_WRAP_CHARS,
  applyNameProjection,
  inFloatingPanel,
  isKeyboardVisibleFocus,
  owningRow,
  setLabelTitle,
  updateItemLabel,
};
