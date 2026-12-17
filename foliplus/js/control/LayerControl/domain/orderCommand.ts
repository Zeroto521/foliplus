// control/LayerControl/domain/orderCommand — the one folder/order command writer.
//
// Pure relocation from controller.ts (G10 reorder + G14 folder/order + row step).
// Every write is a Command handed to the injected apply port: the controller's
// applyCommand remains the single order-doc funnel. This part holds no state.
import { type FolderCreateResult, type FolderRenameResult } from "../folderRefusal.js";
import type { LayerUI } from "../ui/index.js";
import { type SettledOperation } from "#core/event/index.js";
import {
  COMMAND_TYPES,
  type Command,
  FOLDER_NAME_MAX,
  type FolderView,
  type LayerInfoRegistry,
  type LayerKind,
  type LayerRole,
  ORDER_KIND,
  type OrderDoc,
  ROLE,
  folderBareOf,
  folderKeyByName,
  folderKeyOfRef,
  folderNameLength,
  folderNameTooLong,
  folderOf,
  freeFolderDocKey,
  isFolderKind,
  isLeafKind,
  layerIdOf,
  layerKeyOf,
  normalizeFolderName,
  childrenOf as orderChildrenOf,
  createBranch as orderCreateBranch,
  deleteBranch as orderDeleteBranch,
  dropNode as orderDropNode,
  moveBranch as orderMoveBranch,
  moveInto as orderMoveInto,
  moveToIndex as orderMoveToIndex,
  pruneEmptyFolders as orderPruneEmptyFolders,
  renameBranch as orderRenameBranch,
  stepNode as orderStepNode,
} from "#core/layer/index.js";
import type { LayerInfo } from "#core/layer/model/layer.js";
import { finalize } from "#platform/finalize.js";

interface OrderCommandsDeps {
  docOf: () => OrderDoc;
  registryOf: () => LayerInfoRegistry;
  folderViewOf: () => FolderView;
  uiOf: () => LayerUI | null;
  uiContainerOf: () => HTMLElement | null;
  apply: (cmd: Command) => void;
  enforceOrder: () => void;
  saveOrder: () => void;
  beginOperation: () => SettledOperation;
  emitLayerChange: (id: string, kind: LayerKind, operation: SettledOperation) => void;
  isRetired: (id: string, item: LayerInfo) => boolean;
  canReorderBetween: (from: number, to: number) => boolean;
  warn: (message: string, ...args: unknown[]) => void;
}

/** Zero-state part: every controller port is injected, lazily where needed. */
const createOrderCommands = (deps: OrderCommandsDeps) => {
  const {
    docOf,
    registryOf,
    folderViewOf,
    uiOf,
    apply,
    enforceOrder,
    saveOrder,
    beginOperation,
    emitLayerChange,
    isRetired,
    canReorderBetween,
    warn,
  } = deps;
  return {
    /** Apply a folder-structure move (reorderFolder / moveLayerToFolder /
     *  moveLayerToRootAt): the doc is the write, the derived state follows,
     *  and the z pricing pass runs last (mirrors commitReorder's local-commit
     *  rule). */
    commitFolderMove(next: OrderDoc, persist = true): void {
      apply({
        type: COMMAND_TYPES.FOLDER_MOVE,
        doc: next,
        opts: { persist },
      });
      enforceOrder();
      uiOf()?.rebuildAfterLayoutChange();
    },

    /** The one reorder commit path — registry move, z repricing, persistence,
     *  the panel-order signal and the announcement, in that order, inside one
     *  settled operation. moveLayerUp / moveLayerDown / bringLayerToFront and
     *  the drag drop all funnel through here: each entry resolves the user's
     *  intent into a registry mutation and a no-op verdict, and this method
     *  owns every contract the entrances must share — the event pair, the
     *  identity retirement gate and the exception policy.
     *
     *  `mutate` runs before the operation opens, exactly as the entrances did
     *  on their own: the registry move is a local commit, not a side effect a
     *  subscriber can veto, and a throwing consumer must not find the saved
     *  order disagreeing with the live one. */
    commitReorder(id: string, item: LayerInfo, mutate: () => void): boolean {
      mutate();
      // Both commit steps are owed writes, not alternatives: the pricing pass
      // and the saved snapshot must each run even when the other throws — a
      // persisted record lagging the in-memory order tree is exactly what the
      // local-commit rule above forbids. `finalize` is the run-all list; its
      // reporter records the second failure only, because the first is the one
      // the caller gets.
      let failureCount = 0;
      const commit = finalize(
        [
          ["price-order", () => enforceOrder()],
          ["save-order", () => saveOrder()],
        ],
        failure => {
          failureCount += 1;
          if (failureCount > 1) {
            warn(
              `reorder commit step "${failure.name}" failed after an earlier error`,
              failure.error,
            );
          }
        },
      );
      if (commit.failures.length > 0) {
        throw commit.failures[0].error;
      }
      const operation = beginOperation();
      // The one apply funnel already published the order hints on the
      // versioned view channel, so no second panel signal is needed here. A
      // subscriber can retire what the move announces for — destroying the
      // control or unregistering the layer — so the entry is re-read rather
      // than reused: a swap under the same id would otherwise be announced on
      // top of the order tree it just rendered.
      if (isRetired(id, item)) {
        operation.throwIfFailed();
        return true;
      }
      emitLayerChange(id, item.kind, operation);
      operation.throwIfFailed();
      return true;
    },

    /**
     * Bring a registered layer to the front (top of z-order).
     * @param {string} id - Layer ID previously passed to registerLayer().
     */
    bringLayerToFront(id: string): boolean {
      const item = registryOf().get(id);
      if (!item) return false;
      const idx = registryOf().indexOf(item);
      if (idx <= 0) return false;
      if (item?.role === ROLE.BASE) return false;
      // The doc is the single source: root index 0 is the top of the overlay
      // section (overlay rows precede base rows in the root ladder).
      const next = orderMoveToIndex(docOf(), layerKeyOf(id), null, 0);
      if (next === docOf()) return false;
      this.commitReorder(id, item, () =>
        apply({
          type: COMMAND_TYPES.MOVE,
          doc: next,
          opts: { persist: true },
        }),
      );
      return true;
    },

    /**
     * Land a dragged layer at another layer's slot — the drag-drop counterpart
     * of the move APIs, funneled through the same commit path so a drag
     * publishes the same panel-order signal and layer CHANGE a keyboard or API
     * move does. Both ids are resolved at commit time, not when the gesture
     * started: the dragged layer keeps its identity, and the registry is
     * re-read here so an intervening reorder moves what the user actually
     * grabbed.
     * @param {string} id - The dragged layer's ID.
     * @param {string} targetId - The layer whose slot the drop names.
     * @returns {boolean} true if the layer moved, false when either id is
     *   gone, the slots coincide, or the role boundary refuses the move —
     *   always without side effects on false.
     */
    reorderLayer(id: string, targetId: string): boolean {
      const item = registryOf().get(id);
      const target = registryOf().get(targetId);
      if (!item || !target) return false;
      const from = registryOf().indexOf(item);
      const to = registryOf().indexOf(target);
      // Same slot is a self-drop; any other pairing crosses the role gate,
      // which also owns the bounds check, below.
      if (from === to) return false;
      if (!canReorderBetween(from, to)) return false;
      // The doc is the single order source: resolve the target slot on the
      // doc's own parent/rank structure (no re-sync — the registry is a pure
      // derived cache of the doc, so it can never be the writer).
      const targetKey = layerKeyOf(targetId);
      const targetNode = docOf().nodes[targetKey];
      if (!targetNode) return false;
      const parentKey = targetNode.parent;
      const siblings = orderChildrenOf(docOf(), parentKey);
      const posIndex = siblings.indexOf(targetKey);
      if (posIndex < 0) return false;
      // `moveToIndex` excludes the moved key when computing the sibling list, so
      // the target's ORIGINAL slot index is the correct insertion point for a
      // drop onto the target in both directions (a forward move shifts the
      // target up by one after the detach, and the post-exclusion array has one
      // fewer element — the original index lands the moved node exactly there).
      const index = posIndex;
      const next = orderMoveToIndex(docOf(), layerKeyOf(id), parentKey, index);
      if (next === docOf()) return false;
      return this.commitReorder(id, item, () =>
        apply({
          type: COMMAND_TYPES.MOVE,
          doc: next,
          opts: { persist: true },
        }),
      );
    },

    /** Explicitly create one (possibly empty) folder branch in one role.
     *
     *  This is the user-facing counterpart of the empty-folder freeze for the
     *  CREATE direction: a folder with no live member is materialised into the
     *  folder layout so the branch survives at the role tail.
     *
     *  Returns `{ ok: false, reason }` (and writes nothing) when the name is
     *  blank after normalisation (`reason: "blank"`), when it exceeds the
     *  readable cap (`"too-long"`), or when a folder with the same normalised
     *  name already exists in this role (`"duplicate"`). A different role may
     *  freely reuse the same name — base and overlay folders are distinct.
     *
     * @param role - The UI role the folder belongs to.
     * @param name - The folder's display name (normalised for the key).
     * @param opts - Optional control over persistence.
     * @returns `{ ok: true }` when the folder was created, otherwise
     *   `{ ok: false, reason }` where `reason` is the folder refusal code.
     */
    createFolder(
      role: LayerRole,
      name: string,
      opts?: { persist?: boolean },
    ): FolderCreateResult {
      const key = normalizeFolderName(name);
      if (key === "") return { ok: false, reason: "blank" };
      // The same cap the author's declaration is held to: a name the panel
      // could create would be unreadable on its own row.
      if (folderNameTooLong(name)) {
        warn(
          `createFolder refused a ${folderNameLength(name)} code point folder name; expected at most ${FOLDER_NAME_MAX} - ignored`,
        );
        return { ok: false, reason: "too-long" };
      }
      // Duplicate: a folder already DISPLAYING this name in the role, or a
      // layer already showing in that folder. The doc key is the folder's
      // identity and a rename keeps it, so the display name - not a key
      // derived from it - is what decides uniqueness. The doc key is
      // role-scoped, so the same name can exist in both roles; a duplicate is
      // same-role only.
      const duplicate =
        folderKeyByName(docOf(), role, key) !== null ||
        registryOf().layers.some(
          l => l.role === role && folderOf(folderViewOf(), l) === key,
        );
      if (duplicate) return { ok: false, reason: "duplicate" };
      // Materialise the empty folder at the root tail through the doc (the
      // single order source). A renamed folder may still hold the canonical
      // key, so a taken spelling gets a deterministic suffix instead of
      // merging into that branch.
      const folderKey = freeFolderDocKey(docOf(), role, key);
      const next = orderCreateBranch(docOf(), ORDER_KIND.FOLDER, folderKey, name, role);
      apply({
        type: COMMAND_TYPES.CREATE_FOLDER,
        doc: next,
        opts: { persist: opts?.persist !== false },
      });
      uiOf()?.rebuildAfterLayoutChange();
      // The key travels back: the caller opens the inline rename on the row it
      // just created, and re-deriving the key from the name would be a second
      // normalisation of the same string. It is the stored key's bare form,
      // which may carry a suffix when the spelling was taken.
      return { ok: true, key: folderBareOf(folderKey) };
    },

    /** Move one folder branch within its role's entry order. The whole branch
     *  travels — the folder row and every member — because the panel renders
     *  branches in `layout.order[role]` order, so the order IS the branch order.
     *  A key or target the role does not list is a no-op, so a drag that outlived
     *  a rename or a delete cannot corrupt the order.
     *  @returns true when the order changed. */
    reorderFolder(
      role: LayerRole,
      key: string,
      targetKey: string,
      after: boolean,
    ): boolean {
      // The drag passes panel-facing keys (bare stored folder keys); the doc
      // is role-namespaced. Resolve both sides to doc keys: a stored key wins,
      // a display name is the fallback for a reference that predates it.
      const docKey = layerIdOf(key) !== null ? key : folderKeyOfRef(docOf(), role, key);
      const docTarget =
        layerIdOf(targetKey) !== null
          ? targetKey
          : folderKeyOfRef(docOf(), role, targetKey);
      if (docKey === null || docTarget === null) return false;
      const next = orderMoveBranch(docOf(), docKey, docTarget, after);
      if (next === docOf()) return false;
      this.commitFolderMove(next);
      return true;
    },

    /** Move a layer into a folder, or to its role's root when `folderKey` is
     *  "". The tree guide, the folder's count and the row's position all follow
     *  from the assignment, so this is the only write the drag needs.
     *
     *  @param layerId - The layer to move.
     *  @param folderKey - Destination folder key, or "" for the role's root.
     *  @returns true when the layout changed.
     */
    moveLayerToFolder(layerId: string, folderKey: string): boolean {
      const layerInfo = registryOf().get(layerId);
      if (!layerInfo) return false;
      // The folder must exist in the doc (a materialised branch, an empty
      // branch, or a seeded author folder) and belong to this role. The
      // reference is a stored key or a display name; a key from another role
      // is refused rather than materialising a same-named branch here.
      const layerKey = layerKeyOf(layerId);
      const targetFolder =
        folderKey === "" ? null : folderKeyOfRef(docOf(), layerInfo.role, folderKey);
      if (folderKey !== "" && targetFolder === null) return false;
      const next =
        targetFolder === null
          ? orderMoveToIndex(
              docOf(),
              layerKey,
              null,
              orderChildrenOf(docOf(), null).length,
            )
          : orderMoveInto(docOf(), layerKey, targetFolder);
      if (next === docOf()) return false;
      this.commitFolderMove(next);
      return true;
    },

    /** Move a layer to its role's root at a branch position: before
     *  `beforeEntry` (a folder key or `layer:<id>`), or at the tail when null.
     *  This is what lets a layer land between two folder branches.
     *
     *  @param layerId - The layer to move.
     *  @param beforeEntry - Branch-order entry to insert before, or null.
     *  @returns true when the layout changed.
     */
    moveLayerToRootAt(layerId: string, beforeEntry: string | null): boolean {
      const layerInfo = registryOf().get(layerId);
      if (!layerInfo) return false;
      const entryKey =
        beforeEntry === null
          ? null
          : layerIdOf(beforeEntry) !== null
            ? beforeEntry
            : (folderKeyOfRef(docOf(), layerInfo.role, beforeEntry) ?? beforeEntry);
      const siblings = orderChildrenOf(docOf(), null).filter(
        s => s !== layerKeyOf(layerId),
      );
      const index =
        entryKey === null
          ? siblings.length
          : siblings.indexOf(entryKey) >= 0
            ? siblings.indexOf(entryKey)
            : siblings.length;
      const next = orderMoveToIndex(docOf(), layerKeyOf(layerId), null, index);
      if (next === docOf()) return false;
      this.commitFolderMove(next);
      return true;
    },

    /** Rename one folder branch in one role.
     *
     *  The rename rewrites only the branch's display name: the doc key is the
     *  folder's identity and stays stable, so every member's parent reference
     *  and the branch's position hold. A caller may pass the stored key or the
     *  current display name; a stored key wins when both could match.
     *
     *  Returns `{ ok: false, reason }` (and writes nothing) when the old folder
     *  does not exist (`reason: "missing"`), when the new name is blank after
     *  normalisation (`"blank"`), when the new name exceeds the readable cap
     *  (`"too-long"`), or when ANOTHER folder in the role already displays the
     *  same normalised name (`"duplicate"`; the folder itself is not a clash,
     *  so renaming to its own normalised name still rewrites the spelling and
     *  returns `{ ok: true }`).
     *
     * @param role - The UI role the folder belongs to.
     * @param key - The folder's stable key (its identity; the display name may
     *   have diverged from it after an earlier rename).
     * @param newName - The folder's new display name.
     * @param opts - Optional control over persistence.
     * @returns `{ ok: true }` when the folder was renamed (including a
     *   normalisation-only no-op), otherwise `{ ok: false, reason }` with the
     *   the folder refusal code.
     */
    renameFolder(
      role: LayerRole,
      key: string,
      newName: string,
      opts?: { persist?: boolean },
    ): FolderRenameResult {
      const oldKey = key;
      const newKey = normalizeFolderName(newName);
      if (newKey === "") return { ok: false, reason: "blank" };
      // Held to the same cap before the no-op check, so a name that is too
      // long cannot be retained by renaming it to itself.
      if (folderNameTooLong(newName)) {
        warn(
          `renameFolder refused a ${folderNameLength(newName)} code point folder name; expected at most ${FOLDER_NAME_MAX} - ignored`,
        );
        return { ok: false, reason: "too-long" };
      }
      // The doc key is the folder's identity and a rename keeps it: only the
      // display name changes. The old reference is resolved key-first (the
      // panel hands back a stored key), name-second (a caller holding the
      // display spelling).
      const oldDocKey = folderKeyOfRef(docOf(), role, oldKey);
      if (oldDocKey === null) return { ok: false, reason: "missing" };
      // One display name per role: the NAME decides a duplicate, not the
      // canonical key (a renamed folder can hold a key another folder's name
      // would spell, and the reverse). Renaming to the folder's own displayed
      // name is allowed - it rewrites the spelling. Residual ambiguity: when
      // ANOTHER branch canonically owns that name, the clash is that branch's
      // key and the rename is refused as duplicate even though it would be a
      // no-op; the refusal writes nothing, and a caller wanting the spelling
      // rewrite can pass the stored key. Resolving the no-op first would need
      // the saved-doc case to be seeded in a test, so it is documented here
      // rather than silently changed.
      const clash = folderKeyByName(docOf(), role, newKey);
      if (clash !== null && clash !== oldDocKey) {
        return { ok: false, reason: "duplicate" };
      }
      // A rename updates only the display name: the folder key is stable under
      // rename (the row's identity and every member's parent reference hold).
      const before = docOf();
      const next = orderRenameBranch(before, oldDocKey, newName.trim());
      if (next !== before) {
        apply({
          type: COMMAND_TYPES.RENAME_FOLDER,
          doc: next,
          opts: { persist: opts?.persist !== false },
        });
        // The row label is display-only, not part of the versioned view payload,
        // so a real rename still rebuilds the panel once. Renames are human-
        // frequency (not per frame); keeping the rebuild avoids a second,
        // label-only patch path that would need its own tests. A rename to the
        // current name changes nothing, so it skips both the write and the rebuild.
        uiOf()?.rebuildAfterLayoutChange();
      }
      return { ok: true };
    },

    /** Explicitly delete one folder branch in one role.
     *
     *  This is the user-facing counterpart of {@link freezeEmptyFolder} (#911):
     *  freeze is the AUTOMATIC keep (a folder that would lose its last member
     *  is pinned so the branch survives); this method is the EXPLICIT delete the
     *  row menu and the header's clean button call. The two are mutually
     *  exclusive — an explicit delete never routes through the freeze, and the
     *  freeze never hands control here.
     *
     *  Every member of the branch (its children in the doc) is PROMOTED to
     *  root, never retired: the layer stays registered and visible, only its
     *  folder association drops. The folder's key is then removed from
     *  `layout.order`, and the materialised branch order is re-derived. The
     *  display name lives on the node, so no separate name cleanup is owed.
     *
     *  Returns false (and writes nothing) when the folder does not exist —
     *  no members in this role and no key in `layout.order`. An existing but
     *  empty folder (a key with no live member) deletes the key and returns
     *  true without touching any layer.
     *
     * @param role - The UI role the folder belongs to.
     * @param key - The folder's stable key (its identity; the display name may
     *   have diverged from it after a rename).
     * @param opts - Optional control over persistence.
     * @returns true when the folder existed and was removed, false otherwise.
     */
    deleteFolder(role: LayerRole, key: string, opts?: { persist?: boolean }): boolean {
      const docKey = folderKeyOfRef(docOf(), role, key);
      if (docKey === null) return false;
      // The delete promotes every member to root (in the folder's slot) and
      // removes the branch; the registry re-derives the display order from the doc.
      const next = orderDeleteBranch(docOf(), docKey);
      this.commitFolderMove(next, opts?.persist);
      return true;
    },

    /** Remove every EMPTY folder key from one role in
     *  one operation.
     *
     *  A folder whose last member was deleted leaves a stale key behind (the
     *  automatic freeze is the reason it survives at all). The clean button on
     *  the role header clears all of them in a single pass: one schedule,
     *  one flush, one repaint. Returns how many keys were removed (0 = nothing
     *  to clean, no write).
     *
     * @param role - The UI role whose empty folders are cleaned.
     * @returns The number of empty folder keys removed.
     */
    cleanEmptyFolders(role: LayerRole): number {
      const before = Object.keys(docOf().nodes).length;
      const next = orderPruneEmptyFolders(docOf(), role);
      if (next === docOf()) return 0;
      this.commitFolderMove(next);
      return before - Object.keys(next.nodes).length;
    },

    /**
     * Drop one id's order-doc node without retiring the layer (LayerAPI
     * contract). Component clear paths use it so a redraw lands at the top of
     * the stack; `deleteLayer` reuses the same prune after marking the node
     * hidden (orderSuppress) — the hidden marker is what refuses a re-register.
     *
     * @param id - The layer ID whose stored position is being dropped.
     * @returns true if the id had an order-doc node and it was removed, false
     *   otherwise (nothing to forget).
     */
    /** Drop one id's persisted order slot (the doc node). Returns true when a
     *  slot was actually removed. */
    dropOrderSlot(id: string): boolean {
      const key = layerKeyOf(id);
      const next = orderDropNode(docOf(), key);
      if (next === docOf()) return false;
      apply({
        type: COMMAND_TYPES.DROP_SLOT,
        doc: next,
        opts: { persist: true },
      });
      return true;
    },

    /**
     * Move a registered layer one position up in z-order (toward index 0).
     * Respects role boundaries (overlay to base never crosses).
     * @param {string} id - Layer ID previously passed to registerLayer().
     * @returns {boolean} true if the layer was moved, false if already at top,
     *   at the base boundary, or unknown.
     */

    /** The role of a doc node: a layer's registry role, a folder's stored role
     *  (or its first member's role when empty), a group's first member's role. */
    nodeRoleOf(key: string): string | null {
      const node = docOf().nodes[key];
      if (node === undefined) return null;
      if (isLeafKind(node.kind)) {
        // The node kind already proves the prefix, so the decode is total.
        return registryOf().get(layerIdOf(key) as string)?.role ?? null;
      }
      const member = orderChildrenOf(docOf(), key)[0];
      if (member !== undefined) {
        const mn = docOf().nodes[member];
        if (mn !== undefined && isLeafKind(mn.kind)) {
          return registryOf().get(layerIdOf(member) as string)?.role ?? null;
        }
      }
      return isFolderKind(node.kind) ? (node.role ?? null) : null;
    },

    /** Step any panel row (layer, folder, or group branch) one position within its
     *  own parent's sibling order — the node-level move. The registry z order
     *  follows through applyCommand. `up` moves the node before its previous
     *  sibling; `down` after its next sibling. A root node never crosses the
     *  overlay/base role boundary; a container member never leaves its folder. */
    stepRow(rowKey: string, up: boolean): boolean {
      const node = docOf().nodes[rowKey];
      if (node === undefined) return false;
      const siblings = orderChildrenOf(docOf(), node.parent);
      const index = siblings.indexOf(rowKey);
      if (index < 0) return false;
      const target = up ? index - 1 : index + 1;
      if (target < 0 || target >= siblings.length) return false;
      // Cross-role guard at the root: overlay and base never swap.
      if (node.parent === null) {
        const roleA = this.nodeRoleOf(rowKey);
        const roleB = this.nodeRoleOf(siblings[target]);
        if (roleA !== null && roleB !== null && roleA !== roleB) return false;
      }
      const next = orderStepNode(docOf(), rowKey, up ? -1 : 1);
      if (next === docOf()) return false;
      if (isLeafKind(node.kind)) {
        const id = layerIdOf(rowKey) as string;
        const item = registryOf().get(id);
        if (!item) return false;
        return this.commitReorder(id, item, () =>
          apply({
            type: COMMAND_TYPES.MOVE,
            doc: next,
            opts: { persist: true },
          }),
        );
      }
      this.commitFolderMove(next);
      return true;
    },

    /**
     * Move a registered layer one position up in z-order (toward index 0).
     * Respects role boundaries (overlay to base never crosses).
     * @param {string} id - Layer ID previously passed to registerLayer().
     * @returns {boolean} true if the layer was moved, false if already at top,
     *   at the base boundary, or unknown.
     */
    /** Step any panel row (layer, folder, or group branch) by its order key. */
    moveRow(rowKey: string, up: boolean): boolean {
      return this.stepRow(rowKey, up);
    },

    moveLayerUp(id: string): boolean {
      return this.stepRow(layerKeyOf(id), true);
    },

    /**
     * Move a registered layer one position down in z-order (away from index 0).
     * Respects role boundaries (overlay to base never crosses).
     * @param {string} id - Layer ID previously passed to registerLayer().
     * @returns {boolean} true if the layer was moved, false if already at bottom
     *   of its role or unknown.
     */
    moveLayerDown(id: string): boolean {
      return this.stepRow(layerKeyOf(id), false);
    },
  };
};

export { createOrderCommands };
