// control/LayerControl/domain/uiPreferenceWrite — the one write entry of the ui-preference domain
// control/LayerControl/domain/uiPreferenceWrite - the one write entry of the ui domain.
//
// ControlStatePersistence.schedule is the only path into the layer_doc ui
// section, but four call sites named it directly (panel open, the folder-fold
// prune, the fold save and the two fold toggles), so a fifth write path could
// appear without any guard noticing. The union below is the whole write
// surface: callers describe the write, this switch is the only place schedule
// is called, and derived-field-write-points pins that shape.
import { folderFoldKey, readFolderFold, readRoleFold } from "../fold/index.js";
import type { ControlStatePersistence } from "../persistence/controlState.js";

/** The four ui-preference write discriminants. The table is the only source of
 *  these strings: the union's `kind` members index it and the dispatch below
 *  switches on its members, so callers cannot carry a second literal copy. */
const UI_PREFERENCE_WRITE_KIND = {
  FOLD: "fold",
  PRUNE_FOLDERS: "pruneFolders",
  PRUNE_ROLES: "pruneRoles",
  IS_PANEL_OPEN: "isPanelOpen",
} as const;

/** The two fold maps a fold write mutates. ListPanel satisfies it. */
type FoldMaps = {
  readonly foldedRoles: Record<string, boolean>;
  readonly foldedFolders: Record<string, boolean>;
};

/** One write to the ui preference record. A fold without a target persists the
 *  current maps; with a target it flips that one opinion first. `listPanel` is
 *  carried instead of `ui` so the panel-open caller (which has no ui) can share
 *  the same entry. */
type UiPreferenceWrite =
  | {
      readonly kind: typeof UI_PREFERENCE_WRITE_KIND.FOLD;
      readonly listPanel: FoldMaps;
      readonly role?: string;
      readonly folder?: { readonly role: string; readonly name: string };
      /** Explicit opinion; omitted flips the effective state (the toggle). */
      readonly isFolded?: boolean;
    }
  | {
      readonly kind: typeof UI_PREFERENCE_WRITE_KIND.PRUNE_FOLDERS;
      readonly folders: Record<string, boolean>;
    }
  | {
      readonly kind: typeof UI_PREFERENCE_WRITE_KIND.PRUNE_ROLES;
      readonly roles: Record<string, boolean>;
    }
  | {
      readonly kind: typeof UI_PREFERENCE_WRITE_KIND.IS_PANEL_OPEN;
      readonly value: boolean;
    };

/** The one ui-domain write entry. */
const writeUiPreference = (
  controlState: ControlStatePersistence,
  write: UiPreferenceWrite,
): void => {
  switch (write.kind) {
    case UI_PREFERENCE_WRITE_KIND.FOLD: {
      const { listPanel } = write;
      if (write.folder) {
        const { role, name } = write.folder;
        listPanel.foldedFolders[folderFoldKey(role, name)] =
          write.isFolded ?? !readFolderFold(listPanel, role, name);
      } else if (write.role !== undefined) {
        listPanel.foldedRoles[write.role] =
          write.isFolded ?? !readRoleFold(listPanel, write.role);
      }
      controlState.schedule({
        foldedRoles: () => ({ ...listPanel.foldedRoles }),
        foldedFolders: () => ({ ...listPanel.foldedFolders }),
      });
      return;
    }
    case UI_PREFERENCE_WRITE_KIND.PRUNE_FOLDERS:
      controlState.schedule({ foldedFolders: () => ({ ...write.folders }) });
      return;
    case UI_PREFERENCE_WRITE_KIND.PRUNE_ROLES:
      controlState.schedule({ foldedRoles: () => ({ ...write.roles }) });
      return;
    case UI_PREFERENCE_WRITE_KIND.IS_PANEL_OPEN:
      controlState.schedule({ isPanelOpen: () => write.value });
  }
};

export { UI_PREFERENCE_WRITE_KIND, writeUiPreference };
