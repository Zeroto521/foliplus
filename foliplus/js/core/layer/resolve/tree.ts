// core/layer/resolve/tree — pure kind-generic projection of the order document.
//
// The resolver knows no LayerRole and no LayerInfo: it walks the document tree
// (layers, folders, groups are all "nodes") and produces rows, leaf keys, and
// branches. The view adapter (core/layer/resolve/view) maps node keys to LayerInfo and
// partitions rows by role. The z ladder is a DFS leaf flatten of the whole
// subtree: containers own no pane and no z slot, a subtree only prices its
// leaves by DFS position, and a hidden leaf keeps its slot while leaving the
// visible row list. Group/folder rows are panel grouping, not a z authority.
import { ORDER_MAX_DEPTH, type OrderDoc, orderDepth } from "../model/doc.js";
import { ORDER_KIND, type OrderKind } from "../model/kind.js";

/** A branch row: a folder or group header with its subtree leaves. */
interface BranchRow {
  kind: Exclude<OrderKind, typeof ORDER_KIND.LAYER>;
  key: string;
  name: string;
  depth: number;
  /** Subtree leaf keys in DFS order (nested groups included). */
  children: string[];
}

/** One panel row: a branch header or a leaf (layer) row. */
interface OrderRow {
  kind: OrderKind;
  key: string;
  /** 1-based nesting depth (root children = 1). */
  depth: number;
  /** Structural parent key; null for a root-level row. */
  parentKey: string | null;
  /** Ancestor keys, outermost first; excludes the row itself. */
  ancestorStems: readonly string[];
  /** Last sibling under the same parent (structural, not visual). */
  isLastSibling: boolean;
  name?: string;
  hidden?: boolean;
}

/** A resolved role view: rows (panel order), leaves (z ladder), branches. */
interface ResolvedView {
  rows: OrderRow[];
  /** Leaf ids in DFS order — the flat z ladder. */
  leaves: string[];
  branches: BranchRow[];
}

/** The role-independent view of one parent (root when parent is null). */
interface ParentView {
  /** Child node keys in document order (rank, tie declaration index, tie id). */
  children: string[];
}

/** The declaration-order index of every node key (doc insertion order), cached
 *  per document object: the compare runs O(N log N) times, so an O(N) indexOf
 *  per comparison is the sort's dominant cost. */
const declIndexCache = new WeakMap<OrderDoc, Map<string, number>>();
const declIndex = (doc: OrderDoc): Map<string, number> => {
  const cached = declIndexCache.get(doc);
  if (cached !== undefined) return cached;
  const index = new Map<string, number>();
  Object.keys(doc.nodes).forEach((key, i) => index.set(key, i));
  declIndexCache.set(doc, index);
  return index;
};

/** Sibling rank order: rank lexicographic, tie by declaration index then key. */
const byRank = (doc: OrderDoc, a: string, b: string, order: string[]): number => {
  // Declaration index: the caller may pass an explicit declaration order; else
  // the doc node insertion order (defaultDoc builds nodes in declaration order).
  const na = doc.nodes[a];
  const nb = doc.nodes[b];
  if (na.rank !== nb.rank) return na.rank < nb.rank ? -1 : 1;
  const ia = order.length > 0 ? order.indexOf(a) : (declIndex(doc).get(a) ?? 0);
  const ib = order.length > 0 ? order.indexOf(b) : (declIndex(doc).get(b) ?? 0);
  if (ia !== ib) return ia < ib ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
};

/** The ordered children of a parent (root children when parent is null). */
const childrenOf = (
  doc: OrderDoc,
  parent: string | null,
  order: string[] = [],
): string[] => {
  const out: string[] = [];
  for (const key of Object.keys(doc.nodes)) {
    if (doc.nodes[key].parent === parent) out.push(key);
  }
  out.sort((a, b) => byRank(doc, a, b, order));
  return out;
};

/** Whether a node key is present in the registry (present set of leaf ids). */
type Present = (key: string) => boolean;

/** All leaf (layer) keys in the subtree rooted at `key` (DFS preorder). */
const subtreeLeaves = (doc: OrderDoc, key: string): string[] => {
  const node = doc.nodes[key];
  if (node === undefined) return [];
  if (node.kind === ORDER_KIND.LAYER) return [key];
  const out: string[] = [];
  for (const child of childrenOf(doc, key)) {
    out.push(...subtreeLeaves(doc, child));
  }
  return out;
};

/** DFS over the whole document: leaf keys in order, present leaves only. */
const leafKeysOf = (doc: OrderDoc, present: Present): string[] => {
  const out: string[] = [];
  const walk = (parent: string | null): void => {
    for (const child of childrenOf(doc, parent)) {
      const node = doc.nodes[child];
      if (node.kind === ORDER_KIND.LAYER) {
        if (present(child)) out.push(child);
      } else {
        walk(child);
      }
    }
  };
  walk(null);
  return out;
};

/** The ancestor keys of `key`, outermost first; cycle-safe for unchecked docs. */
const ancestorStemsOf = (doc: OrderDoc, key: string): string[] => {
  const out: string[] = [];
  const seen = new Set<string>();
  let cur = doc.nodes[key]?.parent ?? null;
  while (cur !== null && !seen.has(cur)) {
    seen.add(cur);
    out.unshift(cur);
    cur = doc.nodes[cur]?.parent ?? null;
  }
  return out;
};

/** Project the document into rows + leaves + branches for one role partition. */
const resolveView = (doc: OrderDoc, present: Present): ResolvedView => {
  const rows: OrderRow[] = [];
  const leaves: string[] = [];
  const branches: BranchRow[] = [];
  const walk = (parent: string | null, depth: number): void => {
    const siblings = childrenOf(doc, parent);
    for (let index = 0; index < siblings.length; index += 1) {
      const child = siblings[index];
      if (orderDepth(doc, child) > ORDER_MAX_DEPTH) continue;
      const node = doc.nodes[child];
      const parentKey = parent;
      const ancestorStems = ancestorStemsOf(doc, child);
      const isLastSibling = index === siblings.length - 1;
      if (node.kind === ORDER_KIND.LAYER) {
        if (present(child)) {
          rows.push({
            kind: ORDER_KIND.LAYER,
            key: child,
            depth,
            parentKey,
            ancestorStems,
            isLastSibling,
            hidden: node.hidden,
          });
          leaves.push(child);
        }
      } else {
        const blockLeaves = subtreeLeaves(doc, child).filter(
          k => orderDepth(doc, k) <= ORDER_MAX_DEPTH,
        );
        rows.push({
          kind: node.kind as Exclude<OrderKind, typeof ORDER_KIND.LAYER>,
          key: child,
          depth,
          parentKey,
          ancestorStems,
          isLastSibling,
          name: node.name,
        });
        branches.push({
          kind: node.kind as Exclude<OrderKind, typeof ORDER_KIND.LAYER>,
          key: child,
          name: node.name ?? "",
          depth,
          children: blockLeaves,
        });
        walk(child, depth + 1);
      }
    }
  };
  walk(null, 1);
  return { rows, leaves, branches };
};

export type { BranchRow, OrderRow, ResolvedView, ParentView, Present };

export { childrenOf, subtreeLeaves, leafKeysOf, resolveView };
