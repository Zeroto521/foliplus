// control/LayerControl/ui/style/panelField — read-only value box for the
// style detail panel's original-colours mode.
//
// The original-colours readout shows a value the panel cannot edit: a box
// with the form-control frame, no chevron, no focus ring and no pointer
// affordance. This module is the one home for that box, owned by its sole
// consumer (originalDetail.ts); the accessible name stays at the call site
// because it names the specific readout.
//
// The shared form row / panel class names are NOT restated here: this module
// reads the ui-tier single sources `ui/className/formClassName` and `ui/className/panelClassName`
// so one class spelling remains in one place.
import { dom } from "#platform/dom.js";
import { FORM_CLASS, PANEL_CLASS } from "#ui/index.js";

/** One read-only value box: the form-control frame with no interaction.
 *  `aria-disabled` defaults to true — the box cannot be opened, toggled or
 *  edited by definition (pass false only for a genuinely inert container that
 *  is still reachable). `role` is caller-supplied only where a stable
 *  accessible name is needed (role="group" for method/class-count readouts,
 *  role="img" for the colors bar); a bare div is a generic role and a generic
 *  role does not reliably expose an aria-label across AT/browsers, so the
 *  caller opts in only when it sets a name. The frame styling rides the
 *  caller's class (e.g. foliplus-style-fill-readonly), so no shared CSS
 *  recipe is introduced here. */
const readOnlyValue = (
  opts: { className?: string; role?: string; ariaDisabled?: boolean } = {},
  ...children: (string | HTMLElement)[]
): HTMLElement =>
  dom.el(
    "div",
    {
      class: [FORM_CLASS.INPUT_SKIN, PANEL_CLASS.READONLY, opts.className]
        .filter(Boolean)
        .join(" "),
      "aria-disabled":
        opts.ariaDisabled === undefined ? "true" : String(opts.ariaDisabled),
      ...(opts.role ? { role: opts.role } : {}),
    },
    ...children,
  );

export { readOnlyValue };
