// core/layer/resolve/view — adapt the generic resolution to the panel/registry.
//
// The engine (core/layer/resolve/tree) knows only node keys; here the leaf key
// "layer:<id>" is resolved to a LayerRecord and rows/entries are partitioned by role.
// `z` is the DFS leaf flatten of a role (branch does not change z semantics).
import { ROLE } from "../const.js";
import { layerKeyOf } from "../model/default.js";
import { folderBareOf } from "../model/doc.js";
import {
  ORDER_KIND,
  ORDER_KIND_DESCRIPTOR,
  isBranchKind,
  isFolderKind,
  isLeafKind,
  layerIdOf,
} from "../model/kind.js";
import type { BranchKind, LayerRecord, OrderDoc } from "../model/type.js";
import type { LayerRole } from "../role.js";
import { derivePresenceIndex } from "../runtime/presence.js";
import { type RoleAggregates, buildRoleAggregates } from "./aggregate.js";
import type { FolderView } from "./folderView.js";
import {
  type BranchRow,
  type OrderRow,
  type ParentView,
  type Present,
  type ResolvedView,
  resolveView,
} from "./tree.js";

/** The panel-facing folder key: the doc key without the \"folder:\" prefix. A
 *  folder's stable identity is the doc key; the panel and drag anchors use the
 *  normalized folder name (the old array-model convention), so a rename never
 *  re-keys the row. */
const panelFolderKey = (key: string): string => folderBareOf(key);

/** The role that owns a layer (its LayerRecord.role); unknown ids are not present. */
type RoleOf = (id: string) => LayerRole | null;

/** One projected entry (a folder/group branch with its live members, or a root layer row).
 *
 *  `members` is DERIVED from the engine BranchRow.children leaf order (present-
 *  filtered, then looked up to LayerRecord) — never a separate registry sort, so
 *  rows and z stay the same source (design note: one single source). */
type ProjectedEntry =
  | {
      readonly kind: BranchKind;
      readonly key: string;
      readonly name: string;
      readonly depth: number;
      readonly members: LayerRecord[];
    }
  | { readonly kind: typeof ORDER_KIND.LAYER; readonly layer: LayerRecord };

/** Re-export the engine projection types so the adapter contract is one import. */

/** The roles in the fixed panel/z order: overlay first, then base. */
const ROLE_ORDER: readonly LayerRole[] = [ROLE.OVERLAY, ROLE.BASE];

/** The single controller-facing projection: one resolve, three derived views.
 *
 *  `rows` is typed per role (OrderRow[]); `entries` carries BranchRow.kind/depth
 *  with live LayerRecord `members`; `z` is the flat role ladder (overlays before
 *  base) that feeds registry.normalizeGroups. All three come from ONE resolveView
 *  call, so rows and z can never disagree (design note: one single source). */
interface OrderView {
  readonly rows: Record<LayerRole, OrderRow[]>;
  readonly entries: Record<LayerRole, ProjectedEntry[]>;
  readonly z: string[];
  /** The one engine resolution every other field is derived from. */
  readonly resolved: ResolvedView;
  /** Folder mirror derived from the same resolution, not a second one. */
  readonly folderView: FolderView;
  /** Presence predicate derived once from the registry by this resolve. Every
   *  reader (rows/z/entries/folder mirror) uses this one projection; no caller
   *  injects a second, possibly divergent presence set. */
  readonly present: Present;
  /** Role tables filled by refreshAggregates from one visibility predicate. The
   *  control reads them; it never builds or caches them itself. The Map
   *  instance is replaced on every refresh, so it is not a stable identity:
   *  a reader must read it per use instead of holding the old Map.
   *
   *  This is the ONE writable slot: the #2121 refresh contract replaces the
   *  Map, so the View shell cannot be frozen as a whole and this field stays
   *  non-readonly on purpose. */
  aggregates: Map<string, RoleAggregates>;
}

/** Narrow a projected entry to its branch arm through the one kind face (the
 *  same predicate shape the list panel uses). */
const isBranchEntry = (
  entry: ProjectedEntry,
): entry is Extract<ProjectedEntry, { members: LayerRecord[] }> =>
  isBranchKind(entry.kind);

/** Freeze the immutable half of one resolve: every projection array, each
 *  branch's child list and each branch entry's member list, plus every nested
 *  container of the folder mirror. The View shell and `aggregates` stay
 *  writable because `refreshAggregates` replaces the table on every panelVersion
 *  bump (the #2121 contract: the Map instance is not a stable identity). One
 *  call site, so the frozen set cannot drift per reader.
 *
 *  Writable-surface registration (the one shell exception): exactly one
 *  slot stays assignable on the shell - `aggregates` (replaced wholesale
 *  by `refreshAggregates`, never mutated entry-wise by anyone); the shell
 *  object itself stays unfrozen so that single assignment can land.
 *  Every other shell field is still only type-readonly, so a runtime write
 *  to one would succeed silently; the guard is the readonly type plus the
 *  immutability suite (V1/V2), and any NEW writable slot must be added
 *  here with its reason before it is used. */
const freezeResolved = (view: OrderView): OrderView => {
  // Element objects too, not only the arrays: a frozen array still hands out
  // mutable row/branch objects. LayerRecord members stay unfrozen - they belong to
  // the registry, not to this projection.
  for (const branch of view.resolved.branches) {
    Object.freeze(branch.children);
    Object.freeze(branch);
  }
  for (const row of view.resolved.rows) Object.freeze(row);
  Object.freeze(view.resolved.rows);
  Object.freeze(view.resolved.leaves);
  Object.freeze(view.resolved.branches);
  Object.freeze(view.resolved);
  for (const role of ROLE_ORDER) {
    Object.freeze(view.rows[role]);
    Object.freeze(view.entries[role]);
    for (const entry of view.entries[role]) {
      Object.freeze(entry);
      // A branch entry's member list is this projection's too: a frozen entry
      // still hands out a mutable array. Its LayerRecord elements stay unfrozen -
      // they belong to the registry.
      if (isBranchEntry(entry)) Object.freeze(entry.members);
    }
  }
  Object.freeze(view.z);
  // The two derived projections are owned by this resolve too: nothing
  // rewrites them afterwards, so a reader cannot mutate the folder mirror or
  // the presence predicate. The outer object alone is not the contract - every
  // nested container and element is frozen here, so no level stays writable.
  // The View shell and `aggregates` stay writable on purpose (the #2121
  // refresh replaces the Map).
  Object.freeze(view.folderView.folders);
  for (const folder of view.folderView.folders) Object.freeze(folder);
  Object.freeze(view.folderView.order);
  // Freeze whatever role arrays exist; Object.freeze of a missing entry would
  // be a no-op anyway, so there is no branch to leave half-covered.
  for (const ordered of Object.values(view.folderView.order)) {
    Object.freeze(ordered);
  }
  Object.freeze(view.folderView.members);
  for (const member of Object.values(view.folderView.members)) {
    Object.freeze(member);
  }
  Object.freeze(view.folderView);
  Object.freeze(view.present);
  return view;
};

/** One parse of an immutable input. The panel caches on the View identity, so
 *  the parser holds the input and keeps no memo of its own: aggregates are
 *  refreshed on the returned View afterwards (refreshAggregates). */
class ViewParser {
  private readonly doc: OrderDoc;
  private readonly registry: readonly LayerRecord[];

  constructor(doc: OrderDoc, registry: readonly LayerRecord[]) {
    this.doc = doc;
    this.registry = registry;
  }

  parse(): OrderView {
    const { doc, registry } = this;
    // ONE registry snapshot feeds both derived structures. Every downstream
    // projection shares them instead of rebuilding its own presence/id map.
    const { byId, present } = derivePresenceIndex(registry);
    const roleOf: RoleOf = id => byId.get(id)?.role ?? null;
    const resolved = resolveView(doc, present);
    const v = resolved;
    const rows: Record<LayerRole, OrderRow[]> = {
      [ROLE.OVERLAY]: [],
      [ROLE.BASE]: [],
    };
    const entries: Record<LayerRole, ProjectedEntry[]> = {
      [ROLE.OVERLAY]: [],
      [ROLE.BASE]: [],
    };
    const z: string[] = [];
    // Key-addressed view of the SAME branch array the engine produced: the row
    // loop below needs each row's branch, and a per-row `find` made that step
    // O(rows x branches). One map over the one projection, so there is no
    // second fact to keep in step.
    const branchByKey = new Map<string, BranchRow>(
      v.branches.map(b => [b.key, b] as const),
    );
    const leafRole = new Map<string, LayerRole>();
    for (const r of v.rows) {
      const id = layerIdOf(r.key);
      if (id !== null) {
        const role = roleOf(id);
        if (role !== null) leafRole.set(r.key, role);
      }
    }
    for (const r of v.rows) {
      if (isLeafKind(r.kind)) {
        const role = leafRole.get(r.key);
        if (role == null) continue;
        // A member layer lives inside its folder branch (the folder row below
        // carries it in `members`); only a root layer is an entry of its own.
        // Without the guard the same layer is both a folder member and a
        // separate root entry, so a drop after the folder resolves to the
        // member row instead of the tail.
        const parent = doc.nodes[r.key]?.parent;
        if (parent !== null && parent !== undefined) continue;
        rows[role].push(r);
        // ORDER_KIND.LAYER rows carry layer keys: present() rejects a null id
        // (runtime/presence.ts), so the non-null assertion is the invariant, stated.
        // present() admitted this row, and ids/byId come from the same
        // registry snapshot, so the lookup cannot miss (same invariant as the
        // non-null layer id above).
        const layerInfo = byId.get(layerIdOf(r.key)!)!;
        entries[role].push({ kind: ORDER_KIND.LAYER, layer: layerInfo });
        continue;
      }
      // resolveView pushes a branch row and its branch face in the same walk
      // step, so a branch row always has its BranchRow.
      const branch = branchByKey.get(r.key)!;
      const members = branch.children
        .map(c => byId.get(layerIdOf(c)!))
        .filter((i): i is LayerRecord => i !== undefined);
      const byRole = new Map<LayerRole, LayerRecord[]>();
      for (const m of members) {
        let list = byRole.get(m.role);
        if (!list) {
          list = [];
          byRole.set(m.role, list);
        }
        list.push(m);
      }
      for (const role of ROLE_ORDER) {
        const m = byRole.get(role);
        if (!m || m.length === 0) continue;
        rows[role].push(r);
        entries[role].push({
          kind: branch.kind,
          key: panelFolderKey(branch.key),
          name: branch.name,
          depth: branch.depth,
          members: m,
        });
      }
      // An empty folder keeps its creation role and still renders in that role's
      // segment (the clean-up row is the only handle on it). Group entries always
      // have a member (the container layer), so this path is folder-only.
      if (members.length === 0) {
        const folderRole = doc.nodes[r.key]?.role;
        if (folderRole === undefined) continue;
        rows[folderRole].push(r);
        entries[folderRole].push({
          kind: branch.kind,
          key: panelFolderKey(branch.key),
          name: branch.name,
          depth: branch.depth,
          members: [],
        });
      }
    }
    for (const role of ROLE_ORDER) {
      for (const leaf of v.leaves) {
        const id = layerIdOf(leaf);
        if (id !== null && roleOf(id) === role) z.push(id);
      }
    }
    const view: OrderView = {
      rows,
      entries,
      z,
      resolved,
      folderView: projectFolderViewFrom(resolved, doc, byId),
      present,
      // Filled by refreshAggregates: the commit resolve has no visibility
      // predicate (intent lives in the control), so the table starts empty.
      aggregates: new Map(),
    };
    return freezeResolved(view);
  }
}

const resolveOrderView = (doc: OrderDoc, registry: readonly LayerRecord[]): OrderView =>
  new ViewParser(doc, registry).parse();

/** Refresh the View's role tables in place from one visibility predicate.
 *
 *  The View object identity is the panel's cache key, so a refresh must not
 *  fork it. resolve stays the only producer of the table; the caller only
 *  supplies the predicate and the moment (a panelVersion bump). */
const refreshAggregates = (
  view: OrderView,
  isVisible: (id: string) => boolean,
): OrderView => {
  view.aggregates = buildRoleAggregates(view, isVisible);
  return view;
};

/** Derive the folder-view mirror (FolderView) (folders + branch order + member assignment)
 *  from the doc. The doc is the single order source; this mirror is derived
 *  (setDerived) and never persisted. Groups are excluded — the folder domain
 *  (folderOf / display / rename) operates on folders only. */
const projectFolderViewFrom = (
  v: ResolvedView,
  doc: OrderDoc,
  byId: ReadonlyMap<string, LayerRecord>,
): FolderView => {
  // The mirror is the panel-facing view of the doc: folder keys are the bare
  // normalized name (the old array-model convention), never the doc's
  // \"folder:\"-namespaced identity. The controller prefixes on the way in.
  const bare = (key: string): string => folderBareOf(key);
  const folders: { key: string; name: string }[] = [];
  for (const branch of v.branches) {
    if (isFolderKind(branch.kind)) {
      folders.push({ key: bare(branch.key), name: branch.name });
    }
  }
  const order: Partial<Record<LayerRole, string[]>> = {};
  const members: Record<string, { role: LayerRole; folder: string }> = {};
  for (const id of byId.keys()) {
    const key = layerKeyOf(id);
    // Iterating the map's own keys: every value is defined.
    const layerInfo = byId.get(id)!;
    const node = doc.nodes[key];
    members[id] = { role: layerInfo.role, folder: bare(node?.parent ?? "") };
  }
  // A branch row belongs to the role(s) of its live members; an empty folder
  // keeps its creation role (see below). Layer rows join the role of their
  // layer. Only rows in the single root walk are emitted, in the row order —
  // a role's entry sequence is the projection of the same document the panel
  // reads.
  const blockRoles = new Map<string, LayerRole[]>();
  for (const branch of v.branches) {
    const roles = new Set<LayerRole>();
    for (const child of branch.children) {
      const id = layerIdOf(child);
      if (id !== null && byId.get(id)) roles.add(byId.get(id)!.role);
    }
    // An empty folder still owns its creation role (it renders in that role's
    // segment and is the only handle on the clean-up row).
    if (roles.size === 0 && ORDER_KIND_DESCRIPTOR[branch.kind].isRoleScoped) {
      // isRoleScoped is folder-only (descriptor table) and isOrderNode requires a
      // role on every folder node, so the creation role exists.
      roles.add(doc.nodes[branch.key]!.role!);
    }
    if (roles.size > 0) blockRoles.set(branch.key, [...roles]);
  }
  for (const role of ROLE_ORDER) {
    order[role] = [];
    for (const r of v.rows) {
      if (isLeafKind(r.kind)) {
        const id = layerIdOf(r.key)!;
        const parent = doc.nodes[r.key]?.parent;
        const isMember = parent !== null && parent !== undefined;
        if (!isMember && byId.get(id)?.role === role) order[role].push(r.key);
      } else {
        const roles = blockRoles.get(r.key);
        if (roles?.includes(role)) order[role].push(bare(r.key));
      }
    }
  }
  return { folders, order, members };
};

export type {
  ProjectedEntry,
  BranchRow,
  OrderRow,
  ParentView,
  ResolvedView,
  OrderView,
};

export { ROLE_ORDER, resolveOrderView, refreshAggregates };
