// core/layer/resolve/tree — pure kind-generic projection of the order document.
//
// The resolver knows no LayerRole and no LayerInfo: it walks the document tree
// (layers, folders, groups are all "nodes") and produces rows, leaf keys, and
// branches. The view adapter (core/layer/resolve/view) maps node keys to LayerInfo and
// partitions rows by role. The z ladder is a DFS leaf flatten of the whole
// subtree: containers own no pane and no z slot, a subtree only prices its
// leaves by DFS position, and a tombstoned leaf keeps its slot while leaving
// the visible row list. Group/folder rows are panel grouping, not a z authority.
import { ORDER_MAX_DEPTH, orderDepth } from "../model/doc.js";
import { ORDER_KIND_DESCRIPTOR, isBranchKind } from "../model/kind.js";
import type { BranchKind, OrderDoc, OrderKind } from "../model/type.js";

/** A branch row: a folder or group header with its subtree leaves. */
interface BranchRow {
  readonly kind: BranchKind;
  readonly key: string;
  readonly name: string;
  readonly depth: number;
  /** Subtree leaf keys in DFS order (nested groups included). */
  readonly children: readonly string[];
}

/** One panel row: a branch header or a leaf (layer) row. */
interface OrderRow {
  readonly kind: OrderKind;
  readonly key: string;
  /** 1-based nesting depth (root children = 1). */
  readonly depth: number;
  /** Structural parent key; null for a root-level row. */
  readonly parentKey: string | null;
  /** Ancestor keys, outermost first; excludes the row itself. */
  readonly ancestorStems: readonly string[];
  /** Last sibling under the same parent (structural, not visual). */
  readonly isLastSibling: boolean;
  readonly name?: string;
  /** The derived "not shown" face of this row: a tombstoned node projects
   *  `hidden` here through its kind's `projectRow` (the persisted fact is
   *  `OrderNode.tombstone`, not a second doc marker). */
  readonly hidden?: boolean;
}

/** A resolved role view: rows (panel order), leaves (z ladder), branches. */
interface ResolvedView {
  readonly rows: OrderRow[];
  /** Leaf ids in DFS order — the flat z ladder. */
  readonly leaves: string[];
  readonly branches: BranchRow[];
}

/** The role-independent view of one parent (root when parent is null). */
interface ParentView {
  /** Child node keys in document order (rank, tie declaration index, tie id). */
  readonly children: string[];
}

/** The declaration-order index of every node key (doc insertion order), cached
 *  per document object: the compare runs O(N log N) times, so an O(N) indexOf
 *  per comparison is the sort's dominant cost.
 *
 *  Contract: the cache key is the doc object's identity, so this rests on
 *  the OrderDoc immutability convention - every command builds a NEW doc
 *  object, and no code mutates a doc in place. Mutating one doc object
 *  after a resolve would serve the stale index to later compares on that
 *  same object (a fresh doc object always re-derives). The view
 *  immutability suite (resolve/view.immutability.test.ts, V5) pins the
 *  reachable half: a new doc object with a different insertion order
 *  resolves in its own order (a constant-index mutant goes red there:
 *  with equal ranks the tie-break must follow insertion order per doc,
 *  which a fixed a=0,b=1 index cannot satisfy for both orders). */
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
const byRank = (
  doc: OrderDoc,
  a: string,
  b: string,
  order: readonly string[],
): number => {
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

/** The declaration order the resolver itself uses: the walk asks for a parent's
 *  children without an explicit order, so `byRank` falls back to the document's
 *  insertion index. One shared empty array keeps the sort allocation-free. */
const DOC_DECLARATION_ORDER: readonly string[] = Object.freeze([]);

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

/** Every parent's ordered children, derived from one document snapshot.
 *
 *  `childrenOf` scans the whole node map on every call, so a caller that needs
 *  several parents' children (the resolve walk used to ask once per parent and
 *  once more per branch through `subtreeLeaves`, and the order commands ask for
 *  one parent per candidate folder) pays one scan each time - that scan, not the
 *  sort, is what made those paths cost O(N x parents). The index is derived from
 *  one snapshot and never cached across documents: a command hands in a new
 *  snapshot each time, so a cache would only hold the dead one. It sorts with
 *  the same `byRank` `childrenOf` uses, so its order is identical by
 *  construction rather than by sample - one answer to "a parent's children",
 *  two cost profiles (one scan for one parent, one index for several). */
type ChildIndex = ReadonlyMap<string | null, readonly string[]>;

/** The bucket every leaf parent shares: the walk only reads it. */
const NO_CHILDREN: readonly string[] = Object.freeze([]);

/** Build the index for one snapshot. The resolve builds it once per projection;
 *  a command builds it only when it asks about more than one parent (see the
 *  `childrenOf` note above - one parent is cheaper as a single scan). */
const buildChildIndex = (doc: OrderDoc): ChildIndex => {
  const byParent = new Map<string | null, string[]>();
  for (const key of Object.keys(doc.nodes)) {
    const parent = doc.nodes[key].parent;
    const bucket = byParent.get(parent);
    if (bucket === undefined) byParent.set(parent, [key]);
    else bucket.push(key);
  }
  for (const bucket of byParent.values()) {
    bucket.sort((a, b) => byRank(doc, a, b, DOC_DECLARATION_ORDER));
  }
  return byParent;
};

/** Whether a node key is present in the registry (present set of leaf ids). */
type Present = (key: string) => boolean;

/** All leaf (layer) keys in the subtree rooted at `key` (DFS preorder), read
 *  through the parent index so a branch costs its own children, not a scan. */
const subtreeLeaves = (doc: OrderDoc, key: string, index: ChildIndex): string[] => {
  const node = doc.nodes[key];
  if (node === undefined) return [];
  if (!isBranchKind(node.kind)) return [key];
  const out: string[] = [];
  for (const child of index.get(key) ?? NO_CHILDREN) {
    out.push(...subtreeLeaves(doc, child, index));
  }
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
  // One index for this projection: every parent query below is a map read
  // instead of a fresh scan of `doc.nodes`.
  const childIndex = buildChildIndex(doc);
  const walk = (parent: string | null, depth: number): void => {
    const siblings = childIndex.get(parent) ?? NO_CHILDREN;
    for (let index = 0; index < siblings.length; index += 1) {
      const child = siblings[index];
      if (orderDepth(doc, child) > ORDER_MAX_DEPTH) continue;
      const node = doc.nodes[child];
      const parentKey = parent;
      const ancestorStems = ancestorStemsOf(doc, child);
      const isLastSibling = index === siblings.length - 1;
      const descriptor = ORDER_KIND_DESCRIPTOR[node.kind];
      // An unchecked doc may carry a kind the table does not know: it projects
      // no row and no branch, exactly as before the face wiring.
      if (descriptor === undefined) continue;
      if (isBranchKind(node.kind)) {
        const blockLeaves = subtreeLeaves(doc, child, childIndex).filter(
          k => orderDepth(doc, k) <= ORDER_MAX_DEPTH,
        );
        // A branch kind always projects a branch face: canContain > 0 is the
        // descriptor's own branch predicate (pinned by order-vocabulary).
        const face = descriptor.projectBranch(node, blockLeaves)!;
        rows.push({
          kind: node.kind,
          key: child,
          depth,
          parentKey,
          ancestorStems,
          isLastSibling,
          ...descriptor.projectRow(node),
        });
        branches.push({ kind: node.kind, key: child, depth, ...face });
        walk(child, depth + 1);
      } else if (present(child)) {
        rows.push({
          kind: node.kind,
          key: child,
          depth,
          parentKey,
          ancestorStems,
          isLastSibling,
          ...descriptor.projectRow(node),
        });
        leaves.push(child);
      }
    }
  };
  walk(null, 1);
  return { rows, leaves, branches };
};

export type { BranchRow, OrderRow, ResolvedView, ParentView, Present };

export { buildChildIndex, childrenOf, resolveView };
