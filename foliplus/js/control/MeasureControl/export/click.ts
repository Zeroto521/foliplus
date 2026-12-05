// control/MeasureControl/export/click — export-button entry, extracted as pure helpers.
//
// The manager is passed explicitly and used only as the opaque host that the
// export and interaction modules already accept; no state, no callbacks here.
import { registerExportClick } from "../interaction.js";
import type { MeasureManager } from "../manager/index.js";
import * as Export from "./index.js";

/** Handle the toolbar export button — delegates to the export module. */
const onExportClick = (mgr: MeasureManager, event: Event): void => {
  Export.handleExportClick(mgr)(event);
};

/** Register the export button click, returning its cleanup to the owner. */
const bindExportClick = (mgr: MeasureManager, element: HTMLElement): (() => void) =>
  registerExportClick(mgr, element);

export { bindExportClick, onExportClick };
