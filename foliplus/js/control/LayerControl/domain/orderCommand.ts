// control/LayerControl/domain/orderCommand — the one folder/order command writer.
//
// Pure relocation from controller.ts (G10 reorder + G14 folder/order + row step).
// Every write is a Command handed to the injected apply port: the controller's
// applyCommand remains the single order-doc funnel. This part holds no state.
import { type FolderCreateResult, type FolderRenameResult } from "../folderRefusal.js";
import type { LayerUI } from "../ui/index.js";
import {
  EVENTS,
  ORIGIN_KIND,
  SYSTEM_VIA,
  type SettledOperation,
} from "#core/event/index.js";
import {
  COMMAND_TYPES,
  type Command,
  FOLDER_NAME_MAX,
  type FolderView,
  type LayerInfo,
  type LayerInfoRegistry,
  type LayerKind,
  type LayerRole,
  NODE_KEY_PREFIX,
  ORDER_KIND,
  type OrderDoc,
  ROLE,
  folderDocKey,
  folderNameLength,
  folderNameTooLong,
  folderOf,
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
const createOrderCommandsPart = (deps: OrderCommandsDeps) => {
  const {
    docOf,
    registryOf,
    folderViewOf,
    uiOf,
    uiContainerOf,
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
        const operation = beginOperation();
        if (uiContainerOf() && uiOf()) {
          operation.emit(EVENTS.LAYER_LIST_REBUILD, {
            kind: ORIGIN_KIND.SYSTEM,
            via: SYSTEM_VIA.TEARDOWN,
          });
        }
        try {
          operation.throwIfFailed();
        } catch (syncError) {
          // The commit failure is the one the caller asked about; a panel
          // subscriber failing on top of it is recorded, not substituted.
          warn("reorder panel sync failed after a commit error", syncError);
        }
        throw commit.failures[0].error;
      }
      const operation = beginOperation();
      if (uiContainerOf() && uiOf()) {
        operation.emit(EVENTS.LAYER_LIST_REBUILD, {
          kind: ORIGIN_KIND.SYSTEM,
          via: SYSTEM_VIA.TEARDOWN,
        });
      }
      // The panel sync above is this operation's own side effect, so it lands
      // before the notify: a subscriber reading the row order out of the panel
      // during the CHANGE sees the order tree that was just made. That same
      // fan-out is where a subscriber can retire what the move announces for —
      // destroying the control or unregistering the layer — so the entry is
      // re-read rather than reused: a swap under the same id would otherwise
      // be announced on top of the order tree it just rendered. A controller
      // with no panel never synced anything and announces as usual.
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
    bringLayerToFront(id: string) {
      const item = registryOf().get(id);
      if (!item) return;
      const idx = registryOf().indexOf(item);
      if (idx <= 0) return;
      if (item?.role === ROLE.BASE) return;
      // The doc is the single source: root index 0 is the top of the overlay
      // section (overlay rows precede base rows in the root ladder).
      const next = orderMoveToIndex(docOf(), layerKeyOf(id), null, 0);
      if (next === docOf()) return;
      this.commitReorder(id, item, () =>
        apply({
          type: COMMAND_TYPES.MOVE,
          doc: next,
          opts: { persist: true },
        }),
      );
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
      // Duplicate: a same-name folder branch anywhere in the doc, or a layer
      // already showing in that folder. The folder directory is name-keyed and
      // global (the doc has no role on a folder node — a folder's role is the
      // role of its members, so an empty folder carries no role until a member
      // joins it).
      // The doc key is role-scoped, so the same name can exist in both roles;
      // a duplicate is same-role only.
      const folderKey = folderDocKey(role, key);
      const duplicate =
        docOf().nodes[folderKey] !== undefined ||
        registryOf().layers.some(
          l => l.role === role && folderOf(folderViewOf(), l) === key,
        );
      if (duplicate) return { ok: false, reason: "duplicate" };
      // Materialise the empty folder at the root tail through the doc (the
      // single order source).
      const next = orderCreateBranch(docOf(), ORDER_KIND.FOLDER, folderKey, name, role);
      apply({
        type: COMMAND_TYPES.CREATE_FOLDER,
        doc: next,
        opts: { persist: opts?.persist !== false },
      });
      uiOf()?.rebuildAfterLayoutChange();
      // The key travels back: the caller opens the inline rename on the row it
      // just created, and re-deriving the key from the name would be a second
      // normalisation of the same string.
      return { ok: true, key };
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
      // The drag passes panel-facing keys (bare folder names); the doc is
      // role-namespaced. Resolve both sides to doc keys.
      const docKey =
        key.startsWith(NODE_KEY_PREFIX.LAYER) || key.startsWith(NODE_KEY_PREFIX.FOLDER)
          ? key
          : folderDocKey(role, key);
      const docTarget =
        targetKey.startsWith(NODE_KEY_PREFIX.LAYER) ||
        targetKey.startsWith(NODE_KEY_PREFIX.FOLDER)
          ? targetKey
          : folderDocKey(role, targetKey);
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
      // The folder must exist in the doc (a materialised branch, an empty branch,
      // or a seeded author folder). A key from another role is refused — the
      // directory is name-keyed and global, so materialising a same-named branch
      // here would read as a duplicate.
      const layerKey = layerKeyOf(layerId);
      if (folderKey !== "") {
        if (docOf().nodes[folderDocKey(layerInfo.role, folderKey)] === undefined) {
          return false;
        }
      }
      const next =
        folderKey === ""
          ? orderMoveToIndex(
              docOf(),
              layerKey,
              null,
              orderChildrenOf(docOf(), null).length,
            )
          : orderMoveInto(docOf(), layerKey, folderDocKey(layerInfo.role, folderKey));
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
          : beforeEntry.startsWith(NODE_KEY_PREFIX.LAYER) ||
              beforeEntry.startsWith(NODE_KEY_PREFIX.FOLDER)
            ? beforeEntry
            : (() => {
                const roleKey = folderDocKey(layerInfo.role, beforeEntry);
                if (docOf().nodes[roleKey] !== undefined) return roleKey;
                const hit = Object.entries(docOf().nodes).find(
                  ([, n]) =>
                    n.kind === ORDER_KIND.FOLDER &&
                    n.role === layerInfo.role &&
                    n.name === beforeEntry,
                );
                return hit ? hit[0] : beforeEntry;
              })();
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
     *  The rename changes the folder's identity key AND every live member's
     *  `folder` display spelling, but NEVER moves the branch: the old key is
     *  replaced by the new key at the same position in `layout.order`. A
     *  rename of a folder that is not listed (anchor-ordered, never
     *  frozen) leaves `layout.order` untouched — the branch stays unlisted and
     *  its members move with it because their `folder` spelling changed.
     *
     *  Returns `{ ok: false, reason }` (and writes nothing) when the old folder
     *  does not exist (`reason: "missing"`), when the new name is blank after
     *  normalisation (`"blank"`), when the new name exceeds the readable cap
     *  (`"too-long"`), or when a folder with the same normalised new name
     *  already exists (`"duplicate"`; other than the old folder itself — a
     *  normalisation-only rename is a no-op that returns `{ ok: true }` without
     *  writing).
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
      // The doc keeps the folder's stable key (folder:<folded>); a rename
      // rekeys the node AND every member under it (the key IS the identity).
      // The folder must exist as a branch to rename.
      const oldDocKey = folderDocKey(role, oldKey);
      const newDocKey = folderDocKey(role, newKey);
      const inDoc = docOf().nodes[oldDocKey] !== undefined;
      if (!inDoc) return { ok: false, reason: "missing" };
      // The directory is name-keyed and global (one entry per key): a rename to a
      // key already claimed by a DIFFERENT folder is a duplicate. The folder's own
      // key is not a collision.
      const duplicate = newKey !== oldKey && docOf().nodes[newDocKey] !== undefined;
      if (duplicate) return { ok: false, reason: "duplicate" };
      // A rename updates only the display name: the folder key is stable under
      // rename (the row's identity and every member's parent reference hold).
      const next = orderRenameBranch(docOf(), oldDocKey, newName.trim());
      apply({
        type: COMMAND_TYPES.RENAME_FOLDER,
        doc: next,
        opts: { persist: opts?.persist !== false },
      });
      uiOf()?.rebuildAfterLayoutChange();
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
     *  Every member of the folder (same role + same normalize(name)) is
     *  PROMOTED to root, never retired: the layer stays registered and visible,
     *  only its folder association drops. The folder's key is then removed from
     *  `layout.order`, and the materialised branch order is re-derived. The
     *  display name is not separately persisted, so no name cleanup is owed.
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
      const docKey = folderDocKey(role, key);
      if (docOf().nodes[docKey] === undefined) return false;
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
      if (node.kind === ORDER_KIND.LAYER) {
        return registryOf().get(key.slice(NODE_KEY_PREFIX.LAYER.length))?.role ?? null;
      }
      const member = orderChildrenOf(docOf(), key)[0];
      if (member !== undefined) {
        const mn = docOf().nodes[member];
        if (mn?.kind === ORDER_KIND.LAYER) {
          return (
            registryOf().get(member.slice(NODE_KEY_PREFIX.LAYER.length))?.role ?? null
          );
        }
      }
      return node.kind === ORDER_KIND.FOLDER ? (node.role ?? null) : null;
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
      if (node.kind === ORDER_KIND.LAYER) {
        const id = rowKey.slice(NODE_KEY_PREFIX.LAYER.length);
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

export { createOrderCommandsPart };
