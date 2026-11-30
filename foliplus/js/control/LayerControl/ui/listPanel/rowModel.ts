// control/LayerControl/ui/listPanel/rowModel — pure panel row projection; no DOM, no writes.
/**
 * The panel row sequence has exactly ONE fact source: OrderView.entries (itself
 * derived from one resolveView, shared with the z ladder). This module turns
 * that source plus fold facts into the flat RowModel a future keyed commit will
 * paint. It reads no DOM, writes no DOM, and keeps hover/cursor/drag state out —
 * those stay in the UI-local rail projection.
 */
import {
  type FolderView,
  type LayerInfo,
  type LayerRole,
  NODE_KEY_PREFIX,
  ORDER_KIND,
  type OrderView,
  type ProjectedEntry,
  ROLE,
} from "#core/layer/index.js";
import {
  effectiveFolderFolded,
  effectiveRoleFolded,
} from "#control/LayerControl/fold/index.js";

interface FoldFacts {
  readonly userRoles: Readonly<Record<string, boolean>>;
  readonly authorRoles: Readonly<Record<string, boolean>>;
  readonly authorFolders: ReadonlySet<string>;
  readonly userFolders: Readonly<Record<string, boolean>>;
}

interface RowsModelInput {
  readonly entries: OrderView["entries"];
  readonly layers: readonly LayerInfo[];
  readonly folderView: FolderView;
  readonly fold: FoldFacts;
}

const ROLE_KIND = "role";
type RowModelKind =
  typeof ROLE_KIND | typeof ORDER_KIND.FOLDER | typeof ORDER_KIND.LAYER;

interface RowModel {
  /** Stable keyed-diff identity: role:<role> / folder:<role>:<key> / layer:<id>. */
  readonly key: string;
  readonly kind: RowModelKind;
  readonly role: LayerRole;
  /** True for the fold of a role/folder row; always false for a layer row. */
  readonly folded: boolean;
  /** Hidden because an ancestor is folded (the GROUP_FOLDED class). */
  readonly hiddenByAncestor: boolean;
  /** aria-expanded for fold-bearing rows, null for leaf rows. */
  readonly ariaExpanded: boolean | null;
  readonly entry?: ProjectedEntry;
  readonly layer?: LayerInfo;
}

/** A role keeps the header while it owns a live layer or an ordered folder key.
 *  Mirrors the renderer gate; no second definition is allowed. */
const rolesWithHeader = (input: RowsModelInput, role: LayerRole): boolean =>
  input.layers.some(info => info.role === role) ||
  Boolean(input.folderView.order[role]?.length);

/** The one projection. Role order follows the layer sequence, with the two
 *  declared roles appended for folder-only sections. */
const buildRowsModel = (input: RowsModelInput): RowModel[] => {
  const out: RowModel[] = [];
  const seenRoles = new Set<LayerRole>();
  const emitRole = (role: LayerRole): void => {
    if (seenRoles.has(role) || !rolesWithHeader(input, role)) return;
    seenRoles.add(role);
    const roleFolded = effectiveRoleFolded(
      input.fold.userRoles,
      input.fold.authorRoles,
      role,
    );
    out.push({
      key: `role:${role}`,
      kind: ROLE_KIND,
      role,
      folded: roleFolded,
      hiddenByAncestor: false,
      ariaExpanded: !roleFolded,
    });
    for (const entry of input.entries[role] ?? []) {
      if (entry.kind === ORDER_KIND.LAYER) {
        out.push({
          key: NODE_KEY_PREFIX.LAYER + entry.layer.id,
          kind: ORDER_KIND.LAYER,
          role,
          layer: entry.layer,
          folded: false,
          hiddenByAncestor: roleFolded,
          ariaExpanded: null,
        });
        continue;
      }
      const folderFolded = effectiveFolderFolded(
        input.fold.authorFolders,
        input.fold.userFolders,
        role,
        entry.key,
      );
      out.push({
        key: `${NODE_KEY_PREFIX.FOLDER + role}:${entry.key}`,
        kind: ORDER_KIND.FOLDER,
        role,
        entry,
        folded: folderFolded,
        hiddenByAncestor: roleFolded,
        ariaExpanded: !folderFolded,
      });
      for (const member of entry.members) {
        out.push({
          key: NODE_KEY_PREFIX.LAYER + member.id,
          kind: ORDER_KIND.LAYER,
          role,
          layer: member,
          folded: false,
          hiddenByAncestor: roleFolded || folderFolded,
          ariaExpanded: null,
        });
      }
    }
  };
  for (const info of input.layers) {
    if (!seenRoles.has(info.role)) emitRole(info.role as LayerRole);
  }
  for (const role of [ROLE.OVERLAY, ROLE.BASE]) emitRole(role);
  return out;
};

export { buildRowsModel };
export type { RowsModelInput };
