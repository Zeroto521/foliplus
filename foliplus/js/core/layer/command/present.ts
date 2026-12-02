// core/layer/command/present — late declaration reconcile for the order document.
//
// The placement source (author | declared | intent) is persisted on the node
// (optional for legacy records); the reconcile state is derived per call and
// never stored. A declaration seeds placement once; it never re-parents an
// intent-placed node. This command is the ONE writer of a declared slot — both
// initial layout and late registrations call it instead of hand-ranking.
import { folderKeyOf, layerKeyOf } from "../model/default.js";
import {
  type OrderDoc,
  type OrderNode,
  PLACEMENT_SOURCE,
  assignmentOf,
  folderDocKey,
} from "../model/doc.js";
import { NODE_KEY_PREFIX, ORDER_KIND } from "../model/kind.js";
import { rankBetween, rankStart } from "../model/order.js";
import { childrenOf } from "../resolve/tree.js";
import type { LayerRole } from "#core/layer/index.js";

type ReconcileState = "hidden" | "role-changed" | "no-op" | "present";

/** One comparison point for the intent priority: a placement the user owns is
 *  authoritative against a later declaration. Both the present path and the
 *  late-registration path ask this, not their own string literal. */
const isIntentPlacement = (node: OrderNode): boolean =>
  assignmentOf(node) === PLACEMENT_SOURCE.INTENT;

/** The role a layer node belongs to. A folder key encodes its role; a layer
 *  node's role comes from the current registry declarations supplied by the
 *  controller (the pure doc has no role on layer nodes by design). */
const declaredRoleOf = (
  doc: OrderDoc,
  key: string,
  registryRole: LayerRole | null,
): LayerRole | null => {
  const node = doc.nodes[key];
  if (node === undefined) return null;
  if (node.kind === ORDER_KIND.LAYER) return registryRole;
  const folderKey = key.startsWith(NODE_KEY_PREFIX.FOLDER)
    ? key
    : `${NODE_KEY_PREFIX.FOLDER}${node.role ?? ""}:${node.name ?? ""}`;
  const folder = doc.nodes[folderKey];
  if (folder?.kind === ORDER_KIND.FOLDER) return folder.role ?? null;
  return node.role ?? null;
};

/** Classify a declared input: hidden / role-changed / no-op / present. A role
 *  change is detected from the registry role passed in, never silently ignored. */
const reconcileOf = (
  doc: OrderDoc,
  id: string,
  role: LayerRole,
  folder: string | null,
  registryRole: LayerRole | null,
): { state: ReconcileState; folderKey: string | null } => {
  const key = layerKeyOf(id);
  const node = doc.nodes[key];
  const fKey =
    folder === null || folder === "" ? null : folderDocKey(role, folderKeyOf(folder));
  if (node === undefined) {
    return { state: "present", folderKey: fKey };
  }
  if (node.hidden) {
    return { state: "hidden", folderKey: fKey };
  }
  const currentRole = declaredRoleOf(doc, key, registryRole);
  if (currentRole !== null && currentRole !== role) {
    return { state: "role-changed", folderKey: fKey };
  }
  if (isIntentPlacement(node) || node.parent === fKey) {
    return { state: "no-op", folderKey: fKey };
  }
  return { state: "present", folderKey: fKey };
};

/** One folder node at its first member's position: tail for bottom
 *  inserts, head for top. Shared by the new-node and saved-slot paths. */
const declaredFolderNode = (
  doc: OrderDoc,
  fKey: string,
  role: LayerRole,
  folder: string | null,
  base: "top" | "bottom",
): OrderNode => {
  const roots = childrenOf(doc, null).filter(s => s !== fKey);
  const prev =
    base === "bottom" && roots.length > 0
      ? doc.nodes[roots[roots.length - 1]].rank
      : null;
  const next = base === "top" && roots.length > 0 ? doc.nodes[roots[0]].rank : null;
  return {
    kind: ORDER_KIND.FOLDER,
    parent: null,
    rank: prev === null && next === null ? rankStart() : rankBetween(prev, next),
    name: folder!,
    role,
    assignment: PLACEMENT_SOURCE.DECLARED,
  };
};

/** Reconcile one declaration into the order document. Same-reference no-op
 *  for an intent-placed node, a hidden tombstone, a role change, or an already
 *  matching folder. A missing node materialises its declared folder at the
 *  first member position and takes the top/bottom of the target slot.
 *  Deliberate behaviour change for a late top insert: the materialised folder
 *  sits at the head (rank before the first root), not the tail as the old
 *  the old wrapper did. Bottom inserts and defaultDoc (which still appends
 *  by declaration index via rankAfter) are unchanged.
 *  Pure doc → doc: apply owns the side effects. */
type PresentDeclaredOptions = {
  /** The registry role of a layer node; the pure doc stores no role on it. */
  registryRole?: LayerRole | null;
  /** Which edge of the target slot a late declaration takes. */
  base?: "top" | "bottom";
};

const presentDeclared = (
  doc: OrderDoc,
  id: string,
  role: LayerRole,
  folder: string | null,
  { registryRole = null, base = "bottom" }: PresentDeclaredOptions = {},
): OrderDoc => {
  const key = layerKeyOf(id);
  const { state, folderKey: fKey } = reconcileOf(doc, id, role, folder, registryRole);
  const existing = doc.nodes[key];
  const out: OrderDoc = { nodes: { ...doc.nodes } };
  if (existing !== undefined) {
    // A hidden tombstone, a role change, an intent-placed node and an already
    // matched folder are all no-ops — a late declaration never overrides them.
    if (state !== "present" || fKey === null) return doc;
    // A node already inside a folder owns that placement: only a flat/root
    // slot may be re-seeded into a declared folder by a late declaration.
    if (existing.parent !== null) return doc;
    // A saved slot may put a late layer at root with no folder node yet. The
    // folder is materialised here (at the first member's position) so the
    // declaration wins over the flat seed without a second writer.
    out.nodes[fKey] ??= declaredFolderNode(out, fKey, role, folder, base);
    out.nodes[key] = {
      ...existing,
      parent: fKey,
      assignment: PLACEMENT_SOURCE.DECLARED,
    };
    return out;
  }
  // One insertion rule for the whole command: top inserts before the first
  // sibling, bottom after the last; a fractional rank keeps both sides stable.
  const insertRank = (parent: string | null): string => {
    const siblings = childrenOf(out, parent).filter(s => s !== key);
    const prev =
      base === "bottom" && siblings.length > 0
        ? out.nodes[siblings[siblings.length - 1]].rank
        : null;
    const next =
      base === "top" && siblings.length > 0 ? out.nodes[siblings[0]].rank : null;
    return prev === null && next === null ? rankStart() : rankBetween(prev, next);
  };
  if (fKey === null) {
    out.nodes[key] = {
      kind: ORDER_KIND.LAYER,
      parent: null,
      rank: insertRank(null),
      assignment: PLACEMENT_SOURCE.DECLARED,
    };
    return out;
  }
  // fKey !== null implies folder is a non-empty string (see reconcileOf).
  out.nodes[fKey] ??= declaredFolderNode(out, fKey, role, folder, base);
  out.nodes[key] = {
    kind: ORDER_KIND.LAYER,
    parent: fKey,
    rank: insertRank(fKey),
    assignment: PLACEMENT_SOURCE.DECLARED,
  };
  return out;
};

/** Stamp a user-placed node as intent. A user move command changes parent
 *  and/or rank; anything it touched becomes authoritative against a later
 *  declaration. Pure doc → doc: the commit funnel is the only caller, so a
 *  registration (declared) or a reset can never be mistaken for a move. */
const markIntentPlacement = (next: OrderDoc, current: OrderDoc): OrderDoc => {
  const nodes: OrderDoc["nodes"] = { ...next.nodes };
  let changed = false;
  for (const [key, node] of Object.entries(nodes)) {
    const prev = current.nodes[key];
    // New nodes are created by their own command (registration/reset are
    // force-applied, folder creation owns its provenance). Only an existing
    // node whose placement actually moved is a user placement.
    if (
      prev !== undefined &&
      (prev.parent !== node.parent || prev.rank !== node.rank)
    ) {
      nodes[key] = { ...node, assignment: PLACEMENT_SOURCE.INTENT };
      changed = true;
    }
  }
  return changed ? { nodes } : next;
};

export type { ReconcileState };
export {
  declaredRoleOf,
  isIntentPlacement,
  markIntentPlacement,
  presentDeclared,
  reconcileOf,
};
