// control/LayerControl/ui/reveal — turn a reveal UI intent into expanded ancestors, a scrolled row and a brief row highlight.
import {
  UI_PREFERENCE_WRITE_KIND,
  writeUiPreference,
} from "../domain/uiPreferenceWrite.js";
import { readFolderFold, readRoleFold } from "../fold/index.js";
import { rebuildList } from "./listPanel/list.js";
import { saveFoldState } from "./state.js";
import type { LayerUI } from "./surface.js";
import { folderBareOf, isFolderKind, layerKeyOf } from "#core/layer/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import { ensureActiveVisible } from "#ui/index.js";
import * as CONST from "#control/LayerControl/const.js";

/** One shared timer key: a later reveal replaces the earlier highlight timer
 *  instead of letting two callbacks remove the same class out of order. */
const REVEAL_HIGHLIGHT_TIMER = "reveal-highlight";

/** Reveal one registered layer in the panel. The intent is UI-only: expand
 *  the role and every ancestor folder from the public view path, scroll the
 *  row into view through the one shared primitive, then borrow the focus row
 *  highlight class for HINT_DURATION.SHORT. No new CSS token or scroll math. */
const revealLayer = (ui: LayerUI, id: string): boolean => {
  const layer = ui.c.getLayer(id);
  if (!layer) return false;

  let isChanged = false;
  if (readRoleFold(ui.listPanel, layer.role)) {
    writeUiPreference(ui.c.controlState, {
      kind: UI_PREFERENCE_WRITE_KIND.FOLD,
      listPanel: ui.listPanel,
      role: layer.role,
    });
    isChanged = true;
  }
  // The public view path drops folded rows, so walk the persisted order doc
  // instead: a reveal must work on exactly the layers the user cannot see.
  const doc = ui.c.orderDoc;
  let cursor = doc.nodes[layerKeyOf(id)]?.parent ?? null;
  const seen = new Set<string>();
  while (cursor !== null && !seen.has(cursor)) {
    seen.add(cursor);
    const node = doc.nodes[cursor];
    if (node !== undefined && isFolderKind(node.kind)) {
      const role = node.role ?? layer.role;
      // The fold record is keyed by the folder's stable identity (its bare
      // doc key), never the display name: a rename keeps the key and changes
      // the name, so keying on the name would miss the stored opinion.
      const bare = folderBareOf(cursor);
      if (readRoleFold(ui.listPanel, role)) {
        writeUiPreference(ui.c.controlState, {
          kind: UI_PREFERENCE_WRITE_KIND.FOLD,
          listPanel: ui.listPanel,
          role,
        });
        isChanged = true;
      }
      if (readFolderFold(ui.listPanel, role, bare)) {
        writeUiPreference(ui.c.controlState, {
          kind: UI_PREFERENCE_WRITE_KIND.FOLD,
          listPanel: ui.listPanel,
          folder: { role, name: bare },
        });
        isChanged = true;
      }
    }
    cursor = node?.parent ?? null;
  }
  if (isChanged) {
    rebuildList(ui, { replay: false });
    saveFoldState(ui);
  }

  const row = ui.uiContainer?.querySelector<HTMLElement>(
    `[${CONST.DATA.LAYER_ID}="${CSS.escape(id)}"]`,
  );
  if (!row) return false;
  ensureActiveVisible(row);
  row.classList.add(CONST.CLASSES.FOCUSING);
  ui.timers.timeout(
    REVEAL_HIGHLIGHT_TIMER,
    () => row.classList.remove(CONST.CLASSES.FOCUSING),
    HINT_DURATION.SHORT,
  );
  return true;
};

export { revealLayer };
