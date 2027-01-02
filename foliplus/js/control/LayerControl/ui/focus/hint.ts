// control/LayerControl/ui/focus/hint — focus-layer disabled-state metadata: reason codes and locale keys
// Focus-layer disabled-state metadata: the reason codes, their locale keys,
// and the shared hint shown when a keyboard / double-click / overflow path
// tries to focus a row the surface cannot focus.
import { ROW_NOUN, type RowNoun, withNoun } from "../rowNoun.js";
import type { LayerUi } from "../surface.js";
import { ROLE } from "#core/layer/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import * as CONST from "#control/LayerControl/const.js";

/** Why a row's focus action is off. The table is the only source of the
 *  strings: the union indexes it and every construction / compare uses its
 *  members. */
const FOCUS_DISABLED_REASON = {
  HIDDEN: "hidden",
  BASE: "base",
  NO_BOUNDS: "no_bounds",
  NO_MEMBERS: "no_members",
} as const;

/** Why a row's focus action is off. Carried as the menu item's title and as
 *  the hint text when a keyboard/double-click path tries to focus a row the
 *  surface cannot focus. `undefined` means focus is available. */
type FocusDisabledReason =
  (typeof FOCUS_DISABLED_REASON)[keyof typeof FOCUS_DISABLED_REASON] | undefined;

/** A reason focus is off — every value but "focus is available". */
type FocusDisabled = Exclude<FocusDisabledReason, undefined>;

const FOCUS_DISABLED_LOCALE: Record<FocusDisabled, string> = {
  hidden: "focus_hidden",
  base: "focus_base",
  no_bounds: "focus_no_bounds",
  no_members: "focus_no_members",
};

/** The locale key explaining `reason`. Both the ⋮ menu item's title and the
 *  hint shown on the keyboard / double-click paths read it, so the two can
 *  never drift apart. */
const focusDisabledLocaleKey = (reason: FocusDisabled): string =>
  FOCUS_DISABLED_LOCALE[reason];

/** The text explaining `reason` for a row of `noun` kind.
 *
 *  `focus_hidden` and `focus_no_bounds` carry a `{noun}` placeholder so the
 *  same sentence serves a layer, a folder and a layer group; `focus_base` has
 *  no placeholder and the substitution is a no-op there. */
const focusDisabledText = (
  ui: LayerUi,
  reason: FocusDisabled,
  noun: RowNoun = ROW_NOUN.LAYER,
): string => withNoun(ui, focusDisabledLocaleKey(reason), noun);

/** Why the ⋮ menu / keyboard / double-click path should not focus `item`.
 *
 *  A fully unchecked row comes first: it is hidden, so there is nothing to
 *  focus and nothing to style. A group row's checkbox is tri-state (checked /
 *  indeterminate / unchecked) and only a fully unchecked one is hidden — an
 *  indeterminate branch is partially visible and stays focusable. That check
 *  sits ahead of the basemap branches so a basemap row obeys the same
 *  "checked first" rule as every data row — the branches below only say "no
 *  useful extent", which is true whether or not the row is on, so consulting
 *  them first would let an off basemap keep an enabled Style entry.
 *
 *  Basemaps (no useful extent) and surfaces whose `capabilities.hasBounds` is
 *  false (no honest carrier to focus on — a MarkerCluster group, a canvas
 *  without a `getBounds` provider, a third-party layer that never advertised
 *  a bounds) are off for focus only. */
const focusDisabledReason = (ui: LayerUi, item: HTMLElement): FocusDisabledReason => {
  const box = item.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
  if (box !== null && !box.checked && !box.indeterminate) {
    return FOCUS_DISABLED_REASON.HIDDEN;
  }
  if (item.dataset.layerType === ROLE.BASE) return FOCUS_DISABLED_REASON.BASE;
  const layerId = item.getAttribute(CONST.DATA.LAYER_ID) ?? "";
  const layerInfo = ui.c.layerRegistry.get(layerId);
  if (layerInfo && ui.c.surfaceFor(layerInfo).capabilities.hasBounds === false) {
    return FOCUS_DISABLED_REASON.NO_BOUNDS;
  }
  return undefined;
};

/** Show the hint that matches a `focusDisabledReason` value. */
const showFocusDisabledHint = (
  ui: LayerUi,
  reason: FocusDisabled,
  noun: RowNoun = ROW_NOUN.LAYER,
): void => {
  ui.c.map.foliplus!.hint.set(ui.config.name, "", focusDisabledText(ui, reason, noun), {
    duration: HINT_DURATION.SHORT,
  });
};

export {
  FOCUS_DISABLED_REASON,
  focusDisabledReason,
  focusDisabledText,
  showFocusDisabledHint,
};
