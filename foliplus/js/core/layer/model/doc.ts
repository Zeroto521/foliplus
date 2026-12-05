// core/layer/model/doc — the persisted layer-order document model.
// Transient home; no new logic here.
//
// A document is a sparse tree of nodes (layers, folders, groups) keyed by a stable
// node key. It is the single persisted order domain (layer_doc.order);
// default order, user moves, grouping and hiding are all projections of it. There is
// no version field and no migrator: an unknown or incomplete shape fails isOrderDoc
// and the caller falls back to the default document.
import { ROLE } from "../const.js";
import { type JsonValue, isExtensionMap, sanitizeExtensionMap } from "../extension.js";
import { type FilterRecord, sanitizeFilterRecord } from "./filterIntent.js";
import {
  NODE_KEY_PREFIX,
  ORDER_KIND,
  ORDER_KIND_DESCRIPTOR,
  type OrderKind,
} from "./kind.js";
import { rankAfter, rankStart } from "./order.js";
import { isNonEmptyString } from "./util.js";
import type { LayerRole } from "#core/layer/index.js";

/** One node of the order document. `name` is only set on folder/group nodes. */
interface OrderNode {
  kind: OrderKind;
  /** Parent node key; null means the role root level. */
  parent: string | null;
  /** Fractional sibling rank (lexicographic order within the same parent). */
  rank: string;
  /** Display name (folder/group only; a folder key is stable under rename). */
  name?: string;
  /** User-hidden (suppressed) layer marker; reversible. */
  hidden?: true;
  /** The role a folder branch belongs to. Required on folder nodes (an empty
   *  folder must still render in a role segment and do role-aware duplicate
   *  checks); forbidden on layer/group nodes, whose role is the registry's. */
  role?: LayerRole;
  /** Why this node sits at its current parent/rank. Uses the repo's source
   *  vocabulary: author = folium registration order, declared = a foliplus
   *  read-time declaration, intent = a user panel action. Optional: a legacy
   *  saved node without it is read as intent (never moved by a late declaration).
   *  Restoring the author's layout is not a value here — it is derived from
   *  the doc matching the declaration layout. */
  assignment?: PlacementSource;
}

const PLACEMENT_SOURCE = {
  AUTHOR: "author",
  DECLARED: "declared",
  INTENT: "intent",
} as const;

type PlacementSource = (typeof PLACEMENT_SOURCE)[keyof typeof PLACEMENT_SOURCE];

/** The persisted layer-order document. `filters` holds user filter intents
 *  by layer id and namespace; declarations and derived matches are not stored. */
interface OrderDoc {
  nodes: Record<string, OrderNode>;
  filters?: FilterRecord;
  /** Plugin-private state, keyed by reverse-domain plugin id. Core never
   *  interprets a value; one bad entry is dropped on load without losing the
   *  rest of the document (the only entry-level repair in this model). */
  extensions?: Record<string, JsonValue>;
}

/** Maximum persisted nesting depth: role → container → container → leaf.
 *  Data may be three levels deep (the third level is read-only in the UI);
 *  a deeper doc is clamped on load by `sanitizeOrderDoc`. The panel writer only
 *  produces role → layer or role → container → layer. */
const ORDER_MAX_DEPTH = 3;

const KINDS: readonly OrderKind[] = [
  ORDER_KIND.LAYER,
  ORDER_KIND.FOLDER,
  ORDER_KIND.GROUP,
];

/** An empty document (merge with defaults yields the default order). */
const emptyOrderDoc = (): OrderDoc => ({ nodes: {} });

/** The doc key of a folder branch: role-scoped so the same name can exist in
 *  both roles (the old array model was per-role; the doc keeps that by keying
 *  the role into the folder identity). */
const folderDocKey = (role: LayerRole, name: string): string =>
  `${NODE_KEY_PREFIX.FOLDER}${role}:${name}`;

/** The role encoded in a folder doc key, or null when the key is not a folder
 *  branch key (a layer key, a bare name, or a malformed folder key). */
const folderRoleOf = (key: string): LayerRole | null => {
  if (!key.startsWith(NODE_KEY_PREFIX.FOLDER)) return null;
  const rest = key.slice(NODE_KEY_PREFIX.FOLDER.length);
  const sep = rest.indexOf(":");
  if (sep < 0) return null;
  const role = rest.slice(0, sep);
  return role === ROLE.OVERLAY || role === ROLE.BASE ? role : null;
};

/** The bare panel-facing name encoded in a folder doc key (\"folder:overlay:roads\"
 *  → \"roads\"). Returns the input unchanged when it is not a folder doc key. */
const folderBareOf = (key: string): string => {
  const role = folderRoleOf(key);
  if (role === null) return key;
  return key.slice(NODE_KEY_PREFIX.FOLDER.length + role.length + 1);
};

/** The kind named by a node key prefix, or null for an unprefixed key. */
const keyKindOf = (key: string): OrderKind | null => {
  for (const [prefix, kind] of [
    [NODE_KEY_PREFIX.LAYER, ORDER_KIND.LAYER],
    [NODE_KEY_PREFIX.FOLDER, ORDER_KIND.FOLDER],
    [NODE_KEY_PREFIX.GROUP, ORDER_KIND.GROUP],
  ] as const) {
    if (key.startsWith(prefix)) return kind;
  }
  return null;
};

/** True when `value` is a syntactically valid node. */
const isOrderNode = (value: unknown): value is OrderNode => {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.kind !== "string" || !KINDS.includes(v.kind as OrderKind)) return false;
  if (v.parent !== null && typeof v.parent !== "string") return false;
  if (typeof v.rank !== "string" || v.rank.length === 0) return false;
  if (v.name !== undefined && typeof v.name !== "string") return false;
  if (v.hidden !== undefined && v.hidden !== true) return false;
  if (
    v.assignment !== undefined &&
    !Object.values(PLACEMENT_SOURCE).includes(v.assignment as PlacementSource)
  ) {
    return false;
  }
  const ROLE_VALUES: readonly string[] = [ROLE.OVERLAY, ROLE.BASE];
  if (v.kind === ORDER_KIND.FOLDER) {
    if (typeof v.role !== "string" || !ROLE_VALUES.includes(v.role)) return false;
  } else if (v.role !== undefined) {
    return false;
  }
  return true;
};

/** Depth of a node (root children = depth 1). Returns 0 for an unknown key. */
const orderDepth = (doc: OrderDoc, key: string): number => {
  let depth = 0;
  let cur: string | null = key;
  const seen = new Set<string>();
  while (cur !== null) {
    if (seen.has(cur)) return 0;
    seen.add(cur);
    const node: OrderNode | undefined = doc.nodes[cur];
    if (node === undefined) return 0;
    depth += 1;
    cur = node.parent;
  }
  return depth;
};

/** Strict structural predicate. False on kind/parent/cycle/depth violations; the
 *  caller drops the document wholesale and rebuilds the default. */
const isOrderDoc = (value: unknown): value is OrderDoc => {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.nodes !== "object" || v.nodes === null) return false;
  if (v.extensions !== undefined && !isExtensionMap(v.extensions)) return false;
  const nodes = v.nodes as Record<string, unknown>;
  const keys = Object.keys(nodes);
  if (keys.length === 0) return true;
  for (const k of keys) {
    if (!isNonEmptyString(k)) return false;
    if (!isOrderNode(nodes[k])) return false;
    if (keyKindOf(k) !== (nodes[k] as OrderNode).kind) return false;
  }
  for (const k of keys) {
    const node = nodes[k] as OrderNode;
    if (node.parent !== null && !(node.parent in nodes)) return false;
    if (node.parent !== null) {
      const parentKind = (nodes[node.parent] as OrderNode).kind;
      // A folder under a non-root parent is repairable (lifted to the root by
      // sanitize), not a whole-document structural failure. Every other kind
      // must be allowed by its parent's single canContain descriptor.
      if (node.kind !== ORDER_KIND.FOLDER) {
        if (!ORDER_KIND_DESCRIPTOR[parentKind].canContain.includes(node.kind)) {
          return false;
        }
      }
    }
    if (orderDepth({ nodes: nodes as Record<string, OrderNode> }, k) === 0) {
      return false;
    }
  }
  return true;
};

/** The deepest legal ancestor of `key`: a parent at depth MAX-1 (the leaf
 *  level is depth MAX, so only a depth-(MAX-1) parent may hold children). */
const deepestLegalAncestor = (doc: OrderDoc, key: string): string => {
  let cur: string | null = doc.nodes[key]?.parent ?? null;
  while (cur !== null && orderDepth(doc, cur) > ORDER_MAX_DEPTH - 1) {
    cur = doc.nodes[cur]?.parent ?? null;
  }
  return cur as string;
};

/** The rank after the last child of `parent` (rankFirst when it has none). */
const rankAfterLast = (doc: OrderDoc, parent: string): string => {
  // Start from the shared first rank instead of a null sentinel: the promoted
  // leaf's parent always has at least one child at promotion time, and this
  // keeps rankStart the only owner of the first-rank literal.
  let last = rankStart();
  for (const cn of Object.values(doc.nodes)) {
    if (cn.parent !== parent) continue;
    if (cn.rank > last) last = cn.rank;
  }
  return rankAfter(last);
};

/** Repair a document: clamp any node deeper than the depth cap by promoting its
 *  leaves to the nearest legal container (console.warn) and dropping the
 *  over-deep container itself; return null when the shape is structurally invalid
 *  (kind/parent/cycle) and the caller must fall back to the default document. */
const sanitizeOrderDoc = (value: unknown): OrderDoc | null => {
  // An unknown assignment provenance is repaired, not fatal: drop the field so
  // assignmentOf reads the legacy default (intent) and the rest of the saved
  // arrangement survives. isOrderDoc itself stays strict for direct callers.
  const raw = value as { nodes?: Record<string, unknown>; extensions?: unknown } | null;
  let normalized = value;
  if (
    raw !== null &&
    typeof raw === "object" &&
    raw.nodes &&
    typeof raw.nodes === "object"
  ) {
    const nodes: Record<string, unknown> = { ...raw.nodes };
    for (const [key, node] of Object.entries(nodes)) {
      if (node === null || typeof node !== "object") continue;
      const n = node as Record<string, unknown>;
      if (
        n.assignment !== undefined &&
        !Object.values(PLACEMENT_SOURCE).includes(n.assignment as PlacementSource)
      ) {
        const repaired = { ...n };
        delete repaired.assignment;
        nodes[key] = repaired;
      }
    }
    normalized = { ...raw, nodes };
  }
  if (!isOrderDoc(normalized)) return null;
  const doc: OrderDoc = { nodes: { ...normalized.nodes } };
  const filters = sanitizeFilterRecord(normalized.filters);
  if (filters !== undefined) doc.filters = filters;
  // Only this namespace is repaired entry by entry: a poisoned plugin slot is
  // dropped with a warning while every sibling and the whole order survive.
  const extensions = sanitizeExtensionMap(raw?.extensions, (message, ...args) =>
    console.warn(message, ...args),
  );
  if (extensions !== undefined) doc.extensions = extensions;
  const overDeep = Object.keys(doc.nodes)
    .filter(k => orderDepth(doc, k) > ORDER_MAX_DEPTH)
    .sort((a, b) => orderDepth(doc, b) - orderDepth(doc, a));
  if (overDeep.length > 0) {
    console.warn(
      `[layer-order] clamped ${overDeep.length} node(s) deeper than ${ORDER_MAX_DEPTH} (leaves promoted to the nearest legal container)`,
    );
    for (const k of overDeep) {
      const node = doc.nodes[k];
      if (node === undefined) continue;
      const legalParent = deepestLegalAncestor(doc, k);
      if (node.kind === ORDER_KIND.LAYER) {
        // A leaf past the cap: reparent to the deepest legal container.
        doc.nodes[k] = {
          ...node,
          parent: legalParent,
          rank: rankAfterLast(doc, legalParent),
        };
      } else {
        // A container past the cap: its leaves were already promoted when they
        // were processed (they are always deeper than the container, so the
        // depth-sorted loop reaches them first); the container is now empty.
        delete doc.nodes[k];
      }
    }
  }
  return doc;
};

/** Read a node's placement source. A missing field is a saved record written
 *  before provenance existed: the conservative reading is intent, so a late
 *  declaration cannot re-parent a layout the user may have placed. */
const assignmentOf = (node: OrderNode): PlacementSource =>
  node.assignment ?? PLACEMENT_SOURCE.INTENT;

export type { OrderKind, OrderNode, OrderDoc };

export {
  assignmentOf,
  PLACEMENT_SOURCE,
  ORDER_MAX_DEPTH,
  emptyOrderDoc,
  folderDocKey,
  folderBareOf,
  orderDepth,
  isOrderDoc,
  sanitizeOrderDoc,
};
