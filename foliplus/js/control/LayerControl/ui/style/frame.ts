// control/LayerControl/ui/style/frame — style panel frame and section layout
// Frame-level helpers for the style panel — pure DOM builders.
// No state, no events, no manager calls. The rail positioning math that used
// to live here moved into the slider primitive (LayerControl/slider.ts), which owns
// the track's coordinate space.
import type { LayerUI } from "../surface.js";
import { buttonRow, panelButton, sectionDivider } from "#ui/index.js";
import * as CONST from "#control/LayerControl/const.js";

/** Reset footer — divider + button, same vocabulary for the label
 *  and the delegated panel. */
const appendResetFooter = (ui: LayerUI, content: HTMLElement): void => {
  content.append(
    sectionDivider(),
    buttonRow(
      panelButton({
        label: ui.translate("style_reset"),
        className: CONST.CLASSES.STYLE_RESET_BTN,
      }),
    ),
  );
};

export { appendResetFooter };
