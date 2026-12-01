// core/layer/command/present — late declaration reconcile for the order document.
//
// Two independent axes, never one union:
//  - placement source (author | declared | intent) answers WHY a node sits at
//    its parent/rank. Persisted on the node, optional for legacy records.
//  - reconcile state (hidden | role-changed | no-op | present) answers WHAT a
//    present input found. Derived per call, never stored.
// A declaration seeds placement once; it never re-parents an intent-placed node.
import { folderKeyOf, layerKeyOf } from "../model/default.js";
import {
  type OrderDoc,
  type OrderNode,
  PLACEMENT_SOURCE,
  assignmentOf,
  folderDocKey,
} from "../model/doc.js";
import { NODE_KEY_PREFIX, ORDER_KIND } from "../model/kind.js";
import { rankAfter, rankStart } from "../model/order.js";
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

/** Classify a late-present input. Returns BOTH axes: the source that owns the
 *  current placement and the derived reconcile state. A role change is detected
 *  from the registry role passed in, never silently ignored. */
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

/** Reconcile one declaration into the order document. Same-reference no-op
 *  for an intent-placed node, a hidden tombstone, a role change, or an already
 *  matching folder. A missing node materialises its declared folder (at the
 *  role tail) and takes the declared slot. Pure doc → doc: apply owns effects. */
const presentDeclared = (
  doc: OrderDoc,
  id: string,
  role: LayerRole,
  folder: string | null,
  registryRole: LayerRole | null = null,
): OrderDoc => {
  const key = layerKeyOf(id);
  const { state, folderKey: fKey } = reconcileOf(doc, id, role, folder, registryRole);
  const existing = doc.nodes[key];
  if (existing !== undefined) {
    if (state !== "present" || fKey === null || doc.nodes[fKey] === undefined) {
      return doc;
    }
    return {
      nodes: {
        ...doc.nodes,
        [key]: {
          ...existing,
          parent: fKey,
          assignment: PLACEMENT_SOURCE.DECLARED,
        },
      },
    };
  }
  const out: OrderDoc = { nodes: { ...doc.nodes } };
  if (fKey === null) {
    const siblings = childrenOf(doc, null);
    const prev =
      siblings.length > 0 ? doc.nodes[siblings[siblings.length - 1]].rank : null;
    const rank = prev === null ? rankStart() : rankAfter(prev);
    out.nodes[key] = {
      kind: ORDER_KIND.LAYER,
      parent: null,
      rank,
      assignment: PLACEMENT_SOURCE.DECLARED,
    };
    return out;
  }
  // fKey !== null implies folder is a non-empty string (see reconcileOf).
  if (out.nodes[fKey] === undefined) {
    const roots = childrenOf(doc, null);
    const prev = roots.length > 0 ? doc.nodes[roots[roots.length - 1]].rank : null;
    const rank = prev === null ? rankStart() : rankAfter(prev);
    out.nodes[fKey] = {
      kind: ORDER_KIND.FOLDER,
      parent: null,
      rank,
      name: folder!,
      role,
      assignment: PLACEMENT_SOURCE.DECLARED,
    };
  }
  const members = childrenOf(out, fKey);
  const prev = members.length > 0 ? out.nodes[members[members.length - 1]].rank : null;
  const rank = prev === null ? rankStart() : rankAfter(prev);
  out.nodes[key] = {
    kind: ORDER_KIND.LAYER,
    parent: fKey,
    rank,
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
