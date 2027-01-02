// control/LayerControl/folderRefusal — the refusal vocabulary createFolder and renameFolder return to the panel.

/** Why a folder create or rename was refused: `blank` is an empty or
 *  whitespace-only name, `duplicate` is a name already taken (same role or
 *  colliding with the name-keyed directory), `too-long` is a name over
 *  {@link FOLDER_NAME_MAX}, and `missing` is a rename whose old folder no
 *  longer exists — a stale reference, not a user-input mistake. */
const FOLDER_REFUSAL_REASON = {
  BLANK: "blank",
  DUPLICATE: "duplicate",
  TOO_LONG: "too-long",
  MISSING: "missing",
} as const;
type FolderRefusalReason =
  (typeof FOLDER_REFUSAL_REASON)[keyof typeof FOLDER_REFUSAL_REASON];

/** The outcome of {@link LayerController.createFolder}: `ok: true` on success,
 *  otherwise `ok: false` with the {@link FolderRefusalReason} — never
 *  `"missing"`, since a create has no old folder to lose. */
type FolderCreateResult =
  | { ok: true; key: string }
  | {
      ok: false;
      reason: Exclude<FolderRefusalReason, typeof FOLDER_REFUSAL_REASON.MISSING>;
    };

/** The outcome of {@link LayerController.renameFolder}: `ok: true` on success
 *  (including a normalisation-only no-op), otherwise `ok: false` with the
 *  {@link FolderRefusalReason} so the panel can say why. */
type FolderRenameResult = { ok: true } | { ok: false; reason: FolderRefusalReason };

export { FOLDER_REFUSAL_REASON };
export type { FolderCreateResult, FolderRenameResult };
