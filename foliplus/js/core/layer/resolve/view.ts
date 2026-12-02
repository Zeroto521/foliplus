// core/layer/resolve/view — adapt the generic resolution to the panel/registry.
//
// The engine (core/layer/resolve/tree) knows only node keys; here the leaf key
// "layer:<id>" is resolved to a LayerInfo and rows/entries are partitioned by role.
// `z` is the DFS leaf flatten of a role (branch does not change z semantics).
import { ROLE } from "../const.js";
import { layerKeyOf } from "../model/default.js";
import { type OrderDoc, type OrderKind, folderBareOf } from "../model/doc.js";
import { NODE_KEY_PREFIX, ORDER_KIND } from "../model/kind.js";
import type { LayerInfo } from "../model/layer.js";
import type { LayerRole } from "../role.js";
import type { FolderView } from "./folderView.js";
import {
  type BranchRow,
  type OrderRow,
  type ParentView,
  type Present,
  type ResolvedView,
  childrenOf,
  resolveView,
} from "./tree.js";

/** The panel-facing folder key: the doc key without the \"folder:\" prefix. A
 *  folder's stable identity is the doc key; the panel and drag anchors use the
 *  normalized folder name (the old array-model convention), so a rename never
 *  re-keys the row. */
const panelFolderKey = (key: string): string => folderBareOf(key);

const layerIdOf = (key: string): string | null =>
  key.startsWith(NODE_KEY_PREFIX.LAYER)
    ? key.slice(NODE_KEY_PREFIX.LAYER.length)
    : null;

/** The role that owns a layer (its LayerInfo.role); unknown ids are not present. */
type RoleOf = (id: string) => LayerRole | null;

/** One projected entry (a folder/group branch with its live members, or a root layer row).
 *
 *  `members` is DERIVED from the engine BranchRow.children leaf order (present-
 *  filtered, then looked up to LayerInfo) — never a separate registry sort, so
 *  rows and z stay the same source (design note: one single source). */
type ProjectedEntry =
  | {
      kind: Exclude<OrderKind, typeof ORDER_KIND.LAYER>;
      key: string;
      name: string;
      depth: number;
      members: LayerInfo[];
    }
  | { kind: typeof ORDER_KIND.LAYER; layer: LayerInfo };

/** Re-export the engine projection types so the adapter contract is one import. */

/** The roles in the fixed panel/z order: overlay first, then base. */
const ROLE_ORDER: readonly LayerRole[] = [ROLE.OVERLAY, ROLE.BASE];

/** Build the present predicate: a layer id is present when its LayerInfo exists. */
const presentOf = (registry: readonly LayerInfo[]): Present => {
  const ids = new Set(registry.map(info => info.id));
  return (key: string) => {
    const id = layerIdOf(key);
    return id !== null && ids.has(id);
  };
};

/** The typed rows for one role (panel order), in DFS order. The role header
 *  is a UI concern rendered separately; a branch row appears in a role when any
 *  of its subtree leaves belongs to that role. */
const projectRows = (v: ResolvedView, roleOf: RoleOf, role: LayerRole): OrderRow[] => {
  const rows: OrderRow[] = [];
  const leafRole = new Map<string, LayerRole>();
  for (const r of v.rows) {
    const id = layerIdOf(r.key);
    if (id !== null) {
      const roleOfLeaf = roleOf(id);
      if (roleOfLeaf !== null) leafRole.set(r.key, roleOfLeaf);
    }
  }
  for (const r of v.rows) {
    if (r.kind === ORDER_KIND.LAYER) {
      if (leafRole.get(r.key) === role) rows.push(r);
      continue;
    }
    const branch = v.branches.find(b => b.key === r.key);
    const any = branch?.children.some(c => leafRole.get(c) === role) ?? false;
    if (any) rows.push(r);
  }
  return rows;
};

/** The z ladder for one role: leaf ids in DFS order (overlays before base). */
const projectZ = (v: ResolvedView, roleOf: RoleOf, role: LayerRole): string[] => {
  return v.leaves
    .filter(key => {
      const id = layerIdOf(key);
      return id !== null && roleOf(id) === role;
    })
    .map(key => layerIdOf(key) as string);
};

/** The display entries for one role (panel row sequence) with live members. */
const projectBlocks = (
  v: ResolvedView,
  registry: readonly LayerInfo[],
  role: LayerRole,
  byId: ReadonlyMap<string, LayerInfo> = new Map(registry.map(info => [info.id, info])),
): ProjectedEntry[] => {
  const roleOf: RoleOf = id => byId.get(id)?.role ?? null;
  const out: ProjectedEntry[] = [];
  for (const r of v.rows) {
    if (r.kind === ORDER_KIND.LAYER) {
      const id = layerIdOf(r.key);
      if (id !== null && roleOf(id) === role) {
        const info = byId.get(id);
        if (info) out.push({ kind: ORDER_KIND.LAYER, layer: info });
      }
      continue;
    }
    const branch = v.branches.find(b => b.key === r.key);
    if (!branch) continue;
    const members = branch.children
      .map(c => byId.get(layerIdOf(c) as string))
      .filter((i): i is LayerInfo => i?.role === role);
    if (members.length === 0) continue;
    out.push({
      kind: branch.kind,
      key: panelFolderKey(branch.key),
      name: branch.name,
      depth: branch.depth,
      members,
    });
  }
  return out;
};

/** Convenience: the engine view for one role (rows + leaves + branches raw). */
/** @internal compatibility identity: pass the already-resolved view. */
const projectView = (v: ResolvedView): ResolvedView => v;

/** The single controller-facing projection: one resolve, three derived views.
 *
 *  `rows` is typed per role (OrderRow[]); `entries` carries BranchRow.kind/depth
 *  with live LayerInfo `members`; `z` is the flat role ladder (overlays before
 *  base) that feeds registry.normalizeGroups. All three come from ONE resolveView
 *  call, so rows and z can never disagree (design note: one single source). */
interface OrderView {
  rows: Record<LayerRole, OrderRow[]>;
  entries: Record<LayerRole, ProjectedEntry[]>;
  z: string[];
  /** The one engine resolution every other field is derived from. */
  resolved: ResolvedView;
  /** Folder mirror derived from the same resolution, not a second one. */
  folderView: FolderView;
  /** Presence predicate derived once from the registry by this resolve. Every
   *  reader (rows/z/entries/folder mirror) uses this one projection; no caller
   *  injects a second, possibly divergent presence set. */
  present: Present;
}

const resolveOrderView = (doc: OrderDoc, registry: readonly LayerInfo[]): OrderView => {
  // ONE registry walk for the id map and ONE for presence. Every downstream
  // projection shares these two structures instead of rebuilding its own.
  const byId = new Map(registry.map(info => [info.id, info]));
  const present = presentOf(registry);
  const roleOf: RoleOf = id => byId.get(id)?.role ?? null;
  const resolved = resolveView(doc, present);
  const v = resolved;
  const rows: Record<LayerRole, OrderRow[]> = { overlay: [], base: [] };
  const entries: Record<LayerRole, ProjectedEntry[]> = { overlay: [], base: [] };
  const z: string[] = [];
  const leafRole = new Map<string, LayerRole>();
  for (const r of v.rows) {
    const id = layerIdOf(r.key);
    if (id !== null) {
      const role = roleOf(id);
      if (role !== null) leafRole.set(r.key, role);
    }
  }
  for (const r of v.rows) {
    if (r.kind === ORDER_KIND.LAYER) {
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
      const info = byId.get(layerIdOf(r.key) as string);
      if (info) entries[role].push({ kind: ORDER_KIND.LAYER, layer: info });
      continue;
    }
    const branch = v.branches.find(b => b.key === r.key);
    if (!branch) continue;
    const members = branch.children
      .map(c => byId.get(layerIdOf(c) as string))
      .filter((i): i is LayerInfo => i !== undefined);
    const byRole = new Map<LayerRole, LayerInfo[]>();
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
  return {
    rows,
    entries,
    z,
    resolved,
    folderView: projectFolderViewFrom(resolved, doc, byId),
    present,
  };
};

/** The ordered child keys of one parent (root when null) — engine childrenOf. */
const childrenOfView = (
  doc: OrderDoc,
  parent: string | null,
  order: string[] = [],
): ParentView => ({ children: childrenOf(doc, parent, order) });

/** Derive the folder-view mirror (FolderView) (folders + branch order + member assignment)
 *  from the doc. The doc is the single order source; this mirror is derived
 *  (setDerived) and never persisted. Groups are excluded — the folder domain
 *  (folderOf / display / rename) operates on folders only. */
const projectFolderViewFrom = (
  v: ResolvedView,
  doc: OrderDoc,
  byId: ReadonlyMap<string, LayerInfo>,
): FolderView => {
  // The mirror is the panel-facing view of the doc: folder keys are the bare
  // normalized name (the old array-model convention), never the doc's
  // \"folder:\"-namespaced identity. The controller prefixes on the way in.
  const bare = (key: string): string => folderBareOf(key);
  const folders: { key: string; name: string }[] = [];
  for (const branch of v.branches) {
    if (branch.kind === ORDER_KIND.FOLDER) {
      folders.push({ key: bare(branch.key), name: branch.name });
    }
  }
  const order: Partial<Record<LayerRole, string[]>> = {};
  const members: Record<string, { role: LayerRole; folder: string }> = {};
  for (const id of byId.keys()) {
    const key = layerKeyOf(id);
    const info = byId.get(id);
    if (!info) continue;
    const node = doc.nodes[key];
    members[id] = { role: info.role, folder: bare(node?.parent ?? "") };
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
    if (roles.size === 0 && branch.kind === ORDER_KIND.FOLDER) {
      const r = doc.nodes[branch.key]?.role;
      if (r !== undefined) roles.add(r);
    }
    if (roles.size > 0) blockRoles.set(branch.key, [...roles]);
  }
  for (const role of ROLE_ORDER) {
    order[role] = [];
    for (const r of v.rows) {
      if (r.kind === ORDER_KIND.LAYER) {
        const id = r.key.slice(NODE_KEY_PREFIX.LAYER.length);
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

/** @internal compatibility wrapper. Delete once every caller reads the
 *  facade's folderView field (no production caller remains after this change;
 *  tests keep the public spelling under review). */
const projectFolderViewOf = (
  doc: OrderDoc,
  present: Present,
  registry: readonly LayerInfo[],
): FolderView => {
  // Compatibility spelling: derive the same two shared structures once, then
  // hand them to the folder mirror — no second resolve, no extra registry walk.
  const byId = new Map(registry.map(info => [info.id, info]));
  return projectFolderViewFrom(resolveView(doc, present), doc, byId);
};

export type {
  RoleOf,
  ProjectedEntry,
  BranchRow,
  OrderRow,
  ParentView,
  ResolvedView,
  OrderView,
};

export {
  ROLE_ORDER,
  presentOf,
  projectRows,
  projectZ,
  projectBlocks,
  projectView,
  resolveOrderView,
  childrenOfView,
  projectFolderViewOf,
};
