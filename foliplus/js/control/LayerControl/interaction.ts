// control/LayerControl/interaction — keyboard navigation and overflow-menu click handlers
// LayerControl interaction — keyboard navigation + overflow-menu click handlers.
import * as CONST from "./const.js";
import type { LayerUI } from "./ui/surface.js";
import { ensureInteraction } from "#core/interaction/index.js";

/** Keyboard shortcuts registered via InteractionManager. */
const registerInteractions = (ui: LayerUI): (() => void) => {
  // A torn-down panel has no scope to bind the shortcuts to. The manager reads
  // a missing container as "no scope" and would register them at the document
  // level — the panel's arrows, space, Enter and Escape escaping into the map,
  // which keeps them alive after the control is gone. No panel, no shortcuts.
  const container = ui.uiContainer;
  if (!container) return () => undefined;
  const interaction = ensureInteraction(ui.c.map);
  return interaction.register(ui.config.name, [
    { key: "ArrowUp", container, handler: e => ui.handleKeyDown(e as KeyboardEvent) },
    { key: "ArrowDown", container, handler: e => ui.handleKeyDown(e as KeyboardEvent) },
    { key: "ArrowLeft", container, handler: e => ui.handleKeyDown(e as KeyboardEvent) },
    {
      key: "ArrowRight",
      container,
      handler: e => ui.handleKeyDown(e as KeyboardEvent),
    },
    { key: " ", container, handler: e => ui.handleKeyDown(e as KeyboardEvent) },
    { key: "Enter", container, handler: e => ui.handleKeyDown(e as KeyboardEvent) },
    { key: "Escape", container, handler: e => ui.handleKeyDown(e as KeyboardEvent) },
    // Mousedown anywhere outside the panel drops the cursor — the pointer
    // counterpart of the Escape shortcut above. Observed, not swallowed
    // (preventDefault: false): a press outside must keep its native behavior
    // (focus move, map drag), so the manager must not match-and-cancel it.
    {
      event: "mousedown",
      preventDefault: false,
      handler: e => ui.handleOutsideMousedown(e as MouseEvent),
    },
  ]);
};

/**
 * Click handler for the overflow ("more") button. Uses event delegation on
 * the container so it works for rows created after bindLayerEvents.
 */
const handleMoreClick = (ui: LayerUI, event: Event): void => {
  const btn = (event.target as HTMLElement).closest(
    `.${CONST.CLASSES.MORE_BTN}`,
  ) as HTMLButtonElement | null;
  if (!btn) return;
  event.stopPropagation();
  event.preventDefault();
  // Climb to the owning row: a layer/folder row is .foliplus-layer-item; a
  // role row is .foliplus-layer-role (not .foliplus-layer-item). The menu
  // builder dispatches on the row's kind (data-layer-id vs data-folder-key
  // vs data-role), so a single trigger opens the right entry set.
  const item = btn.closest(CONST.SEL.LAYER_ITEM) as HTMLElement | null;
  if (item) {
    ui.openMoreMenu(item);
    return;
  }
  const roleRow = btn.closest(CONST.SEL.ROLE_ROW) as HTMLElement | null;
  if (roleRow) ui.openRoleMenu(roleRow);
};

export { registerInteractions, handleMoreClick };
