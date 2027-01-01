// core/layer/command/operation — the single write entry to the order document.
//
// Every mutation is a pure `doc -> doc` function: no code splices the registry or
// rewrites a mirror to change order. The engine knows only node keys and ranks; the
// document builders here (default + view) build keys from declarations and wire
// the resulting document into persist + resolve + normalizeGroups.
import { ORDER_KIND_DESCRIPTOR, isBranchKind, isFolderKind } from "../model/kind.js";
import { rankBetween, rankFirst } from "../model/order.js";
import type { OrderDoc, OrderKind } from "../model/type.js";
import { buildChildIndex, childrenOf } from "../resolve/tree.js";
import type { LayerRole } from "../role.js";
import { clamp } from "#platform/math.js";

/** A rank strictly inside a gap, guarded against equal neighbours (the rank
 *  tie-break is declaration index then id, so a new node joins a tied group at
 *  its end rather than forcing a renumber). */
const rankInGap = (prev: string | null, next: string | null): string => {
  if (prev === null) return rankBetween(null, next);
  if (next === null) return rankBetween(prev, null);
  if (prev === next) return next;
  return rankBetween(prev, next);
};

const clone = (doc: OrderDoc): OrderDoc => ({ nodes: { ...doc.nodes } });

/** Mark a layer deleted (tombstone: true) — the reversible delete marker. */
const suppress = (doc: OrderDoc, key: string): OrderDoc => {
  const node = doc.nodes[key];
  if (node === undefined || isBranchKind(node.kind)) return doc;
  const next = clone(doc);
  next.nodes[key] = { ...node, tombstone: true };
  return next;
};

/** Restore a deleted layer (remove the tombstone marker). */
const restore = (doc: OrderDoc, key: string): OrderDoc => {
  const node = doc.nodes[key];
  if (node === undefined || isBranchKind(node.kind)) return doc;
  const next = clone(doc);
  if (node.tombstone) {
    const n = { ...node };
    delete n.tombstone;
    next.nodes[key] = n;
  }
  return next;
};

/** Move a layer node into a container (folder/group); index defaults to the end. */
const moveInto = (
  doc: OrderDoc,
  key: string,
  containerKey: string,
  index?: number,
): OrderDoc => {
  const node = doc.nodes[key];
  const container = doc.nodes[containerKey];
  if (node === undefined || container === undefined || isBranchKind(node.kind)) {
    return doc;
  }
  if (!isBranchKind(container.kind)) return doc;
  const siblings = childrenOf(doc, containerKey).filter(s => s !== key);
  const i = index === undefined ? siblings.length : clamp(index, 0, siblings.length);
  const prev = i > 0 ? doc.nodes[siblings[i - 1]].rank : null;
  const next = i < siblings.length ? doc.nodes[siblings[i]].rank : null;
  const rank = rankInGap(prev, next);
  const out = clone(doc);
  out.nodes[key] = { ...node, parent: containerKey, rank };
  return out;
};

/** Move any node (layer, folder, group) to an absolute index within a parent
 *  (null = root). A container move carries its whole subtree.
 *
 *  `knownSiblings` lets a caller that already read the target parent's children
 *  hand them over instead of scanning the node map a second time for the same
 *  parent; the filter and the clamp still run here, so the two paths cannot
 *  drift. */
const moveNodeToIndex = (
  doc: OrderDoc,
  key: string,
  containerKey: string | null,
  index: number,
  knownSiblings?: readonly string[],
): OrderDoc => {
  const node = doc.nodes[key];
  if (node === undefined) return doc;
  if (containerKey !== null && doc.nodes[containerKey] === undefined) return doc;
  const siblings = (knownSiblings ?? childrenOf(doc, containerKey)).filter(
    s => s !== key,
  );
  const i = clamp(index, 0, siblings.length);
  const prev = i > 0 ? doc.nodes[siblings[i - 1]].rank : null;
  const next = i < siblings.length ? doc.nodes[siblings[i]].rank : null;
  const rank = rankInGap(prev, next);
  const out = clone(doc);
  out.nodes[key] = { ...node, parent: containerKey, rank };
  return out;
};

/** Move a layer node to an absolute index within a parent (null = root). */
const moveToIndex = (
  doc: OrderDoc,
  key: string,
  containerKey: string | null,
  index: number,
): OrderDoc => {
  const node = doc.nodes[key];
  if (node === undefined || isBranchKind(node.kind)) return doc;
  return moveNodeToIndex(doc, key, containerKey, index);
};

/** Step any node (layer, folder, group) one position within its own parent's
 *  sibling order. A container step carries its whole subtree. `delta` is +1
 *  (toward the end) or -1 (toward the start). Returns the unchanged doc when
 *  the node is unknown or already at the requested boundary. */
const stepNode = (doc: OrderDoc, nodeKey: string, delta: number): OrderDoc => {
  const node = doc.nodes[nodeKey];
  if (node === undefined) return doc;
  const siblings = childrenOf(doc, node.parent);
  const index = siblings.indexOf(nodeKey);
  if (index < 0) return doc;
  const target = index + delta;
  if (target < 0 || target >= siblings.length) return doc;
  // The siblings just read are the ones the move would scan again: hand them
  // over so one step costs one scan of the node map, not two.
  return moveNodeToIndex(doc, nodeKey, node.parent, target, siblings);
};

/** Create a folder/group branch at the end of the root level (default position). */
const createBranch = (
  doc: OrderDoc,
  kind: OrderKind,
  key: string,
  name: string,
  role?: LayerRole,
): OrderDoc => {
  if (!isBranchKind(kind)) return doc;
  if (doc.nodes[key] !== undefined) return doc;
  // isRoleScoped branches own a role (their members'); groups derive it from the
  // container layer, so they never store one. The descriptor owns the split.
  if (ORDER_KIND_DESCRIPTOR[kind].validate({ kind, name, role }) !== null) {
    return doc;
  }
  const siblings = childrenOf(doc, null);
  const prev =
    siblings.length > 0 ? doc.nodes[siblings[siblings.length - 1]].rank : null;
  const rank = siblings.length === 0 ? rankFirst() : rankInGap(prev, null);
  const next = clone(doc);
  next.nodes[key] = { kind, parent: null, rank, name, ...(role ? { role } : {}) };
  return next;
};

/** Rename a folder/group branch (key stays stable). PRESERVES members — only the
 *  branch node's name changes. DIFFERS from deleteEmptyBranch: rename keeps the
 *  subtree intact. */
const renameBranch = (doc: OrderDoc, key: string, name: string): OrderDoc => {
  const node = doc.nodes[key];
  if (node === undefined || !isBranchKind(node.kind) || node.name === name) {
    return doc;
  }
  const next = clone(doc);
  next.nodes[key] = { ...node, name };
  return next;
};

/** Move a folder/group branch within the root order (before/after `targetKey`).
 *  The branch node keeps its parent (root) — only the rank changes. A key or
 *  target the doc does not list, or a target that is the branch's own member,
 *  is a no-op (a drag that outlived a rename/delete cannot corrupt the order). */
const moveBranch = (
  doc: OrderDoc,
  key: string,
  targetKey: string,
  after: boolean,
): OrderDoc => {
  const node = doc.nodes[key];
  const target = doc.nodes[targetKey];
  if (node === undefined || target === undefined) return doc;
  if (!isBranchKind(node.kind)) return doc;
  if (key === targetKey) return doc;
  const siblings = childrenOf(doc, null).filter(s => s !== key);
  const tIdx = siblings.indexOf(targetKey);
  if (tIdx < 0) return doc;
  const prev = after
    ? tIdx + 1 < siblings.length
      ? doc.nodes[siblings[tIdx + 1]].rank
      : null
    : tIdx > 0
      ? doc.nodes[siblings[tIdx - 1]].rank
      : null;
  const nextR = after
    ? target.rank
    : tIdx + 1 < siblings.length
      ? doc.nodes[siblings[tIdx + 1]].rank
      : null;
  const rank = rankBetween(prev, nextR);
  const out = clone(doc);
  out.nodes[key] = { ...node, rank };
  return out;
};

/** Delete a folder/group branch: promote every member to root (in the branch's
 *  slot) and remove the branch. Members keep their relative order. */
const deleteBranch = (doc: OrderDoc, key: string): OrderDoc => {
  const node = doc.nodes[key];
  if (node === undefined) return doc;
  // Two parents asked of one snapshot: build the shared child index once and
  // answer both lookups from it. The index sorts with the same `byRank`
  // `childrenOf` uses (production order: declaration index cached per doc),
  // so the buckets are identical by construction; measured on that path it
  // beats two whole-map scans at document scale (see impl report).
  const childIndex = buildChildIndex(doc);
  const siblings = childIndex.get(null) ?? [];
  const fIdx = siblings.indexOf(key);
  const prevRoot = fIdx > 0 ? doc.nodes[siblings[fIdx - 1]].rank : null;
  const nextRoot =
    fIdx >= 0 && fIdx + 1 < siblings.length ? doc.nodes[siblings[fIdx + 1]].rank : null;
  const members = childIndex.get(key) ?? [];
  const out = clone(doc);
  delete out.nodes[key];
  let boundary = prevRoot;
  for (const m of members) {
    const rank = rankBetween(boundary, nextRoot);
    out.nodes[m] = { ...out.nodes[m], parent: null, rank };
    boundary = rank;
  }
  return out;
};

/** Remove every EMPTY folder key from one role in one operation. Returns the
 *  doc with the empty folder nodes removed (the unchanged doc when nothing is
 *  empty — the caller reports 0 removed). */
const pruneEmptyFolders = (doc: OrderDoc, role: LayerRole): OrderDoc => {
  // One clean asks about every candidate folder. `childrenOf` per folder scanned
  // the whole node map once per folder (O(folders x nodes) for one click); the
  // index answers all of them from the one snapshot it was built from.
  const childIndex = buildChildIndex(doc);
  const docKeys = Object.keys(doc.nodes).filter(
    k =>
      isFolderKind(doc.nodes[k].kind) &&
      doc.nodes[k].role === role &&
      childIndex.get(k) === undefined,
  );
  if (docKeys.length === 0) return doc;
  const out = clone(doc);
  for (const k of docKeys) delete out.nodes[k];
  return out;
};

/** Delete one node from the doc (the persisted order slot). Returns the doc
 *  without the node; the unchanged doc when the key is absent. */
const deleteNode = (doc: OrderDoc, key: string): OrderDoc => {
  if (doc.nodes[key] === undefined) return doc;
  const out = clone(doc);
  delete out.nodes[key];
  return out;
};

export {
  suppress,
  restore,
  moveInto,
  moveToIndex,
  stepNode,
  createBranch,
  renameBranch,
  moveBranch,
  deleteBranch,
  pruneEmptyFolders,
  deleteNode,
};
