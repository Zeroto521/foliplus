// core/layer/model/doc — the persisted layer-order document model.
// Transient home; no new logic here.
//
// A document is a sparse tree of nodes (layers, folders, groups) keyed by a stable
// node key. It is the single persisted order domain (layer_doc.order);
// default order, user moves, grouping and hiding are all projections of it. There is
// no version field and no migrator: an unknown or incomplete shape fails isOrderDoc
// and the caller falls back to the default document.
import { ROLE } from "../const.js";
import type { LayerRole } from "../role.js";
import { normalizeFolderName } from "./folderName.js";
import {
  NODE_KEY_PREFIX,
  ORDER_KIND,
  ORDER_KINDS,
  ORDER_KIND_DESCRIPTOR,
  type OrderKind,
  isBranchKind,
  isFolderKind,
  isLeafKind,
  kindOfKey,
} from "./kind.js";
import { rankAfter, rankStart } from "./order.js";
import { isNonEmptyString } from "./util.js";
import { createLogger } from "#platform/log.js";

/** Module diagnostics prefix for every message this module logs. */
const log = createLogger("OrderDoc");

/** One node of the order document. `name` is only set on folder/group nodes. */
interface OrderNode {
  kind: OrderKind;
  /** Parent node key; null means the role root level. */
  parent: string | null;
  /** Fractional sibling rank (lexicographic order within the same parent). */
  rank: string;
  /** Display name (folder/group only; a folder key is stable under rename). */
  name?: string;
  /** The user-deleted layer marker (tombstone); reversible by clearing it. */
  tombstone?: true;
  /** The role a folder branch belongs to. Required on folder nodes (an empty
   *  folder must still render in a role segment and do role-aware duplicate
   *  checks); forbidden on layer/group nodes, whose role is the registry's. */
  role?: LayerRole;
  /** Why this node sits at its current parent/rank. Two sources: declared =
   *  a foliplus read-time declaration, intent = a user panel action. Optional:
   *  a legacy saved node without it is read as intent (never moved by a late
   *  declaration), and an unrecognized value is dropped by `sanitizeOrderDoc`
   *  and read as intent too. Restoring the original layout is not a value here —
   *  it is derived from the doc matching the declaration layout. */
  assignment?: PlacementSource;
}

const PLACEMENT_SOURCE = {
  DECLARED: "declared",
  INTENT: "intent",
} as const;

type PlacementSource = (typeof PLACEMENT_SOURCE)[keyof typeof PLACEMENT_SOURCE];

/** The persisted layer-order document: layout nodes only. User filter intent
 *  lives in the layer record (layers[id].filter), never here. */
interface OrderDoc {
  nodes: Record<string, OrderNode>;
}

/** Maximum persisted nesting depth: role → container → container → leaf.
 *  Data may be three levels deep (the third level is read-only in the UI);
 *  a deeper doc is clamped on load by `sanitizeOrderDoc`. The panel writer only
 *  produces role → layer or role → container → layer. */
const ORDER_MAX_DEPTH = 3;

/** The doc key of a folder branch: role-scoped so the same name can exist in
 *  both roles (the old array model was per-role; the doc keeps that by keying
 *  the role into the folder identity).
 *
 *  This is the constructor for a NEW folder, never a lookup: a rename keeps
 *  the key and rewrites only the display name, so a stored folder's key may no
 *  longer spell its name. Resolve an existing folder with folderKeyByName /
 *  folderKeyOfRef. */
const folderDocKey = (role: LayerRole, name: string): string =>
  `${NODE_KEY_PREFIX.FOLDER}${role}:${name}`;

/** The role encoded in a folder doc key, or null when the key is not a folder
 *  branch key (a layer key, a bare name, or a malformed folder key). */
const folderRoleOf = (key: string): LayerRole | null => {
  if (kindOfKey(key) !== ORDER_KIND.FOLDER) return null;
  const rest = key.slice(NODE_KEY_PREFIX.FOLDER.length);
  const sep = rest.indexOf(":");
  if (sep < 0) return null;
  const role = rest.slice(0, sep);
  return role === ROLE.OVERLAY || role === ROLE.BASE ? role : null;
};

/** The bare key encoded in a folder doc key (\"folder:overlay:roads\" → \"roads\").
 *  The bare key is the folder's stable identity: a rename rewrites only the
 *  display name, so it need not spell the name. Returns the input unchanged
 *  when it is not a folder doc key. */
const folderBareOf = (key: string): string => {
  const role = folderRoleOf(key);
  if (role === null) return key;
  return key.slice(NODE_KEY_PREFIX.FOLDER.length + role.length + 1);
};

/** The key of the folder branch currently DISPLAYING `name` in `role`, or
 *  null when no branch does.
 *
 *  The doc key is the folder's identity and a rename rewrites only the display
 *  name, so "the folder called X" cannot be answered by deriving a key from X.
 *  The model allows several branches to display the same name (a folium
 *  declaration cannot promise uniqueness, and a saved doc may predate the
 *  rule); the answer stays total and deterministic: the canonical key wins,
 *  otherwise the smallest key. Rank and object order never decide it, and two
 *  branches are never merged.
 */
const folderKeyByName = (
  doc: OrderDoc,
  role: LayerRole,
  name: string,
): string | null => {
  const target = normalizeFolderName(name);
  const matches = Object.keys(doc.nodes).filter(key => {
    const node = doc.nodes[key];
    return (
      isFolderKind(node.kind) &&
      node.role === role &&
      normalizeFolderName(node.name ?? "") === target
    );
  });
  if (matches.length === 0) return null;
  const canonical = folderDocKey(role, target);
  return matches.includes(canonical) ? canonical : matches.sort()[0];
};

/** Resolve a panel reference to a folder doc key. `ref` is either a stored key
 *  (what the panel hands back) or a display name: a stored key wins when it
 *  exists, because a key is an identity and is never reinterpreted as a name.
 *
 *  The direct shortcut below is deliberately key-first: a display-name ref that
 *  happens to equal ANOTHER branch's canonical key resolves to that branch, not
 *  to the branch displaying the name. That ambiguity is intended (a key is an
 *  identity), and it is why a caller holding a name must not assume it reaches
 *  the branch that shows it. */
const folderKeyOfRef = (doc: OrderDoc, role: LayerRole, ref: string): string | null => {
  if (ref.startsWith(NODE_KEY_PREFIX.FOLDER)) {
    return doc.nodes[ref] !== undefined ? ref : null;
  }
  const direct = folderDocKey(role, ref);
  if (doc.nodes[direct] !== undefined) return direct;
  return folderKeyByName(doc, role, ref);
};

/** The doc key a NEW folder takes: the canonical key when free, otherwise the
 *  first free deterministic suffix (name#2, name#3, ...). A renamed folder
 *  keeps its old key, so the canonical spelling can already belong to a
 *  different display name; the suffix keeps creation possible without merging
 *  two folders. Terminates: the doc holds finitely many keys. */
const freeFolderDocKey = (doc: OrderDoc, role: LayerRole, name: string): string => {
  const base = folderDocKey(role, name);
  let candidate = base;
  let n = 2;
  while (doc.nodes[candidate] !== undefined) {
    candidate = `${base}#${n}`;
    n += 1;
  }
  return candidate;
};

/** The kind named by a node key prefix, or null for an unprefixed key. */
const keyKindOf = (key: string): OrderKind | null => kindOfKey(key);

/** True when `value` is a syntactically valid node. */
const isOrderNode = (value: unknown): value is OrderNode => {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.kind !== "string" || !ORDER_KINDS.includes(v.kind as OrderKind)) {
    return false;
  }
  if (v.parent !== null && typeof v.parent !== "string") return false;
  if (typeof v.rank !== "string" || v.rank.length === 0) return false;
  if (v.name !== undefined && typeof v.name !== "string") return false;
  if (v.tombstone !== undefined && v.tombstone !== true) return false;
  // Only a layer is tombstoned: the marker is a layer's reversible delete and
  // suppress/restore ignore branch kinds, so a folder or group carrying it is
  // a malformed node.
  if (isBranchKind(v.kind as OrderKind) && v.tombstone !== undefined) return false;
  if (
    v.assignment !== undefined &&
    !Object.values(PLACEMENT_SOURCE).includes(v.assignment as PlacementSource)
  ) {
    return false;
  }
  const ROLE_VALUES: readonly string[] = [ROLE.OVERLAY, ROLE.BASE];
  if (isFolderKind(v.kind as OrderKind)) {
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
    // Own keys only: Object.prototype members (constructor, __proto__,
    // toString) are not nodes, and the descriptor lookup below would throw on
    // the undefined kind they answer. A corrupt record must be rejected, not
    // crash the load that was supposed to fall back to the default document.
    if (node.parent !== null && !Object.hasOwn(nodes, node.parent)) return false;
    if (node.parent !== null) {
      const parentKind = (nodes[node.parent] as OrderNode).kind;
      // A folder under a non-root parent is repairable (lifted to the root by
      // sanitize), not a whole-document structural failure. Every other kind
      // must be allowed by its parent's single canContain descriptor.
      if (!isFolderKind(node.kind)) {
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

/** Construct a node from only its known fields. A saved record may carry an
 *  unknown key (a future shape, a corrupt write); the sanitizer rebuilds every
 *  node through this constructor so a foreign key never survives a load and is
 *  written back on the next persist. */
const cleanOrderNode = (node: Record<string, unknown>): OrderNode => {
  const clean: OrderNode = {
    kind: node.kind as OrderKind,
    parent: node.parent as string | null,
    rank: node.rank as string,
  };
  if (node.name !== undefined) clean.name = node.name as string;
  if (node.tombstone !== undefined) clean.tombstone = node.tombstone as true;
  if (node.role !== undefined) clean.role = node.role as LayerRole;
  if (node.assignment !== undefined) {
    clean.assignment = node.assignment as PlacementSource;
  }
  return clean;
};

/** Repair a document: clamp any node deeper than the depth cap by promoting its
 *  leaves to the nearest legal container (console.warn) and dropping the
 *  over-deep container itself; return null when the shape is structurally invalid
 *  (kind/parent/cycle) and the caller must fall back to the default document. */
const sanitizeOrderDoc = (value: unknown): OrderDoc | null => {
  // An unknown assignment provenance is repaired, not fatal: drop the field so
  // assignmentOf reads the legacy default (intent) and the rest of the saved
  // arrangement survives. isOrderDoc itself stays strict for direct callers.
  const raw = value as { nodes?: Record<string, unknown> } | null;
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
      const repaired = cleanOrderNode(node as Record<string, unknown>);
      if (
        repaired.assignment !== undefined &&
        !Object.values(PLACEMENT_SOURCE).includes(repaired.assignment)
      ) {
        delete repaired.assignment;
      }
      nodes[key] = repaired;
    }
    normalized = { ...raw, nodes };
  }
  if (!isOrderDoc(normalized)) return null;
  const doc: OrderDoc = { nodes: { ...normalized.nodes } };
  const overDeep = Object.keys(doc.nodes)
    .filter(k => orderDepth(doc, k) > ORDER_MAX_DEPTH)
    .sort((a, b) => orderDepth(doc, b) - orderDepth(doc, a));
  if (overDeep.length > 0) {
    log.warn(
      `clamped ${overDeep.length} node(s) deeper than ${ORDER_MAX_DEPTH} (leaves promoted to the nearest legal container)`,
    );
    for (const k of overDeep) {
      const node = doc.nodes[k];
      if (node === undefined) continue;
      const legalParent = deepestLegalAncestor(doc, k);
      if (isLeafKind(node.kind)) {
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
  folderDocKey,
  folderBareOf,
  folderKeyByName,
  folderKeyOfRef,
  freeFolderDocKey,
  orderDepth,
  isOrderDoc,
  sanitizeOrderDoc,
};
