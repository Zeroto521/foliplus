// core/layer/command/present — late declaration reconcile for the order document.
//
// The placement source (declared | intent) is persisted on the node
// (optional for legacy records); the reconcile state is derived per call and
// never stored. A declaration seeds placement once; it never re-parents an
// intent-placed node. This command is the ONE writer of a declared slot — both
// initial layout and late registrations call it instead of hand-ranking.
import { folderKeyOf, layerKeyOf } from "../model/default.js";
import {
  PLACEMENT_SOURCE,
  assignmentOf,
  folderDocKey,
  folderKeyByName,
} from "../model/doc.js";
import { ORDER_KIND, isLeafKind } from "../model/kind.js";
import { rankBetween, rankStart } from "../model/order.js";
import type { OrderDoc, OrderNode } from "../model/type.js";
import { childrenOf } from "../resolve/tree.js";
import type { LayerRole } from "../role.js";
import { PRESENCE_KIND, presenceStateOf } from "./presenceState.js";

/** Which edge of the target slot a late declaration takes. The table is the
 *  only source of the strings: the union indexes it and every construction /
 *  compare uses its members. */
const PRESENT_BASE = {
  TOP: "top",
  BOTTOM: "bottom",
} as const;

type PresentBase = (typeof PRESENT_BASE)[keyof typeof PRESENT_BASE];

/** The outcome of reconciling one declaration against the order document. */
const RECONCILE_STATE = {
  TOMBSTONE: "tombstone",
  ROLE_CHANGED: "role-changed",
  NO_OP: "no-op",
  PRESENT: "present",
} as const;

type ReconcileState = (typeof RECONCILE_STATE)[keyof typeof RECONCILE_STATE];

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
  if (isLeafKind(node.kind)) return registryRole;
  // The key is the identity: a branch node's key already names it, so never
  // rebuild a key from the node's display name (a rename would miss).
  return node.role ?? null;
};

/** Classify a declared input: tombstone / role-changed / no-op / present. A role
 *  change is detected from the registry role passed in, never silently ignored. */
const reconcileOf = (
  doc: OrderDoc,
  id: string,
  role: LayerRole,
  folder: string | null,
  registryRole: LayerRole | null,
  force = false,
): { state: ReconcileState; folderKey: string | null } => {
  const key = layerKeyOf(id);
  const node = doc.nodes[key];
  const declaredFolder = folder === null || folder === "" ? null : folderKeyOf(folder);
  // A renamed folder keeps its key, so a declared name that a branch already
  // displays must resolve to that branch's identity instead of a fresh
  // canonical key; a name no branch displays keeps the canonical candidate the
  // materialisation below creates.
  const fKey =
    declaredFolder === null
      ? null
      : (folderKeyByName(doc, role, declaredFolder) ??
        folderDocKey(role, declaredFolder));
  if (node === undefined) {
    return { state: RECONCILE_STATE.PRESENT, folderKey: fKey };
  }
  if (presenceStateOf(node, true)?.kind === PRESENCE_KIND.TOMBSTONE) {
    return { state: RECONCILE_STATE.TOMBSTONE, folderKey: fKey };
  }
  const currentRole = declaredRoleOf(doc, key, registryRole);
  if (currentRole !== null && currentRole !== role) {
    return { state: RECONCILE_STATE.ROLE_CHANGED, folderKey: fKey };
  }
  // Only an intent-placed node (legacy records included) is frozen. A
  // declared node follows the current declaration even when it already
  // sits somewhere else; a node already at the target slot is a cheap no-op.
  if (!force && (isIntentPlacement(node) || node.parent === fKey)) {
    return { state: RECONCILE_STATE.NO_OP, folderKey: fKey };
  }
  return { state: RECONCILE_STATE.PRESENT, folderKey: fKey };
};

/** One folder node at its first member's position: tail for bottom
 *  inserts, head for top. Shared by the new-node and saved-slot paths. */
const declaredFolderNode = (
  doc: OrderDoc,
  fKey: string,
  role: LayerRole,
  folder: string | null,
  base: PresentBase,
): OrderNode => {
  const roots = childrenOf(doc, null).filter(s => s !== fKey);
  const prev =
    base === PRESENT_BASE.BOTTOM && roots.length > 0
      ? doc.nodes[roots[roots.length - 1]].rank
      : null;
  const next =
    base === PRESENT_BASE.TOP && roots.length > 0 ? doc.nodes[roots[0]].rank : null;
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
 *  for an intent-placed node, a tombstone, a role change, or an already
 *  matching folder. A missing node materialises its declared folder at the
 *  first member position and takes the top/bottom of the target slot.
 *  Deliberate behavior change for a late top insert: the materialised folder
 *  sits at the head (rank before the first root), not the tail as the old
 *  wrapper did. Bottom inserts and defaultDoc (which still appends by
 *  declaration index via rankAfter) are unchanged.
 *  Pure doc → doc: apply owns the side effects. */
type PresentDeclaredOptions = {
  /** The registry role of a layer node; the pure doc stores no role on it. */
  registryRole?: LayerRole | null;
  /** Which edge of the target slot a late declaration takes. */
  base?: PresentBase;
  /** Reset path: re-parent even a node still stamped intent. The caller has
   *  already released it in the same pure-doc chain; a normal declaration
   *  never sets this. */
  force?: boolean;
};

const presentDeclared = (
  doc: OrderDoc,
  id: string,
  role: LayerRole,
  folder: string | null,
  {
    registryRole = null,
    base = PRESENT_BASE.BOTTOM,
    force = false,
  }: PresentDeclaredOptions = {},
): OrderDoc => {
  const key = layerKeyOf(id);
  const { state, folderKey: fKey } = reconcileOf(
    doc,
    id,
    role,
    folder,
    registryRole,
    force,
  );
  const existing = doc.nodes[key];
  const out: OrderDoc = { nodes: { ...doc.nodes } };
  // One insertion rule for the whole command: top inserts before the first
  // sibling, bottom after the last; a fractional rank keeps both sides stable.
  // Hoisted above both branches so a re-parent and a fresh insert use the same
  // rank rule — two copies would drift.
  const insertRank = (parent: string | null): string => {
    const siblings = childrenOf(out, parent).filter(s => s !== key);
    const prev =
      base === PRESENT_BASE.BOTTOM && siblings.length > 0
        ? out.nodes[siblings[siblings.length - 1]].rank
        : null;
    const next =
      base === PRESENT_BASE.TOP && siblings.length > 0
        ? out.nodes[siblings[0]].rank
        : null;
    return prev === null && next === null ? rankStart() : rankBetween(prev, next);
  };
  if (existing !== undefined) {
    // A tombstone, a role change, an intent-placed node and an already
    // matched folder are all no-ops — a late declaration never overrides them.
    // A declared node, however, follows the current declaration: its
    // assignment is the only placement criterion, so saved folder membership
    // cannot freeze it (the old parent guard did, until an explicit Reset).
    if (state !== RECONCILE_STATE.PRESENT) return doc;
    // A saved slot may lack the folder node the declaration now names. The
    // folder is materialised here (at the first member's position) so the
    // declaration wins without a second writer. A root declaration (fKey null)
    // needs no folder node.
    if (fKey !== null) {
      out.nodes[fKey] ??= declaredFolderNode(out, fKey, role, folder, base);
    }
    // Keep the saved rank: it already carries the node's relative order, and
    // re-ranking here would move a re-parented member ahead of its folder peers
    // on a top insert. Only a brand-new node takes the slot edge.
    out.nodes[key] = {
      ...existing,
      parent: fKey,
      assignment: PLACEMENT_SOURCE.DECLARED,
    };
    return out;
  }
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
  let isChanged = false;
  for (const [key, node] of Object.entries(nodes)) {
    const prev = current.nodes[key];
    // New nodes are created by their own command (registration/reset are
    // force-applied, folder creation owns its provenance). Only an existing
    // node whose placement actually moved is a user placement.
    if (
      prev !== undefined &&
      !node.tombstone &&
      (prev.parent !== node.parent || prev.rank !== node.rank)
    ) {
      nodes[key] = { ...node, assignment: PLACEMENT_SOURCE.INTENT };
      isChanged = true;
    }
  }
  return isChanged ? { nodes } : next;
};

export { PRESENT_BASE, markIntentPlacement, presentDeclared };
