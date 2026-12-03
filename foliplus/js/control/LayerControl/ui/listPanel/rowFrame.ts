// control/LayerControl/ui/listPanel/rowFrame — keyed order commit from the pure row model.
import type { LayerUI } from "../surface.js";
import { ROW_KEY_PREFIX, ROW_KIND } from "./railVocabulary.js";
import { type RowModel, buildRowsModel } from "./rowModel.js";
import { ROLE_ORDER } from "#core/layer/index.js";

/** DOM rows keyed by stable identity. The panel scan owns duplicate repair;
 *  the adapter only reads this index, never siblings or registry neighbours. */
interface RowFrameDomIndex {
  readonly rows: Map<string, HTMLElement>;
  readonly anchors: Map<string, HTMLElement>;
  /** Bare folder keys from data-folder-key, matching RowModel.entry.key. */
  readonly folders: Map<string, HTMLElement>;
}

/** One frame from the existing pure row projection. Fixed role order matches
 *  syncRowOrder's header order; no second projection is created here. */
const buildRowFrame = (ui: LayerUI): RowModel[] =>
  buildRowsModel({
    entries: ui.c.orderView().entries,
    layers: ui.c.layers,
    folderView: ui.c.folderView,
    fold: {
      intentRoles: ui.listPanel.foldedRoles ?? {},
      authorRoles: ui.listPanel.authorDefaultFoldedRoles ?? {},
      authorFolders: ui.listPanel.authorFoldedFolders ?? new Set<string>(),
      intentFolders: ui.listPanel.foldedFolders ?? {},
    },
    roleOrder: ROLE_ORDER,
  });

const nodeOf = (
  ui: LayerUI,
  frame: RowModel,
  index: RowFrameDomIndex,
): HTMLElement | null => {
  if (frame.key.startsWith(ROW_KEY_PREFIX.ROLE)) {
    const node = index.anchors.get(frame.role);
    if (!node) ui.log?.warn("syncRowOrder: role rows present, anchor missing");
    return node ?? null;
  }
  if (frame.kind === ROW_KIND.LAYER) {
    return index.rows.get(frame.layer?.id ?? "") ?? null;
  }
  const branchKey = frame.entry && "key" in frame.entry ? frame.entry.key : undefined;
  return branchKey ? (index.folders.get(branchKey) ?? null) : null;
};

/** The target sequence for one frame, resolved by identity only. */
const rowFrameTargets = (
  ui: LayerUI,
  frame: readonly RowModel[],
  index: RowFrameDomIndex,
): HTMLElement[] => {
  const out: HTMLElement[] = [];
  for (const entry of frame) {
    const node = nodeOf(ui, entry, index);
    if (node) out.push(node);
  }
  return out;
};

/** Execute a planned move list in one pass. The idempotence decision is made
 *  by the caller where the sibling allowlist already names it; this adapter
 *  never reads order from the DOM. */
const commitRowFrame = (
  ui: LayerUI,
  targets: readonly HTMLElement[],
  needsMove: (node: HTMLElement, settled: HTMLElement | null) => boolean,
): number => {
  const container = ui.uiContainer;
  if (!container || targets.length === 0) return 0;
  let settled: HTMLElement | null = null;
  let moves = 0;
  for (const node of targets) {
    if (needsMove(node, settled)) {
      container.insertBefore(
        node,
        settled ? settled.nextSibling : container.firstElementChild,
      );
      moves++;
    }
    settled = node;
  }
  return moves;
};

export { buildRowFrame, commitRowFrame, rowFrameTargets };
