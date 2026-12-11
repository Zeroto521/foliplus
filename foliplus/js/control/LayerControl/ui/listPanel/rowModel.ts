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
import type { RowCell } from "./rowView.js";
import {
  type FolderView,
  type LayerInfo,
  type LayerRole,
  ORDER_KIND,
  type OrderView,
  type ProjectedEntry,
  ROLE_ORDER,
  branchDocKeyOf,
  isLeafKind,
  layerKeyOf,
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

/** Content one row paints. Layer rows carry the panel's existing cell
 *  projection; role/folder rows carry the aggregate the count cell shows.
 *  Absent on a fold/order-only commit: those passes change no content. */
type RowPaint =
  | { readonly kind: typeof ROW_KIND.LAYER; readonly cell: RowCell }
  | {
      readonly kind: typeof ROW_KIND.ROLE | typeof ROW_KIND.FOLDER;
      readonly total: number;
      readonly on: number;
      readonly tooltip?: string;
    };

interface RowsModelInput {
  readonly entries: OrderView["entries"];
  readonly layers: readonly LayerInfo[];
  readonly folderView: FolderView | null | undefined;
  readonly fold: FoldFacts;
  /** Explicit role order for callers that own a fixed header sequence. */
  readonly roleOrder?: readonly LayerRole[];
  /** Layer content, injected by the panel's existing cell builder. */
  readonly contentOf?: (layer: LayerInfo) => RowCell;
  /** Narrow a content paint to these rows (a single-row update) instead of
   *  every row (a full counts refresh). */
  readonly contentFor?: {
    readonly layers?: ReadonlySet<string>;
    readonly roles?: ReadonlySet<string>;
  };
  /** Role/folder counts, injected by the panel's existing aggregate read. */
  readonly countsOf?: (row: {
    readonly kind: typeof ROW_KIND.ROLE | typeof ROW_KIND.FOLDER;
    readonly role: LayerRole;
    readonly key: string | null;
  }) => { readonly total: number; readonly on: number; readonly tooltip?: string };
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
  /** Content to paint; absent when this pass only moves/folds rows. A thunk
   *  so a row that is not painted (unmounted, or outside contentFor) never
   *  pays for building its cell. */
  readonly paint?: () => RowPaint | undefined;
}

/** The one projection. Role order follows the layer sequence, with the two
 *  declared roles appended for folder-only sections. */
const buildRowsModel = (input: RowsModelInput): RowModel[] => {
  const out: RowModel[] = [];
  const seenRoles = new Set<LayerRole>();
  const gateInput = { layers: input.layers, folderView: input.folderView };
  const paintOfLayer = (layer: LayerInfo): (() => RowPaint | undefined) | undefined => {
    const contentOf = input.contentOf;
    if (!contentOf) return undefined;
    if (input.contentFor?.layers && !input.contentFor.layers.has(layer.id)) {
      return undefined;
    }
    return () => ({ kind: ROW_KIND.LAYER, cell: contentOf(layer) });
  };
  const paintOfCount = (
    kind: typeof ROW_KIND.ROLE | typeof ROW_KIND.FOLDER,
    role: LayerRole,
    key: string | null,
  ): (() => RowPaint | undefined) | undefined => {
    const countsOf = input.countsOf;
    if (!countsOf) return undefined;
    if (input.contentFor?.roles && !input.contentFor.roles.has(role)) {
      return undefined;
    }
    return () => ({ kind, ...countsOf({ kind, role, key }) });
  };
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
      paint: paintOfCount(ROW_KIND.ROLE, role, null),
    });
    const entries = input.entries[role] ?? [];
    entries.forEach((entry, entryIndex) => {
      const isLastEntry = entryIndex === entries.length - 1;
      // The entry shape narrows; a leaf kind is exactly the layer face
      // (isLeafKind is the descriptor's answer, not a second kind list).
      if (isLeafKind(entry.kind) && ORDER_KIND.LAYER in entry) {
        out.push({
          key: layerKeyOf(entry.layer.id),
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
          paint: paintOfLayer(entry.layer),
        });
        return;
      }
      const branchKey = branchDocKeyOf(entry.kind, role, entry.key);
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
        paint: paintOfCount(ROW_KIND.FOLDER, role, entry.key),
      });
      // Hoist the narrowed branch facts: a parameter's narrowing is reset in a
      // nested function, but these consts carry it in.
      const memberCount = entry.members.length;
      const branchDepth = entry.depth;
      const branchEntryKey = entry.key;
      entry.members.forEach((member, memberIndex) => {
        out.push({
          key: layerKeyOf(member.id),
          kind: ROW_KIND.LAYER,
          depth: branchDepth + 1,
          parentKey: branchKey,
          isLastSibling: memberIndex === memberCount - 1,
          role,
          layer: member,
          folded: false,
          hiddenByAncestor: roleFolded || branchFolded,
          ariaExpanded: null,
          entryKey: branchEntryKey,
          paint: paintOfLayer(member),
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
    orderedRoles.push(...ROLE_ORDER);
  }
  for (const role of orderedRoles) emitRole(role);
  return out;
};

export { buildRowsModel };
export type { RowModel };
