// control/LayerControl/ui/listPanel/rowModel — pure panel row projection; no DOM, no writes.
/**
 * The panel row sequence has exactly ONE fact source: OrderView.entries (itself
 * derived from one resolveView, shared with the z ladder). This module turns
 * that source plus fold facts into the flat RowModel a future keyed commit will
 * paint. It reads no DOM, writes no DOM, and keeps hover/cursor/drag state out —
 * those stay in the UI-local rail projection.
 *
 * Tree facts (depth / parentKey / isLastSibling) are part of this projection so
 * the future keyed commit never re-derives them from the DOM. Only role/folder
 * fold state is still supplied by the caller's fold facts.
 */
import { type RailRow } from "./railState.js";
import { ROW_KIND, type RowKind } from "./railVocabulary.js";
import { rolesWithHeader } from "./rolesWithHeader.js";
import {
  type FolderView,
  type LayerInfo,
  type LayerRole,
  NODE_KEY_PREFIX,
  ORDER_KIND,
  type OrderView,
  type ProjectedEntry,
  ROLE,
  rootLayerEntry,
} from "#core/layer/index.js";
import {
  effectiveFolderFolded,
  effectiveRoleFolded,
} from "#control/LayerControl/fold/index.js";

interface FoldFacts {
  readonly intentRoles: Readonly<Record<string, boolean>>;
  readonly authorRoles: Readonly<Record<string, boolean>>;
  readonly authorFolders: ReadonlySet<string>;
  readonly intentFolders: Readonly<Record<string, boolean>>;
}

interface RowsModelInput {
  readonly entries: OrderView["entries"];
  readonly layers: readonly LayerInfo[];
  readonly folderView: FolderView | null | undefined;
  readonly fold: FoldFacts;
  /** Explicit role order for callers that own a fixed header sequence. */
  readonly roleOrder?: readonly LayerRole[];
}

interface RowModel extends Pick<RailRow, "depth" | "parentKey" | "isLastSibling"> {
  /** Stable keyed-diff identity: role:<role> / folder:<role>:<key> / layer:<id>. */
  readonly key: string;
  readonly kind: RowKind;
  /** 0 for role headers; 1 for root children; branch depth + 1 for members. */
  readonly depth: number;
  /** Null for root rows; branch key for a nested member. */
  readonly parentKey: string | null;
  readonly isLastSibling: boolean;
  readonly role: LayerRole;
  /** True for the fold of a role/folder row; always false for a layer row. */
  readonly folded: boolean;
  /** Hidden because an ancestor is folded (the GROUP_FOLDED class). */
  readonly hiddenByAncestor: boolean;
  /** aria-expanded for fold-bearing rows, null for leaf rows. */
  readonly ariaExpanded: boolean | null;
  /** The layout entry this row BELONGS to: a branch's own key, its members'
   *  branch key, or a root layer's "layer:<id>" entry key. Null for role
   *  headers, which own no order entry. The drag path reads ownership here,
   *  never from a DOM attribute. */
  readonly entryKey: string | null;
  readonly entry?: ProjectedEntry;
  readonly layer?: LayerInfo;
}

/** The one projection. Role order follows the layer sequence, with the two
 *  declared roles appended for folder-only sections. */
const buildRowsModel = (input: RowsModelInput): RowModel[] => {
  const out: RowModel[] = [];
  const seenRoles = new Set<LayerRole>();
  const gateInput = { layers: input.layers, folderView: input.folderView };
  const emitRole = (role: LayerRole): void => {
    if (seenRoles.has(role) || !rolesWithHeader(gateInput, role)) return;
    seenRoles.add(role);
    const roleFolded = effectiveRoleFolded(
      input.fold.intentRoles,
      input.fold.authorRoles,
      role,
    );
    const roleKey = `role:${role}`;
    out.push({
      key: roleKey,
      kind: ROW_KIND.ROLE,
      depth: 0,
      parentKey: null,
      isLastSibling: true,
      role,
      folded: roleFolded,
      hiddenByAncestor: false,
      ariaExpanded: !roleFolded,
      entryKey: null,
    });
    const entries = input.entries[role] ?? [];
    entries.forEach((entry, entryIndex) => {
      const isLastEntry = entryIndex === entries.length - 1;
      if (entry.kind === ORDER_KIND.LAYER) {
        out.push({
          key: NODE_KEY_PREFIX.LAYER + entry.layer.id,
          kind: ROW_KIND.LAYER,
          depth: 1,
          parentKey: null,
          isLastSibling: isLastEntry,
          role,
          layer: entry.layer,
          folded: false,
          hiddenByAncestor: roleFolded,
          ariaExpanded: null,
          entryKey: rootLayerEntry(entry.layer.id),
        });
        return;
      }
      const branchPrefix =
        entry.kind === ORDER_KIND.GROUP
          ? NODE_KEY_PREFIX.GROUP
          : NODE_KEY_PREFIX.FOLDER;
      const branchKey = `${branchPrefix}${role}:${entry.key}`;
      const branchKind =
        entry.kind === ORDER_KIND.GROUP ? ROW_KIND.GROUP : ROW_KIND.FOLDER;
      const branchFolded = effectiveFolderFolded(
        input.fold.authorFolders,
        input.fold.intentFolders,
        role,
        entry.key,
      );
      out.push({
        key: branchKey,
        kind: branchKind,
        depth: entry.depth,
        parentKey: null,
        isLastSibling: isLastEntry,
        role,
        entry,
        folded: branchFolded,
        hiddenByAncestor: roleFolded,
        ariaExpanded: !branchFolded,
        entryKey: entry.key,
      });
      entry.members.forEach((member, memberIndex) => {
        out.push({
          key: NODE_KEY_PREFIX.LAYER + member.id,
          kind: ROW_KIND.LAYER,
          depth: entry.depth + 1,
          parentKey: branchKey,
          isLastSibling: memberIndex === entry.members.length - 1,
          role,
          layer: member,
          folded: false,
          hiddenByAncestor: roleFolded || branchFolded,
          ariaExpanded: null,
          entryKey: entry.key,
        });
      });
    });
  };
  const orderedRoles: LayerRole[] = [];
  if (input.roleOrder) {
    orderedRoles.push(...input.roleOrder);
  } else {
    for (const info of input.layers) {
      if (!orderedRoles.includes(info.role)) orderedRoles.push(info.role);
    }
    orderedRoles.push(ROLE.OVERLAY, ROLE.BASE);
  }
  for (const role of orderedRoles) emitRole(role);
  return out;
};

export { buildRowsModel };
export type { RowModel, RowsModelInput };
