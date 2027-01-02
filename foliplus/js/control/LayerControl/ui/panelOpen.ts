// control/LayerControl/ui/panelOpen — the panel's open/closed intent in the map-scoped control record.
//
// The record is the only truth for what a reload restores: the DOM class is
// the runtime projection of this intent, not a second source to read back at
// write time. Mounting reads the intent once; the toggle callbacks (which fire
// only on an actual state change) write it back through the shared debounce.
import {
  UI_PREFERENCE_WRITE_KIND,
  writeUiPreference,
} from "../domain/uiPreferenceWrite.js";
import type { ControlStatePersistence } from "../persistence/controlState.js";

/** The `createPanelControl` knobs that bind the panel's open state to the
 *  control record: restore on mount, persist each user flip. */
type PanelOpenOptions = {
  initialOpen: boolean;
  onExpand: () => void;
  onCollapse: () => void;
};

/** Read the stored open intent, falling back to the author's declared
 *  default. `load()` owns the field validation, so a corrupt record answers
 *  "no intent" (not a fabricated closed opinion) instead of throwing. */
const readPanelOpen = (
  controlState: ControlStatePersistence,
  authorDefault: boolean,
): boolean => controlState.load().isPanelOpen ?? authorDefault;

/** Schedule the open intent. Callers are the transition-only toggle callbacks,
 *  so mounting a restored panel never writes and a no-op click never schedules
 *  a redundant record. */
const savePanelOpen = (
  controlState: ControlStatePersistence,
  isOpen: boolean,
): void => {
  writeUiPreference(controlState, {
    kind: UI_PREFERENCE_WRITE_KIND.IS_PANEL_OPEN,
    value: isOpen,
  });
};

/** The panel's persistence binding: one call site for the restore read and the
 *  flip writes, so the two directions cannot drift apart. */
const panelOpenOptions = (
  controlState: ControlStatePersistence,
  authorDefault: boolean,
): PanelOpenOptions => ({
  initialOpen: readPanelOpen(controlState, authorDefault),
  onExpand: () => savePanelOpen(controlState, true),
  onCollapse: () => savePanelOpen(controlState, false),
});

export { panelOpenOptions };
