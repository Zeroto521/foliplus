// core/layer/runtime/walkLeaf — the single source of truth for layer-tree recursion.
//
// Every walk in the codebase (PaneManager.pinTree, capability probes, style
// bag walks, focus/label bounds collection, exclusive-interaction suspension, ...)
// used to follow the same pattern: check `eachLayer`, recurse, fall back to
// the layer registry. This file owns that pattern so no module reimplements
// it. The public surface is seven small functions:
//
//   childrenOf(node, maxDepth=1) — descendants to a depth, pre-order
//   countChildLayers(node, maxDepth=1) — how many descendants (default: direct)
//   walkLeaf(layer, fn)   — visit every leaf, no short-circuit
//   walkTree(layer, fn)     — visit every node (containers + leaves)
//   findLeaf(layer, pred)   — short-circuit, first leaf for which pred
//                             returns a value
//   findNode(layer, pred)   — short-circuit, first NODE (container or leaf)
//   someLeaf(layer, pred)   — short-circuit existential
//
// Depth guard (`RECURSION.LAYER_DEPTH`) is applied uniformly so a malformed
// or hostile layer graph cannot recurse to the stack. Children come from
// `eachLayer` when present (Leaflet containers); the layer registry is a
// fallback for window globals and ad-hoc wrappers.
//
// Node-level vs leaf-level matters: the leaf functions skip containers, so a
// value carried on a container's own options (a folium `foliplus={...}`
// declaration) is invisible to them. `findNode` is `findLeaf`'s
// container-level counterpart — the only node-level short-circuit here.
import * as CONST from "../const.js";
import { internalLayers, isGroupLike } from "#core/leafletAdapter.js";

type UnknownLayer = L.Layer | unknown;

type TreeNode = Parameters<typeof isGroupLike>[0];

const DEFAULT_MAX_DEPTH = CONST.RECURSION.LAYER_DEPTH;

/** A hostile node can throw on an `eachLayer` read, and a walk is a query,
 *  not a write: it must never die for that. Catch the read so a throwing node
 *  simply reads as "no child registry" instead of aborting the caller. */
const isGroupNode = (node: UnknownLayer): boolean => {
  try {
    return (
      node != null && typeof (node as { eachLayer?: unknown }).eachLayer === "function"
    );
  } catch {
    return false;
  }
};

const safeGroupLike = (node: TreeNode): boolean => {
  try {
    return isGroupLike(node);
  } catch {
    return false;
  }
};

/** One node's DIRECT children. `eachLayer` wins (Leaflet containers); the
 *  layer registry is a fallback for window globals and ad-hoc wrappers. The
 *  read is a query: a hostile getter or callback contributes no children
 *  instead of aborting the walk. */
const directChildren = (node: UnknownLayer): L.Layer[] => {
  try {
    if (isGroupNode(node)) {
      const out: L.Layer[] = [];
      (node as L.LayerGroup).eachLayer(c => out.push(c));
      return out;
    }
    const reg = internalLayers(node as { _layers?: Record<string, L.Layer> });
    return reg ? Object.values(reg) : [];
  } catch {
    return [];
  }
};

const normaliseDepth = (maxDepth: number): number => {
  // A positive non-finite request means "as deep as allowed" — clamp it to the
  // cap, not to zero. Negative infinity / NaN read no children.
  if (!Number.isFinite(maxDepth)) {
    return maxDepth > 0 ? DEFAULT_MAX_DEPTH : 0;
  }
  return Math.max(0, Math.min(DEFAULT_MAX_DEPTH, Math.floor(maxDepth)));
};

/** A node's descendants up to `maxDepth` generations, in pre-order.
 *
 *  maxDepth=1 (the default) returns exactly the direct children — the row's
 *  "how many sub-layers" unit. A caller planning a group expansion can ask for
 *  2 to also include grandchildren. Requests are clamped to
 *  RECURSION.LAYER_DEPTH, so a hostile value cannot blow the stack. The
 *  recursion tracks only the current ancestor path (WeakSet, added on entry and
 *  removed on exit): a cyclic child registry terminates, while a legitimate
 *  repeated child under two different parents is still reported twice. */
const childrenOf = (node: UnknownLayer, maxDepth = 1): L.Layer[] => {
  const limit = normaliseDepth(maxDepth);
  if (limit === 0 || node == null) return [];
  const out: L.Layer[] = [];
  const ancestors = new WeakSet<object>();
  const collect = (current: UnknownLayer, depth: number): void => {
    const kids = directChildren(current);
    if (kids.length === 0) return;
    const isObject = typeof current === "object" && current !== null;
    if (isObject) ancestors.add(current as object);
    try {
      for (const kid of kids) {
        out.push(kid);
        if (
          depth < limit &&
          typeof kid === "object" &&
          kid !== null &&
          !ancestors.has(kid as object)
        ) {
          collect(kid, depth + 1);
        }
      }
    } finally {
      if (isObject) ancestors.delete(current as object);
    }
  };
  collect(node, 1);
  return out;
};

/** How many descendants a node holds within `maxDepth` generations.
 *
 *  The default 1 is deliberately shallow: the row's "how many sub-layers"
 *  figure is the container's own unit, not a deep feature census. A group
 *  holding two groups reads 2, not the leaves buried inside them — that
 *  count belongs to those children. `childrenOf` never throws, so a hostile
 *  getter costs one caught read and nothing more. */
const countChildLayers = (layer: UnknownLayer, maxDepth = 1): number =>
  layer ? childrenOf(layer, maxDepth).length : 0;

/** Exhaustive walk over every leaf. A node that declares a child registry
 *  (even when empty) is never visited as a leaf. */
const walkLeaf = (
  layer: UnknownLayer,
  fn: (leaf: L.Layer) => void,
  depth = 0,
  maxDepth = DEFAULT_MAX_DEPTH,
): void => {
  if (!layer || depth > maxDepth) return;
  if (safeGroupLike(layer as TreeNode)) {
    for (const kid of childrenOf(layer)) walkLeaf(kid, fn, depth + 1, maxDepth);
    return;
  }
  fn(layer as L.Layer);
};

/** Visit every node (containers + leaves). `pinTree` uses this because its
 *  pane write touches every node in the tree — the container's own pane is
 *  technically ignored by Leaflet for its children, but writing it keeps the
 *  tree introspectable outside the walk. */
const walkTree = (
  layer: UnknownLayer,
  fn: (node: L.Layer) => void,
  depth = 0,
  maxDepth = DEFAULT_MAX_DEPTH,
): void => {
  if (!layer || depth > maxDepth) return;
  fn(layer as L.Layer);
  if (safeGroupLike(layer as TreeNode)) {
    for (const kid of childrenOf(layer)) walkTree(kid, fn, depth + 1, maxDepth);
  }
};

/** Short-circuit: return the first leaf for which `pred` produces a value
 *  (i.e. anything other than `undefined`). Used for "first carrier" and
 *  similar find-one queries. */
const findLeaf = <T>(
  layer: UnknownLayer,
  pred: (leaf: L.Layer) => T | undefined,
  depth = 0,
  maxDepth = DEFAULT_MAX_DEPTH,
): T | undefined => {
  if (!layer || depth > maxDepth) return undefined;
  if (safeGroupLike(layer as TreeNode)) {
    for (const kid of childrenOf(layer)) {
      const r = findLeaf<T>(kid, pred, depth + 1, maxDepth);
      if (r !== undefined) return r;
    }
    return undefined;
  }
  return pred(layer as L.Layer);
};

/** Short-circuit over every node, root first: containers and leaves alike.
 *  `findLeaf` skips containers, so a value carried on a container's own
 *  options is reachable only here. */
const findNode = <T>(
  layer: UnknownLayer,
  pred: (node: L.Layer) => T | undefined,
  depth = 0,
  maxDepth = DEFAULT_MAX_DEPTH,
): T | undefined => {
  if (!layer || depth > maxDepth) return undefined;
  const own = pred(layer as L.Layer);
  if (own !== undefined) return own;
  if (safeGroupLike(layer as TreeNode)) {
    for (const kid of childrenOf(layer)) {
      const r = findNode<T>(kid, pred, depth + 1, maxDepth);
      if (r !== undefined) return r;
    }
  }
  return undefined;
};

/** Short-circuit existential: `true` when any leaf satisfies `pred`. */
const someLeaf = (
  layer: UnknownLayer,
  pred: (leaf: L.Layer) => boolean,
  depth = 0,
  maxDepth = DEFAULT_MAX_DEPTH,
): boolean => {
  if (!layer || depth > maxDepth) return false;
  if (safeGroupLike(layer as TreeNode)) {
    for (const kid of childrenOf(layer)) {
      if (someLeaf(kid, pred, depth + 1, maxDepth)) return true;
    }
    return false;
  }
  return pred(layer as L.Layer);
};

export {
  childrenOf,
  countChildLayers,
  findLeaf,
  findNode,
  isGroupNode,
  someLeaf,
  walkLeaf,
  walkTree,
};
